"""Speech-to-speech voice conversion for Zaude: the actor's recording keeps its words, timing, pauses, loudness
and intonation; only the voice becomes the character's. No text step, so nothing is re-acted by a computer voice.

Uses parts of the already installed IndexTTS 2.5 (content encoder, codec, flow model, vocoder), without its text model.
Run on tranklena with the venv of zaude-voice:
  python voice_convert.py SOURCE.wav VOICE.wav OUT.wav [--device cuda|cpu] [--content codes|full] [--pitch 1] [--steps 25]
"""
import argparse, json, math, os, sys, time
from pathlib import Path
ROOT = Path(os.environ.get("ZV_INDEXTTS", r"E:\AI-Workspace\SUZIE\voice\index-tts-preview"))
sys.path.insert(0, str(ROOT))
import types
class Attr(dict):                                                    # stands in for the packages munch and omegaconf
    __setattr__ = dict.__setitem__
    def __getattr__(self, k):
        try: return self[k]
        except KeyError: raise AttributeError(k)
def attr(x): return Attr({k: attr(v) for k, v in x.items()}) if isinstance(x, dict) else x
sys.modules.setdefault("munch", types.SimpleNamespace(Munch=Attr, munchify=attr))
import transformers, librosa                                         # before the stand-in below: they look for the real matplotlib
try: import matplotlib                                               # only used there for drawing training pictures
except ImportError:
    from unittest.mock import MagicMock
    for n in ("matplotlib", "matplotlib.pylab", "matplotlib.pyplot"): sys.modules[n] = MagicMock()
import numpy as np, soundfile as sf, torch, torchaudio
for n in ("indextts.s2mel.dac", "indextts.s2mel.dac.nn"):               # its start file wants a training package; only one small layer file is needed
    sys.modules[n] = types.ModuleType(n); sys.modules[n].__path__ = [str(ROOT / n.replace(".", "/"))]
SR = 22050; HOP = 256


class Converter:
    def __init__(self, device="cuda"):
        import yaml
        from transformers import SeamlessM4TFeatureExtractor, Wav2Vec2BertModel
        from indextts.s2mel.modules.commons import load_checkpoint2, MyModel
        from indextts.s2mel.modules.bigvgan import bigvgan
        from indextts.s2mel.modules.campplus.DTDNN import CAMPPlus
        from indextts.s2mel.modules.audio import mel_spectrogram
        from indextts.codec.models import EnhancedCodec
        self.dev = device; m = ROOT / "checkpoints"; cfg = attr(yaml.safe_load((m / "config.yaml").read_text(encoding="utf-8")))
        w = m / "hf_cache" / "w2v-bert-2.0"
        self.feats = SeamlessM4TFeatureExtractor.from_pretrained(str(w), local_files_only=True)
        self.sem = Wav2Vec2BertModel.from_pretrained(str(w), local_files_only=True).to(device).eval()
        st = torch.load(m / cfg.w2v_stat, map_location=device); self.mean, self.std = st["mean"], torch.sqrt(st["var"])
        self.codec = EnhancedCodec(**cfg.semantic_codec, cfg=cfg.semantic_codec); self.codec.load_checkpoint(str(m / "codec.pth")); self.codec = self.codec.to(device).eval()
        s2, _, _, _ = load_checkpoint2(MyModel(cfg.s2mel), None, str(m / cfg.s2mel_checkpoint), load_only_params=True, ignore_modules=[], is_distributed=False)
        self.s2 = s2.to(device).eval(); self.s2.models["cfm"].estimator.setup_caches(max_batch_size=1, max_seq_length=8192)
        self.camp = CAMPPlus(feat_dim=80, embedding_size=192); self.camp.load_state_dict(torch.load(m / "hf_cache" / "campplus_cn_common.bin", map_location="cpu")); self.camp = self.camp.to(device).eval()
        self.voc = bigvgan.BigVGAN.from_pretrained(str(m / "hf_cache" / "bigvgan"), use_cuda_kernel=False).to(device); self.voc.remove_weight_norm(); self.voc.eval()
        self.mel = lambda x: mel_spectrogram(x, n_fft=1024, win_size=1024, hop_size=HOP, num_mels=80, sampling_rate=SR, fmin=0, fmax=None, center=False)

    def load(self, p, seconds=None):
        a, sr = sf.read(str(p), dtype="float32", always_2d=True); a = torch.from_numpy(a.mean(1))[None]
        if seconds: a = a[:, :int(sr * seconds)]
        return torchaudio.functional.resample(a, sr, SR), torchaudio.functional.resample(a, sr, 16000)

    def content(self, a16):
        x = self.feats(a16[0].numpy(), sampling_rate=16000, return_tensors="pt")
        h = self.sem(input_features=x["input_features"].to(self.dev), attention_mask=x["attention_mask"].to(self.dev), output_hidden_states=True).hidden_states[17]
        return (h - self.mean) / self.std

    def style(self, a16):
        f = torchaudio.compliance.kaldi.fbank(a16.to(self.dev), num_mel_bins=80, dither=0, sample_frequency=16000)
        return self.camp((f - f.mean(0, keepdim=True))[None])

    def lengths(self, c, n): return self.s2.models["length_regulator"](c, ylens=torch.LongTensor([n]).to(self.dev), n_quantizers=3, f0=None)[0]

    @torch.no_grad()
    def convert(self, source, voice, content="codes", steps=25, seed=1, cfg=0.7):
        torch.manual_seed(seed)
        v22, v16 = self.load(voice, 12); s22, s16 = self.load(source)
        pad = 2000; s16p = torch.nn.functional.pad(s16, (0, pad)); s22p = torch.nn.functional.pad(s22, (0, int(pad * SR / 16000)))
        ref = self.mel(v22.to(self.dev)); n = self.mel(s22p.to(self.dev)).size(2); style = self.style(v16)
        c = self.content(s16p)
        if content == "codes":                                       # quantised content: the actor's own timbre is removed
            codes, _ = self.codec.quantize(c); c = self.codec.decode(codes if codes.dim() == 2 else codes[None])
        cond = torch.cat([self.lengths(self.content(v16), ref.size(2)), self.lengths(c, n)], 1)
        out = self.s2.models["cfm"].inference(cond, torch.LongTensor([cond.size(1)]).to(self.dev), ref, style, None, steps, inference_cfg_rate=cfg)[:, :, ref.size(2):]
        wav = self.voc(out.float()).squeeze().cpu().numpy()[:s22.size(1)]
        return np.pad(wav, (0, max(0, s22.size(1) - len(wav)))), s22[0].numpy()


