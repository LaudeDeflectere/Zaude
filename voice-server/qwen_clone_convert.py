"""Zero-shot Qwen3-TTS voice cloning/conversion from any user-provided character .wav file."""
from __future__ import annotations

import base64
import re
import time
from pathlib import Path

import soundfile as sf
import torch
from fastapi import HTTPException
from pydantic import BaseModel

LANG_MAP = {
    "en": "English",
    "de": "German",
    "ja": "Japanese",
    "zh": "Chinese",
    "ko": "Korean",
    "fr": "French",
    "es": "Spanish",
    "it": "Italian",
    "pt": "Portuguese",
    "ru": "Russian",
}


class CloneConvertReq(BaseModel):
    ref_audio_b64: str
    source_audio_b64: str | None = None
    text: str = ""
    character_name: str = "custom"
    language: str = ""
    pitch_shift: float = 0.0
    takes: int = 2
    seed: int = 1


def register(app, srv):
    @app.post("/qwen/clone_convert")
    def qwen_clone_convert(r: CloneConvertReq):
        from qwen_tts.inference.qwen3_tts_model import VoiceClonePromptItem

        with srv.LOCK:
            t0 = time.time()
            slug = re.sub(r"[^a-z0-9]+", "_", (r.character_name or "custom").lower()).strip("_")[:32] or "custom"
            stamp = hex(int(time.time() * 1000))[2:]
            od = srv.OUT / "qwen_custom" / f"{slug}_{stamp}"
            od.mkdir(parents=True, exist_ok=True)

            # 1. Decode character reference .wav
            try:
                ref_bytes = base64.b64decode(r.ref_audio_b64)
            except Exception as exc:
                raise HTTPException(400, f"Invalid ref_audio_b64: {exc}")
            if len(ref_bytes) < 100:
                raise HTTPException(400, "Character reference audio is empty.")
            ref_path = od / "ref_voice.wav"
            ref_path.write_bytes(ref_bytes)

            # 2. Resolve spoken text (use provided transcript or auto-transcribe source audio with Whisper)
            spoken = (r.text or "").strip()
            detected_lang = ""
            if not spoken:
                if not r.source_audio_b64:
                    raise HTTPException(400, "Provide either a transcript or source_audio_b64.")
                try:
                    src_bytes = base64.b64decode(r.source_audio_b64)
                except Exception as exc:
                    raise HTTPException(400, f"Invalid source_audio_b64: {exc}")
                src_path = od / "source_input.wav"
                src_path.write_bytes(src_bytes)
                a16 = srv.load_wav(src_path, 16000)
                segs, info = srv.asr().transcribe(a16, beam_size=5)
                spoken = " ".join(s.text.strip() for s in segs).strip()
                detected_lang = getattr(info, "language", "") or ""
                if not spoken:
                    raise HTTPException(400, "Could not detect speech in the selected audio clip. Try typing the transcript.")

            lang_name = (r.language or "").strip() or LANG_MAP.get(detected_lang.lower(), "English")

            # 3. Extract Qwen3-TTS x-vector speaker embedding directly from the character's .wav
            m = srv.tts()
            sr_enc = m.model.speaker_encoder_sample_rate
            ref_wav = srv.load_wav(ref_path, sr_enc)
            if len(ref_wav) < int(sr_enc * 0.5):
                raise HTTPException(400, "Character reference .wav is too short (need at least 1 second of speech).")
            emb = m.model.extract_speaker_embedding(audio=ref_wav, sr=sr_enc).detach().float().cpu()
            dev = next(m.model.parameters()).device
            prompt = [
                VoiceClonePromptItem(
                    ref_code=None,
                    ref_spk_embedding=emb.to(dev, torch.bfloat16),
                    x_vector_only_mode=True,
                    icl_mode=False,
                    ref_text=None,
                )
            ]

            # 4. Generate takes with Qwen3-TTS Base and pick best ASR-verified take
            num_takes = max(1, min(3, int(r.takes or 2)))
            takes = []
            for k in range(num_takes):
                seed = int(r.seed or 1) * 1000 + k
                torch.manual_seed(seed)
                wavs, sr = m.generate_voice_clone(
                    text=spoken,
                    language=lang_name,
                    voice_clone_prompt=prompt,
                    do_sample=True,
                    temperature=0.85,
                    top_p=0.9,
                )
                raw = od / f"take{k + 1}_raw.wav"
                sf.write(raw, wavs[0], sr)
                fin = od / f"take{k + 1}.wav"
                tr_cfg = {"semitones": float(r.pitch_shift or 0.0)} if abs(float(r.pitch_shift or 0.0)) > 0.05 else {}
                srv.transform(raw, fin, tr_cfg)
                asr_text, dur, med, rng = srv.measure(fin)
                exact = srv.norm_words(asr_text) == srv.norm_words(spoken)
                score = (100 if exact else 0) + min(rng, 14) - abs(dur - 0.42 * max(1, len(srv.norm_words(spoken)))) * 2
                takes.append({
                    "file": str(fin),
                    "seed": seed,
                    "asr": asr_text,
                    "exact": exact,
                    "dur": round(dur, 3),
                    "score": round(score, 2),
                })

            best = max(takes, key=lambda item: item["score"])
            return {
                "ok": True,
                "character": r.character_name,
                "text": spoken,
                "language": lang_name,
                "takes": takes,
                "best": best["file"],
                "seconds": round(time.time() - t0, 1),
            }
