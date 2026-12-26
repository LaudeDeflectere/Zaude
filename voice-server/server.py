"""Zaude Voice Server (runs on tranklena, RTX 3090).

Character voices are cloned/mixed from reference clips with Qwen3-TTS Base (x-vector mode), then
given a per-character DSP colour (pitch / formant / EQ / fx) with ffmpeg. Each line is generated as
several sampled takes; every take is ASR-checked (faster-whisper) for the exact words and measured
(F0, intonation range). Nothing is trained: a voice = weighted blend of reference speaker
embeddings + transform. Edit cast_clone.yaml and re-run a line to change a voice.

Run:  .venv\\Scripts\\python.exe server.py   (port 8796)
API:
  GET  /health
  GET  /voices                          -> cast + reference clips
  POST /line   {character, variant, text, takes=3, seed=1, language="English", fit_seconds=null}
       -> {takes:[{file, asr, exact, dur, f0_median_hz, range_st, score}], best}
  POST /preview {character, variant}    -> builds a ~15 s voice sample from anchor_lines
  GET  /file?path=...                   -> download a generated wav (only under out/)
"""
from __future__ import annotations

import json, math, os, re, subprocess, threading, time
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
import yaml
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "out"
REFS = ROOT / "refs"
CAST = ROOT / "cast_clone.yaml"
FFMPEG = os.environ.get("ZV_FFMPEG", os.path.expanduser("~") + r"\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.1-full_build\bin\ffmpeg.exe")
SR_OUT = 48000
LOCK = threading.Lock()
_tts = None
_asr = None
_emb_cache: dict[str, torch.Tensor] = {}


def tts():
    global _tts
    if _tts is None:
        from qwen_tts import Qwen3TTSModel
        _tts = Qwen3TTSModel.from_pretrained(str(ROOT / "models" / "Base-1.7B"), device_map="cuda:0", dtype=torch.bfloat16)
    return _tts


def asr():
    global _asr
    if _asr is None:
        from faster_whisper import WhisperModel
        w = ROOT / "models" / "whisper-small"
        _asr = WhisperModel(str(w) if (w / "model.bin").exists() else "small", device="cuda", compute_type="float16")
    return _asr


def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode:
        raise RuntimeError(f"{cmd[0]} failed: {p.stderr[-800:]}")
    return p


def cast():
    return yaml.safe_load(CAST.read_text(encoding="utf-8"))


def load_wav(path: Path, sr: int) -> np.ndarray:
    p = subprocess.run([FFMPEG, "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"], capture_output=True)
    return np.frombuffer(p.stdout, np.float32).copy()


def ref_embedding(name: str) -> torch.Tensor:
    if name not in _emb_cache:
        m = tts()
        f = next(REFS.glob(f"{name}.*"), None)
        if f is None:
            raise HTTPException(404, f"reference clip '{name}' not in refs/")
        sr = m.model.speaker_encoder_sample_rate
        wav = load_wav(f, sr)
        _emb_cache[name] = m.model.extract_speaker_embedding(audio=wav, sr=sr).detach().float().cpu()
    return _emb_cache[name]


def mixed_prompt(mix: dict):
    """Weighted blend of reference speaker embeddings, renormalised to the mean source norm."""
    from qwen_tts.inference.qwen3_tts_model import VoiceClonePromptItem
    tot = sum(mix.values())
    embs = [(ref_embedding(k), w / tot) for k, w in mix.items()]
    v = sum(e * w for e, w in embs)
    norm = sum(e.norm() * w for e, w in embs)
    v = v / v.norm() * norm
    dev = next(tts().model.parameters()).device
    return [VoiceClonePromptItem(ref_code=None, ref_spk_embedding=v.to(dev, torch.bfloat16), x_vector_only_mode=True,
                                 icl_mode=False, ref_text=None)]


def transform(src: Path, dst: Path, t: dict):
    """formant scale via resample (+tempo restore), then pitch remainder with formants preserved, EQ, fx, loudness."""
    st = float(t.get("semitones", 0.0)); fmt = float(t.get("formant", 1.0))
    chain = []
    if abs(fmt - 1.0) > 1e-3:
        chain += [f"asetrate=24000*{fmt:.5f}", "aresample=24000", f"atempo={1 / fmt:.5f}"]
        st_rem = st - 12 * math.log2(fmt)
    else:
        st_rem = st
    if abs(st_rem) > 1e-3:
        chain.append(f"rubberband=pitch={2 ** (st_rem / 12):.6f}:formant=preserved:pitchq=quality")
    for f, g, q in t.get("eq", []):
        chain.append(f"equalizer=f={f}:t=q:w={q}:g={g}")
    if t.get("fx"):
        chain.append(t["fx"])
    chain += ["highpass=f=70", f"loudnorm=I={t.get('lufs', -16)}:TP=-1.5:LRA=11", f"aresample={SR_OUT}"]
    run([FFMPEG, "-v", "error", "-y", "-i", str(src), "-af", ",".join(chain), "-ac", "1", "-c:a", "pcm_s16le", str(dst)])
    # trim leading/trailing silence
    tmp = dst.with_suffix(".trim.wav")
    run([FFMPEG, "-v", "error", "-y", "-i", str(dst), "-af",
         "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse",
         str(tmp)])
    tmp.replace(dst)