def loudness(out, src, strength=.8):
    """Gives the result the loud and quiet moments of the recording (window 50 ms)."""
    w = int(SR * .05); k = np.hanning(w); k /= k.sum(); env = lambda x: np.sqrt(np.convolve(x * x, k, "same") + 1e-9)
    a, b = env(out), env(src); a, b = a / np.sqrt((out ** 2).mean() + 1e-9), b / np.sqrt((src ** 2).mean() + 1e-9)
    g = np.clip((b + .01) / (a + .01), .05, 4) ** strength; out = out * np.convolve(g, k, "same")
    return out / max(1e-6, np.abs(out).max()) * .89


def melody(out, src, limit=7.0):
    """Puts the actor's own melody (pitch curve) on the converted voice, moved to the height of the character."""
    import parselmouth; from parselmouth.praat import call
    def curve(x):
        s = parselmouth.Sound(np.asarray(x, np.float64), SR); f = s.to_pitch(time_step=.01, pitch_floor=65, pitch_ceiling=650).selected_array["frequency"]; v = f[f > 0]
        if len(v) < 8: return s, None, None, 65, 650
        lo, hi = max(60, np.percentile(v, 25) * .72), min(700, np.percentile(v, 75) * 1.9)                                # second look with narrow limits: no octave jumps
        q = s.to_pitch(time_step=.01, pitch_floor=lo, pitch_ceiling=hi); return s, q.xs(), q.selected_array["frequency"], lo, hi
    so, to, fo, lo, hi = curve(out); _, ts, fs, _, _ = curve(src)
    if fo is None or fs is None: return out, None
    vs, vo = fs > 0, fo > 0; want = np.interp(to, ts[vs], 12 * np.log2(fs[vs])); have = 12 * np.log2(np.where(vo, fo, 1)); near = np.interp(to, ts, vs.astype(float)) > .5
    both = vo & near
    if both.sum() < 8: return out, None
    r = float(np.corrcoef(want[both], have[both])[0, 1]); shift = float(np.median(have[both] - want[both])); goal = want + shift
    goal = have + np.clip(goal - have, -limit, limit); k = 2; goal = np.array([np.median(goal[max(0, i - k):i + k + 1][vo[max(0, i - k):i + k + 1]]) if vo[i] else 0 for i in range(len(goal))])
    man = call(so, "To Manipulation", .01, float(lo), float(hi)); tier = call("Create PitchTier", "t", 0, so.duration)
    for x, g, v, n in zip(to, goal, vo, near):
        if v: call(tier, "Add point", float(x), float(2 ** ((g if n else have[np.argmin(abs(to - x))]) / 12)))
    call([tier, man], "Replace pitch tier"); new = call(man, "Get resynthesis (overlap-add)").values[0]
    return np.pad(new, (0, max(0, len(out) - len(new))))[:len(out)].astype(np.float32), round(r, 2)


