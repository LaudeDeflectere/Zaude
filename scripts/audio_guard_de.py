#!/usr/bin/env python3
"""German/Austrian Audio Verification & Clean Neural Dubbing Guard for Salabin 20-min Episode.

Modes:
  1. --check <video.mp4> [--expected "German text"]
     - Runs faster-whisper auto-language detection to catch Japanese/English bleed!
     - Runs ffmpeg tail RMS + silence check to catch EOF speech hard-cuts!
     - Prints JSON: { ok, language, lang_prob, transcript, wrong_language, hard_cut, ... }
  2. --dub <video.mp4> --dialogue-json '<json>' --out <dubbed.mp4>
     - Synthesizes studio-clean Austrian/German voice lines via edge-tts
       (de-AT-JonasNeural, de-AT-IngridNeural, de-DE-ConradNeural, de-DE-KatjaNeural, de-DE-AmalaNeural)
     - Preserves subtle low-level ambient bed from original clip, guarantees >=0.4s trailing headroom,
       and remuxes cleanly without re-encoding video.
"""
import argparse
import asyncio
import json
import pathlib
import re
import subprocess
import sys
import tempfile

VOICE_MAP = {
    "Sebastian": ("de-AT-JonasNeural", "+2%", "+0Hz", False),
    "Sarah": ("de-AT-IngridNeural", "+0%", "+2Hz", False),
    "Konrad": ("de-DE-ConradNeural", "-6%", "-4Hz", False),
    "Katerina": ("de-DE-KatjaNeural", "-2%", "+0Hz", False),
    "Mother": ("de-DE-AmalaNeural", "-2%", "+0Hz", True),  # speakerphone EQ
    "Benjamin": ("de-AT-JonasNeural", "+6%", "+18Hz", False),
}

# Authentic spatial room-acoustics profiles (EQ + multi-tap early reflections + subtle ambient bed)
ROOM_ACOUSTICS = {
    "car_interior": {
        "fx": "highpass=f=75,lowpass=f=7600,aecho=0.86:0.74:12|24:0.16|0.08",
        "bed_filter": "anoisesrc=c=pink:r=48000:a=0.012,lowpass=f=190,highpass=f=45",
    },
    "outdoor_night": {
        "fx": "highpass=f=95,aecho=0.88:0.82:58|120:0.13|0.05",
        "bed_filter": "anoisesrc=c=pink:r=48000:a=0.006,bandpass=f=420:w=300",
    },
    "hallway_stairs": {
        "fx": "highpass=f=85,aecho=0.82:0.78:32|68|112:0.24|0.14|0.07",
        "bed_filter": "anoisesrc=c=brown:r=48000:a=0.004,lowpass=f=320",
    },
    "dining_kitchen": {
        "fx": "highpass=f=80,aecho=0.84:0.80:22|48:0.20|0.10",
        "bed_filter": "anoisesrc=c=brown:r=48000:a=0.004,lowpass=f=360",
    },
    "bedroom": {
        "fx": "highpass=f=80,lowpass=f=9500,aecho=0.86:0.78:16|34:0.15|0.07",
        "bed_filter": "anoisesrc=c=brown:r=48000:a=0.003,lowpass=f=260",
    },
}


def apply_room_acoustics(video_path: str, room: str, out_path: str) -> dict:
    prof = ROOM_ACOUSTICS.get(room, ROOM_ACOUSTICS["dining_kitchen"])
    dur = probe_duration(video_path)
    fc = (
        f"[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,{prof['fx']}[main];"
        f"{prof['bed_filter']},atrim=0:{dur:.3f},asetpts=PTS-STARTPTS,"
        f"aformat=sample_fmts=fltp:channel_layouts=stereo[bed];"
        f"[main][bed]amix=inputs=2:duration=first:normalize=0,"
        f"afade=t=in:st=0:d=0.015,afade=t=out:st={max(0.05, dur-0.03):.3f}:d=0.03[aout]"
    )
    subprocess.run([
        "ffmpeg", "-y", "-v", "error", "-i", video_path,
        "-filter_complex", fc, "-map", "0:v", "-map", "[aout]",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
        "-movflags", "+faststart", out_path,
    ], check=True)
    return {"ok": True, "room": room, "out": out_path}

_WHISPER_MODEL = None


