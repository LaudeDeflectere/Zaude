"""Offline faster-whisper adapter invoked by dialogue-transcriber.cjs via python -c."""

import json
import os
import sys


def emit(value):
    sys.stdout.write(json.dumps(value, ensure_ascii=False, separators=(",", ":")))
    sys.stdout.flush()


def fail(code, message):
    emit({"ok": False, "error": {"code": code, "message": message}})
    return 2


def main():
    # The adapter is passed to Python with -c; arguments after -- are operation,
    # model, media path, and language. No shell command string is involved.
    args = sys.argv[1:]
    if len(args) < 2:
        return fail("invalid_request", "The transcription request is incomplete.")
    operation, model_name = args[0], args[1]
    os.environ["HF_HUB_OFFLINE"] = "1"

    try:
        from faster_whisper import WhisperModel
    except Exception:
        return fail(
            "missing_package",
            "faster-whisper is unavailable in this Python environment. Select a Python with faster-whisper installed.",
        )

    if operation == "check":
        try:
            # Verify local cache only; this must never initiate a model download.
            from huggingface_hub import snapshot_download

            repo_id = model_name if "/" in model_name else f"Systran/faster-whisper-{model_name}"
            directory = model_name if os.path.isdir(model_name) else snapshot_download(repo_id=repo_id, local_files_only=True)
            if not all(os.path.isfile(os.path.join(directory, name)) for name in ("model.bin", "config.json", "tokenizer.json")):
                raise FileNotFoundError("Incomplete local model snapshot")
        except Exception:
            return fail(
                "model_not_cached",
                f"The faster-whisper model '{model_name}' is not available in the local Hugging Face cache. Cache it first or choose a cached model.",
            )
        emit({"ok": True, "model": model_name, "device": "cpu", "computeType": "int8"})
        return 0

    if operation != "transcribe" or len(args) != 4:
        return fail("invalid_request", "The transcription request is incomplete or invalid.")

    media_path, language = args[2], args[3]
    if not os.path.isfile(media_path):
        return fail("media_not_found", "The selected audio or video file could not be found.")

    try:
        model = WhisperModel(
            model_name,
            device="cpu",
            compute_type="int8",
            local_files_only=True,
            cpu_threads=max(1, min(4, os.cpu_count() or 1)),
            num_workers=1,
        )
        transcribed, _info = model.transcribe(
            media_path,
            language=language or None,
            word_timestamps=True,
            vad_filter=False,
        )
        segments = []
        for segment in transcribed:
            words = []
            for word in segment.words or []:
                text = str(word.word or "").strip()
                start, end = float(word.start), float(word.end)
                if text and start >= 0 and end >= start:
                    words.append({"start": start, "end": end, "text": text})
            text = " ".join(str(segment.text or "").split())
            start, end = float(segment.start), float(segment.end)
            if text and start >= 0 and end >= start:
                segments.append({"start": start, "end": end, "text": text, "words": words})
        emit({
            "ok": True,
            "language": language or getattr(_info, "language", None),
            "duration": float(getattr(_info, "duration", 0.0) or 0.0),
            "segments": segments,
            "text": " ".join(segment["text"] for segment in segments),
        })
        return 0
    except Exception as error:
        # Keep output actionable without returning stack traces, source text, or
        # filesystem details to the renderer.
        name = type(error).__name__.lower()
        detail = str(error).lower()
        if "download" in name or "localentrynotfound" in name or "repositorynotfound" in name:
            return fail("model_not_cached", f"The faster-whisper model '{model_name}' is not available in the local cache.")
        if any(marker in detail for marker in ("no audio stream", "no audio track", "audio stream not found", "could not find audio")):
            return fail("no_audio_track", "This media file has no decodable audio track. Choose a file with dialogue audio.")
        return fail(
            "transcription_failed",
            "Could not read or transcribe this media file. Check that it contains a supported audio track and try again.",
        )


if __name__ == "__main__":
    raise SystemExit(main())