# ---------------------------------------------------------------- service for Zaude
def ears():
    """Speech to text on the processor, with the best model that is already on this computer."""
    from faster_whisper import WhisperModel
    hub = Path.home() / ".cache" / "huggingface" / "hub"
    found = [d for name in ("models--mobiuslabsgmbh--faster-whisper-large-v3-turbo", "models--Systran--faster-whisper-small") for d in (hub / name / "snapshots").glob("*") if (d / "model.bin").exists()]
    return WhisperModel(str(found[0]) if found else "small", device="cpu", compute_type="int8")

BROKER = Path(r"E:\AI-Workspace\SHARED\RESOURCE_BROKER"); JOB = "voice-convert"
state = {"conv": None, "dev": None, "lease": None, "used": 0.0}


def broker(*words):
    import subprocess
    try: r = subprocess.run([sys.executable, "broker.py", *words], cwd=str(BROKER), capture_output=True, text=True, timeout=20, stdin=subprocess.DEVNULL).stdout; return json.loads(r[r.index("{"):])
    except Exception: return {}


def forget():
    import gc
    state["conv"] = None; gc.collect(); torch.cuda.empty_cache()
    if state["lease"]: broker("release", "--lease", state["lease"], "--agent", "SAUDE")
    state.update(lease=None, dev=None)


def room_on_card(need=5.2):
    """Is there place on the graphics card? ComfyUI keeps its models after a picture; when it has nothing to do it is asked to put them away."""
    import urllib.request
    free = lambda: torch.cuda.mem_get_info()[0] / 2 ** 30
    if free() > need: return True
    try:
        q = json.loads(urllib.request.urlopen("http://127.0.0.1:8190/queue", timeout=4).read())
        if q["queue_running"] or q["queue_pending"]: return False
        urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8190/free", json.dumps({"unload_models": True, "free_memory": True}).encode(), {"Content-Type": "application/json"}), timeout=4)
    except Exception: return free() > need
    for _ in range(20):
        time.sleep(.5)
        if free() > need: return True
    return False


def ready():
    """The converter on the graphics card when the broker gives us 5 GB beside the others, otherwise on the processor (slower)."""
    if state["dev"] == "cuda":
        if broker("heartbeat", "--lease", state["lease"], "--agent", "SAUDE", "--extend-minutes", "10").get("ok", True): return state["conv"]
        forget()
    a = broker("request", "--agent", "SAUDE", "--job", JOB, "--vram", "5000", "--priority", "20", "--minutes", "10", "--no-wait")
    dev = "cuda" if a.get("decision") == "granted" else "cpu"
    if state["conv"] is not None and state["dev"] == dev: return state["conv"]
    if dev == "cuda" and not room_on_card(): broker("release", "--lease", (a.get("lease") or {}).get("lease_id", ""), "--agent", "SAUDE"); dev = "cpu"; a = {}
    if state["conv"] is not None and state["dev"] == dev: return state["conv"]
    forget(); state["lease"] = (a.get("lease") or {}).get("lease_id") if dev == "cuda" else None
    try: state["conv"] = Converter(dev); state["dev"] = dev
    except Exception: forget(); raise
    return state["conv"]


