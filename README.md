# Zaude

**Zaude** is a fast, AI-native desktop video editor built with Electron, FFmpeg, and ComfyUI/MiniMax H3. Edit on a multi-track timeline with touchpad gestures, record voiceovers with one shortcut, sync music automatically, and let AI agents direct full multi-shot stories over MCP.

## Highlights (`v0.2.1`)

- **Multi-Track Timeline & Gestures:** Dynamic video & audio tracks (auto-creates `V3`/`A3` once 2 channels are used), click-to-highlight/arm channels, magnetic snap, beat grid, Dance FX, selective HSL color grading, masking/cutouts, and self-contained `.zd` project files.
- **1-Shortcut Voice Recording & xVASynth:** Press **`Ctrl+Shift+R`** (or click **⏺ Record**) for a `3-2-1` countdown into the highlighted audio channel. Right-click any audio clip to convert its voice profile with **xVASynth** (character browser, full settings, and **microphone voice cloning**).
- **♫ Music Sync (Shazam + Spotify + Auto Sync 10%):** Adaptive multi-window Shazam/AudD recognition, official Spotify metadata lookup, overlap-weighted spectral alignment, automatic early song-ending trimming, and 1-click **Auto Sync 10%** room-voice ducking.
- **Mannimmate AI Studio & Combat Memory:** RefMods, FrameToFrame (FL2V), FrameContinue (latent chaining), 2× Upscale & Face-Fix, Multi-LoRA Combat Studio (`M1–M4` & Boss Fight presets), auto-audit, export-win learning, and 30s reference-video move discovery.
- **Story Architect, Layered Memory & Printer-Style GPU Spooler:** 2-stage Rough → Detailed Plot continuity compiler (locked scene lighting, camera framing checks, strict per-shot RefMod omission, dialogue headroom), 3-layer compact memory, and a printer-style GPU waitlist with 10-minute idle takeover & user preemption/resume.
- **CLI-First MCP Server (47 Tools):** Connect Claude, Codex, Antigravity, or OpenCode directly to Zaude (`zaude_goal_guide`, `zaude_story_*`, `zaude_queue_story`, `zaude_gpu_*`, `zaude_music_*`, `zaude_leave_feedback`, and live timeline editing).

## Install

Zaude is distributed via GitHub Releases (`LaudeDeflectere/Zaude`). If the repo is private, install the GitHub CLI (`gh`) and run `gh auth login` once first.

### Windows (`v0.2.1`)

Download either:
- **Portable `.exe`:** `Zaude-0.2.1-windows-x64.exe`
- **Installer (NSIS):** `Zaude-0.2.1-windows-x64-setup.exe`

Or paste this into PowerShell (one line):

```powershell
New-Item -ItemType Directory -Force "$HOME\Zaude" | Out-Null; gh release download --repo LaudeDeflectere/Zaude --pattern "*windows-x64.exe" --dir "$HOME\Zaude" --clobber; Start-Process (Get-ChildItem "$HOME\Zaude\*windows-x64.exe" | Select-Object -First 1).FullName
```

Windows SmartScreen may warn that the binary is unsigned — click **More info**, then **Run anyway**.

### Linux (`v0.2.1`)

Paste this into a terminal (one line):

```bash
mkdir -p ~/Applications && gh release download --repo LaudeDeflectere/Zaude --pattern "*linux-x86_64.AppImage" --dir ~/Applications --clobber && chmod +x ~/Applications/Zaude-*-linux-x86_64.AppImage && ~/Applications/Zaude-*-linux-x86_64.AppImage &
```

If AppImage mentions FUSE, install `libfuse2` (`sudo apt install libfuse2` on Ubuntu/Debian).

## Build from Source

Requires **Node.js 22+**.

```bash
git clone https://github.com/LaudeDeflectere/Zaude.git
cd Zaude
npm install
npm test
npm run dist        # builds for current OS (dist/)
npm run dist:win    # builds Windows x64 portable + NSIS installer
```

Output installers appear in `dist/`:
- Windows: `Zaude-<version>-windows-x64.exe` (portable) & `Zaude-<version>-windows-x64-setup.exe` (installer)
- Linux: `Zaude-<version>-linux-x86_64.AppImage` & `Zaude-<version>-linux-amd64.deb`