def _num(n: str) -> str:
    w = "zero one two three four five six seven eight nine ten eleven twelve".split()
    return w[int(n)] if n.isdigit() and int(n) < len(w) else n


def norm_words(s: str):
    s = s.lower().replace("’", "'")
    return [_num(x) for x in re.findall(r"[a-z0-9']+", s)]


def measure(wav: Path):
    import parselmouth
    a = load_wav(wav, 16000)
    segs, _ = asr().transcribe(a, language="en", beam_size=5)
    text = " ".join(s.text.strip() for s in segs)
    snd = parselmouth.Sound(a.astype(np.float64), 16000)
    f0 = snd.to_pitch(time_step=0.01, pitch_floor=60, pitch_ceiling=700).selected_array["frequency"]
    f0 = f0[f0 > 0]
    med = float(np.median(f0)) if len(f0) else 0.0
    rng = float(12 * math.log2(np.percentile(f0, 90) / np.percentile(f0, 10))) if len(f0) > 10 else 0.0
    return text, len(a) / 16000, med, rng


class LineReq(BaseModel):
    character: str
    variant: str = "A"
    text: str
    takes: int = 3
    seed: int = 1
    language: str = "English"
    out_name: str | None = None
    temperature: float = 0.9


def gen_line(r: LineReq):
    c = cast()["characters"].get(r.character)
    if not c:
        raise HTTPException(404, f"unknown character {r.character}")
    v = c["variants"].get(r.variant)
    if not v:
        raise HTTPException(404, f"unknown variant {r.variant} for {r.character}")
    prompt = mixed_prompt(v["mix"])
    slug = r.out_name or re.sub(r"[^a-z0-9]+", "_", r.text.lower())[:40].strip("_")
    od = OUT / r.character / r.variant / slug
    od.mkdir(parents=True, exist_ok=True)
    takes = []
    for k in range(r.takes):
        seed = r.seed * 1000 + k
        torch.manual_seed(seed)
        wavs, sr = tts().generate_voice_clone(text=r.text, language=r.language, voice_clone_prompt=prompt,
                                              do_sample=True, temperature=r.temperature, top_p=0.9)
        raw = od / f"take{k + 1}_raw.wav"
        sf.write(raw, wavs[0], sr)
        fin = od / f"take{k + 1}.wav"
        transform(raw, fin, v.get("transform", {}))
        text, dur, med, rng = measure(fin)
        exact = norm_words(text) == norm_words(r.text)
        score = (100 if exact else 0) + min(rng, 14) - abs(dur - 0.42 * len(norm_words(r.text))) * 2
        takes.append({"file": str(fin), "seed": seed, "asr": text, "exact": exact, "dur": round(dur, 3),
                      "f0_median_hz": round(med, 1), "range_st": round(rng, 2), "score": round(score, 2)})
    best = max(takes, key=lambda t: t["score"])
    res = {"character": r.character, "variant": r.variant, "text": r.text, "mix": v["mix"],
           "transform": v.get("transform", {}), "takes": takes, "best": best["file"]}
    (od / "line.json").write_text(json.dumps(res, indent=1), encoding="utf-8")
    return res


app = FastAPI(title="Zaude Voice Server")


@app.get("/health")
def health():
    return {"ok": True, "cuda": torch.cuda.is_available(), "loaded": _tts is not None,
            "refs": sorted(p.stem for p in REFS.glob("*.*"))}


@app.get("/voices")
def voices():
    return cast()


@app.post("/line")
def line(r: LineReq):
    with LOCK:
        t0 = time.time()
        res = gen_line(r)
        res["seconds"] = round(time.time() - t0, 1)
        return res


class PrevReq(BaseModel):
    character: str
    variant: str = "A"


@app.post("/preview")
def preview(r: PrevReq):
    c = cast()["characters"][r.character]
    parts = []
    with LOCK:
        for i, t in enumerate(c.get("anchor_lines", [])[:3]):
            res = gen_line(LineReq(character=r.character, variant=r.variant, text=t, takes=1, seed=77 + i, out_name=f"preview_{i}"))
            parts.append(res["best"])
    od = OUT / r.character / r.variant
    lst = od / "preview_list.txt"
    gap = od / "gap.wav"
    run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", f"anullsrc=r={SR_OUT}:cl=mono", "-t", "0.5", "-c:a", "pcm_s16le", str(gap)])
    lst.write_text("".join(f"file '{Path(p).as_posix()}'\nfile '{gap.as_posix()}'\n" for p in parts), encoding="utf-8")
    dst = od / "voice_preview.wav"
    run([FFMPEG, "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c:a", "pcm_s16le", str(dst)])
    return {"file": str(dst), "parts": parts}


@app.get("/file")
def file(path: str):
    p = Path(path).resolve()
    if OUT.resolve() not in p.parents:
        raise HTTPException(403, "only files under out/")
    if not p.exists():
        raise HTTPException(404, "missing")
    return FileResponse(p)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("ZV_PORT", "8796")))