def serve():
    """Zaude starts this over SSH and keeps it open: one JSON question per line on stdin, one JSON answer per line on stdout. Ends when Zaude closes."""
    import base64, tempfile
    answer = sys.stdout; sys.stdout = sys.stderr                                          # model messages must not mix with the answers
    def say(x): answer.write("@@" + json.dumps(x) + "\n"); answer.flush()
    say({"ready": True})
    for line in iter(sys.stdin.readline, ""):                                             # no second thread: on Windows a waiting read can block loading libraries
        if not line.strip(): continue
        r = json.loads(line); t = time.time()
        if r.get("cmd") == "warm":
            try: ready(); state["used"] = time.time(); say({"id": r.get("id"), "ok": True, "device": state["dev"]})
            except Exception as e: say({"id": r.get("id"), "ok": False, "error": f"{type(e).__name__}: {e}"})
            continue
        if r.get("cmd") == "listen":                                                      # the user begins to talk: get the ears ready meanwhile
            try: import librosa; state["ears"] = state.get("ears") or ears(); say({"id": r.get("id"), "ok": True})
            except Exception as e: say({"id": r.get("id"), "ok": False, "error": f"{type(e).__name__}: {e}"})
            continue
        if r.get("cmd") == "transcribe":                                                  # what is said in a short question; runs on the processor
            try:
                with tempfile.TemporaryDirectory() as d:
                    f = Path(d) / "q.wav"; f.write_bytes(base64.b64decode(r["source"]))
                    import librosa; heard = librosa.load(str(f), sr=16000)[0]
                    if state.get("ears") is None: state["ears"] = ears()
                    parts, info = state["ears"].transcribe(heard, beam_size=3, vad_filter=True, initial_prompt="Zaude, shot, scene, Ritsu, Aoi, Reina, Haruki, Sota, Ryuji."); text = " ".join(p.text.strip() for p in parts).strip()
                say({"id": r.get("id"), "ok": bool(text), "text": text, "language": info.language, "error": "" if text else "Nothing was understood."})
            except Exception as e: say({"id": r.get("id"), "ok": False, "error": f"{type(e).__name__}: {e}"})
            continue
        if r.get("cmd") == "forget": c = wav = src = None; forget(); say({"id": r.get("id"), "ok": True}); continue   # Zaude asks for this after some quiet minutes
        try:
            with tempfile.TemporaryDirectory() as d:
                d = Path(d)
                for n in ("source", "voice"): (d / f"{n}.wav").write_bytes(base64.b64decode(r[n]))
                length = sf.info(str(d / "source.wav")).duration
                if not .3 <= length <= 60: raise ValueError(f"The recording is {length:.1f} s long; 0.3 to 60 s are possible.")
                c = ready(); wav, src = c.convert(d / "source.wav", d / "voice.wav", r.get("content", "full"), r.get("steps", 25), r.get("seed", 1)); wav = loudness(wav, src); follow = None
                if r.get("melody", True): wav, follow = melody(wav, src); wav = loudness(wav, src)
                sf.write(str(d / "out.wav"), wav, SR); state["used"] = time.time()
                with torch.no_grad(): like = float(torch.nn.functional.cosine_similarity(c.style(c.load(d / "out.wav")[1])[0], c.style(c.load(d / "voice.wav", 12)[1])[0], 0))
                say({"id": r.get("id"), "ok": True, "wav": base64.b64encode((d / "out.wav").read_bytes()).decode(), "seconds": round(time.time() - t, 1), "device": state["dev"], "like_character": round(like, 3), "melody_before": follow})
        except torch.cuda.OutOfMemoryError: forget(); say({"id": r.get("id"), "ok": False, "error": "The graphics card is full at the moment. Please try again."})
        except Exception as e: say({"id": r.get("id"), "ok": False, "error": f"{type(e).__name__}: {e}"})
    forget()


if __name__ == "__main__":
    if "--serve" in sys.argv: serve(); sys.exit()
    p = argparse.ArgumentParser(); p.add_argument("source"); p.add_argument("voice"); p.add_argument("out"); p.add_argument("--device", default="cuda"); p.add_argument("--content", default="codes"); p.add_argument("--steps", type=int, default=25); p.add_argument("--melody", action="store_true")
    a = p.parse_args(); t = time.time(); c = Converter(a.device); t1 = time.time()
    for s, v, o in zip(a.source.split("|"), a.voice.split("|"), a.out.split("|")):
        t2 = time.time(); w, src = c.convert(s, v, a.content, a.steps); w = loudness(w, src); w = loudness(melody(w, src)[0], src) if a.melody else w; sf.write(o, w, SR)
        x, y, z = (c.style(c.load(q)[1])[0] for q in (o, v, s)); cs = torch.nn.functional.cosine_similarity
        print(json.dumps({"out": Path(o).name, "seconds": round(time.time() - t2, 1), "like_character": round(float(cs(x, y, 0)), 3), "like_actor": round(float(cs(x, z, 0)), 3)}), flush=True)
    print("load", round(t1 - t, 1), "peak GB", round(torch.cuda.max_memory_allocated() / 2**30, 2) if a.device == "cuda" else "cpu")
