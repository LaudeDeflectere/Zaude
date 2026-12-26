# Zaude Voice Server (Tranklena)

Cloned cast voices for Zaude. Runs on tranklena (RTX 3090) at `E:\AI-Workspace\zaude-voice`,
port **8796** (Tailscale `http://tranklena:8796`). Zaude reaches it through
`electron/cast-voice.cjs` (override with `ZAUDE_VOICE_URL`) and the MCP tools
`zaude_cast_voices` / `zaude_voice_line`.

- `refs/<id>.mp3` – reference voice clips (any language). Current: konrad, doctor, luke (male);
  elena, theresa, karen, meili (female).
- `cast_clone.yaml` – per character: `variants: {A: {mix: {ref: weight}, transform: {...}}}`.
  The voice = weighted blend of the refs' Qwen3-TTS speaker embeddings (x-vector mode) +
  pitch (semitones), formant scale, EQ, fx. No training.
- `POST /line {character, variant, text, takes}` → N takes, each Whisper-checked (`exact`),
  measured (duration, F0, intonation range), best take picked by score.
- Install: `install.bat` (scheduled task `ZaudeVoiceInstall`); run: `start_server.bat`
  (scheduled task `ZaudeVoiceServer`, on logon). Firewall rule `ZaudeVoice8796`.

Limits: the Base clone model takes no acting instructions; delivery comes from punctuation
and sampling, so generate several takes and pick.