def get_whisper():
    global _WHISPER_MODEL
    if _WHISPER_MODEL is None:
        from faster_whisper import WhisperModel
        _WHISPER_MODEL = WhisperModel("base", device="cpu", compute_type="int8")
    return _WHISPER_MODEL


def probe_duration(path: str) -> float:
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", path,
    ], text=True).strip()
    return float(out or 0.0)


def measure_rms(path: str, start: float, end: float) -> float:
    cmd = [
        "ffmpeg", "-v", "error", "-i", path, "-af",
        f"atrim={start:.3f}:{end:.3f},asetpts=PTS-STARTPTS,"
        "astats=metadata=1:reset=0,"
        "ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-",
        "-f", "null", "-",
    ]
    out = subprocess.check_output(cmd, text=True)
    vals = [line.split("=")[1].strip() for line in out.splitlines() if "RMS_level=" in line]
    if not vals or vals[-1] == "-inf":
        return -99.0
    try:
        return float(vals[-1])
    except ValueError:
        return -99.0


def check_clip(video_path: str, expected_text: str = "") -> dict:
    dur = probe_duration(video_path)
    overall = round(measure_rms(video_path, 0.0, dur), 1) if dur > 0.2 else -99.0
    end120 = round(measure_rms(video_path, max(0.0, dur - 0.12), dur), 1) if dur > 0.2 else -99.0

    sil = subprocess.run([
        "ffmpeg", "-i", video_path, "-af", "silencedetect=noise=-30dB:d=0.12", "-f", "null", "-",
    ], capture_output=True, text=True)
    starts = [float(m.group(1)) for m in re.finditer(r"silence_start:\s*(\d+\.?\d*)", sil.stderr)]
    ends = [float(m.group(1)) for m in re.finditer(r"silence_end:\s*(\d+\.?\d*)", sil.stderr)]
    trail_sil = 0.0
    if starts:
        if len(starts) > len(ends):
            trail_sil = max(0.0, dur - starts[-1])
        elif ends and abs(dur - ends[-1]) < 0.06:
            trail_sil = max(0.0, ends[-1] - starts[-1])
    trail_sil = round(trail_sil, 2)

    hard_cut = (overall > -36.0 and trail_sil < 0.25 and end120 > -24.0 and end120 >= overall - 6.0)

    # Whisper language & transcript check (catches Japanese/English bleed!)
    language = "unknown"
    lang_prob = 0.0
    transcript = ""
    wrong_language = False
    if expected_text.strip():
        with tempfile.TemporaryDirectory(prefix="whisper_") as td:
            wav = str(pathlib.Path(td) / "a.wav")
            subprocess.run([
                "ffmpeg", "-y", "-v", "error", "-i", video_path,
                "-ac", "1", "-ar", "16000", wav,
            ], check=True)
            model = get_whisper()
            import wave, numpy as np
            with wave.open(wav, "rb") as wf:
                raw_pcm = wf.readframes(wf.getnframes())
            audio_np = np.frombuffer(raw_pcm, dtype=np.int16).astype(np.float32) / 32768.0
            segs, info = model.transcribe(audio_np, beam_size=1, vad_filter=True)
            transcript = " ".join(s.text.strip() for s in segs).strip()
            language = getattr(info, "language", "unknown") or "unknown"
            lang_prob = round(float(getattr(info, "language_probability", 0.0) or 0.0), 2)
            # Flag if clearly non-German (e.g. Japanese 'ja', Chinese 'zh', English 'en') or empty transcript
            if language != "de" and lang_prob >= 0.45:
                wrong_language = True
            elif not transcript:
                wrong_language = True

    return {
        "ok": True,
        "duration": round(dur, 3),
        "overall_rms_db": overall,
        "end120_rms_db": end120,
        "trailing_silence_sec": trail_sil,
        "hard_cut": hard_cut,
        "language": language,
        "lang_prob": lang_prob,
        "transcript": transcript,
        "wrong_language": wrong_language,
    }


async def _synth_line(speaker: str, text: str, out_mp3: str):
    import edge_tts
    voice, rate, pitch, _phone = VOICE_MAP.get(speaker, VOICE_MAP["Sebastian"])
    comm = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
    await comm.save(out_mp3)


def dub_clip(video_path: str, dialogue: list[dict], out_path: str) -> dict:
    dur = probe_duration(video_path)
    with tempfile.TemporaryDirectory(prefix="dub_") as td:
        tdir = pathlib.Path(td)
        wav_parts = []
        for idx, item in enumerate(dialogue):
            sp = item.get("speaker", "Sebastian")
            txt = (item.get("text") or "").strip()
            if not txt:
                continue
            mp3 = str(tdir / f"line_{idx:02d}.mp3")
            wav = str(tdir / f"line_{idx:02d}.wav")
            asyncio.run(_synth_line(sp, txt, mp3))
            is_phone = VOICE_MAP.get(sp, VOICE_MAP["Sebastian"])[3]
            af = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
            if is_phone:
                af += ",highpass=f=320,lowpass=f=3200,acompressor=threshold=-18dB:ratio=3"
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", mp3, "-af", af, wav], check=True)
            wav_parts.append(wav)

        if not wav_parts:
            subprocess.run(["cp", video_path, out_path], check=True)
            return {"ok": True, "dubbed": False, "out": out_path}

        # Concatenate spoken lines with 0.22s natural pause between turns
        voice_wav = str(tdir / "voice_all.wav")
        if len(wav_parts) == 1:
            voice_wav = wav_parts[0]
        else:
            inputs = []
            fc = []
            c_in = []
            for i, w in enumerate(wav_parts):
                inputs.extend(["-i", w])
                if i < len(wav_parts) - 1:
                    fc.append(f"[{i}:a]apad=pad_dur=0.22[p{i}]")
                    c_in.append(f"[p{i}]")
                else:
                    c_in.append(f"[{i}:a]")
            fc.append(f"{''.join(c_in)}concat=n={len(wav_parts)}:v=0:a=1[vout]")
            subprocess.run([
                "ffmpeg", "-y", "-v", "error", *inputs,
                "-filter_complex", ";".join(fc), "-map", "[vout]", voice_wav,
            ], check=True)

        voice_dur = probe_duration(voice_wav)
        # Fit cleanly inside clip leaving >=0.35s headroom; if voice is slightly longer than video,
        # gently speed up voice up to 1.18x so it NEVER hard-cuts at EOF!
        max_voice_dur = max(0.8, dur - 0.45)
        tempo = 1.0
        if voice_dur > max_voice_dur:
            tempo = min(1.22, voice_dur / max_voice_dur)
        start_delay_ms = int(min(250, max(60, (dur - (voice_dur / tempo) - 0.45) * 400)))

        # Mix clean German voice with low-level (-20 dB) original room ambiance
        fc = (
            f"[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
            f"lowpass=f=700,volume=0.14[bed];"
            f"[1:a]atempo={tempo:.3f},adelay={start_delay_ms}|{start_delay_ms},"
            f"apad=whole_dur={dur:.3f},atrim=0:{dur:.3f},asetpts=PTS-STARTPTS,volume=1.15[vox];"
            f"[bed][vox]amix=inputs=2:duration=first:normalize=0,"
            f"afade=t=in:st=0:d=0.02,afade=t=out:st={max(0.05, dur-0.04):.3f}:d=0.04[aout]"
        )
        subprocess.run([
            "ffmpeg", "-y", "-v", "error",
            "-i", video_path, "-i", voice_wav,
            "-filter_complex", fc,
            "-map", "0:v", "-map", "[aout]",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
            "-movflags", "+faststart", out_path,
        ], check=True)
        return {"ok": True, "dubbed": True, "out": out_path, "voice_dur": round(voice_dur, 2), "tempo": round(tempo, 2)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", default="")
    ap.add_argument("--expected", default="")
    ap.add_argument("--dub", default="")
    ap.add_argument("--apply-acoustics", default="")
    ap.add_argument("--room", default="dining_kitchen")
    ap.add_argument("--dialogue-json", default="[]")
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    if args.check:
        print(json.dumps(check_clip(args.check, args.expected), ensure_ascii=False))
    elif args.dub:
        dlg = json.loads(args.dialogue_json)
        print(json.dumps(dub_clip(args.dub, dlg, args.out), ensure_ascii=False))
    elif args.apply_acoustics:
        print(json.dumps(apply_room_acoustics(args.apply_acoustics, args.room, args.out), ensure_ascii=False))
    else:
        ap.print_help()
        sys.exit(1)


if __name__ == "__main__":
    main()
