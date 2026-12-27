# Zaude

**Zaude** is a fast, AI-native desktop video editor built with Electron, FFmpeg, and ComfyUI/MiniMax H3. Edit on a multi-track timeline with touchpad gestures, record voiceovers with one shortcut, sync music automatically, and let AI agents direct full multi-shot stories over MCP.

## What is new in `v0.3.2`

- **Ripple delete with sound:** select a shot and press **Shift+Delete** (or right-click → *Ripple delete*). The shot and its sounds go away, and everything behind it moves up on all tracks. Music that runs underneath stays in one piece. Ctrl+Z undoes it.
- **No black pictures at cuts:** exported films no longer flash a single black picture between two shots.

## What came with `v0.3.1`

### Record your voice, line after line

Menu → **Audio & music → Voice Lines** shows every line of the film in order.

| Key | What it does |
| --- | --- |
| **Space** | 3-2-1, then the shot plays without the old voice. Say the line. Space again stops. |
| **R** | Hear your recording together with the moving picture |
| **N** | Good, next line |
| **B** | Back to the line before, for example to record it again |

Every recording is kept. **Spoken / Inner** changes between the sound of the room and a thought, also later.

### Convert voices

**Convert voices** turns all new recordings into the voices of their characters. Melody, pauses and loudness stay yours. If a character has no voice yet, a window opens and shows who needs one:

- **Import voice…** takes any clean recording of 3 to 30 seconds (15 seconds is good).
- **Test render** changes one of your recordings, picked at random. Listen to **Me** and to the character, then decide.

### The Claude circle

The round button in the corner is Claude. **To speak, press the small 🎤 on it, explain what should change (up to 5 minutes), and press again:** Claude hears it and starts working. Or open the circle and write: *"From 4:00 to 4:20 the mother stays in her chair."* Claude looks at the shots, changes how they were made, renders them again and checks the result. The old picture is kept, and Ctrl+Z undoes every edit.

It needs [Claude Code](https://claude.com/claude-code) on the same computer, signed in once. Claude can use only Zaude and read files; it cannot run commands. Shots can be made again when the project has their recipes (`recipes/NAME.json` beside `shots/NAME.mp4`).

### Every project has its own characters

**New project…** starts empty: own characters, own voices, own RefMods. **From another project…** copies characters over. A project folder can be moved to another computer, also from Linux to Windows. **Save .zd** puts everything into one file.

### Faster fine cutting

At the playhead: **Begin here**, **End here**, **Cut waiting time** (later shots move up, nothing is lost), **Slow shot after this** (continues from the last picture, for a thought) and **Better picture** for single shots. Cutting first or improving first makes no difference.

- **Better picture → H3 Image, sharpest** draws every different drawing of a shot again with the picture model MiniMax H3 Image (about half a minute per drawing). Lines get sharp, light and colours stay. Best for quiet shots and close-ups.
- **👄 Move the lips**: record the line, pull a frame around mouth and chin in the viewer, start. Only the mouth is drawn again, so that it moves with the new voice; everything around it stays untouched.
- **⇄ Old / new** compares and brings the old picture back.

A `.zd` file keeps the characters, their voices, tracks, recipes and notes. What you do in an opened `.zd` is also kept on the computer at once; **Save .zd** puts it into the file.

Voice conversion, speech recognition and pictures are made on a computer with a strong NVIDIA card (`voice-server/`, ComfyUI with MiniMax H3), over SSH or directly on it.

## Durable jobs on Tranklena

AI Studio (Mannimmate) jobs and Multi-Shot `.zidf` renders/storyboards are uploaded to the
`ZaudeRemoteRunner` service on tranklena and executed on the GPU box. Closing the laptop lid,
sleeping, or losing the network no longer aborts the job: Tranklena keeps running it, stores
status/results on disk, and Zaude resumes polling/finishes downloading when it reconnects. Connected machines receive self-contained job packets (Mannimmate, ZIDF, and universal `zaude_task` packets for FL2V/Combat/upscales/LipSync/Krea2/RefMod jobs), stream the same events, and download completed outputs/takes progressively. See [docs/REMOTE-JOB-RUNNER.md](docs/REMOTE-JOB-RUNNER.md) for machine registry, packet format, capabilities, and deployment.

## MiniMax H3 research for agents

For timed dialogue and movement, see [the continuity planner](docs/H3_CONTINUITY.md). The read-only MCP tool `zaude_plan_continuity` builds one prompt per turn and carries character order and explicit scene changes forward.

Call `zaude_h3_research({})` through Zaude MCP for the dated reference or `zaude_h3_research({"problem":"P03"})` for one topic. The [bundled snapshot](electron/h3-research.json) contains evaluation advice and evidence filenames. Full reports and the latest experiment register live in the separate local `H3_Research/` directory. Review new results there before updating the snapshot. Findings are advisory and do not change generation defaults.

## Highlights

- **Multi-Track Timeline & Gestures:** Dynamic video & audio tracks (auto-creates `V3`/`A3` once 2 channels are used), click-to-highlight/arm channels, magnetic snap, beat grid, Dance FX, selective HSL color grading, masking/cutouts, and self-contained `.zd` project files.
- **1-Shortcut Voice Recording & xVASynth:** Press **`Ctrl+Shift+R`** (or click **⏺ Record**) for a `3-2-1` countdown into the highlighted audio channel. Right-click any audio clip to convert its voice profile with **xVASynth** (character browser, full settings, and **microphone voice cloning**).
- **♫ Music Sync (Shazam + Spotify + Auto Sync 10%):** Adaptive multi-window Shazam/AudD recognition, official Spotify metadata lookup, overlap-weighted spectral alignment, automatic early song-ending trimming, and 1-click **Auto Sync 10%** room-voice ducking.
- **Mannimmate AI Studio & Combat Memory:** RefMods, FrameToFrame (FL2V), FrameContinue (latent chaining), 2× Upscale & Face-Fix, Multi-LoRA Combat Studio (`M1–M4` & Boss Fight presets), auto-audit, export-win learning, and 30s reference-video move discovery.
- **Story Architect, Layered Memory & Printer-Style GPU Spooler:** 2-stage Rough → Detailed Plot continuity compiler (locked scene lighting, camera framing checks, strict per-shot RefMod omission, dialogue headroom), 3-layer compact memory, and a printer-style GPU waitlist with 10-minute idle takeover & user preemption/resume.
- **CLI-First MCP Server (72 Tools):** Connect Claude, Codex, Antigravity, or OpenCode directly to Zaude (`zaude_goal_guide`, `zaude_story_*`, `zaude_queue_story`, `zaude_gpu_*`, `zaude_music_*`, `zaude_leave_feedback`, and live timeline editing).

## Agent Start Here (required onboarding)

Open **Help & Tips → 🧭 Agent Start Here** for the optimized Zaude workflow and consistent-anime-series playbook. Agents cannot use Zaude work tools until they read it and pass its checkpoint: MCP agents call `zaude_read_agent_guide` then `zaude_acknowledge_agent_guide`; direct HTTP agents use `/api/agent/guide` and `/api/agent/acknowledge` plus the `X-Zaude-Agent-Session` header; AI Chat fenced calls need the `Zaude-Guide-Answer:` line. The rule audit and P0/P1/P2 series priorities are in [docs/RULE_AUDIT.md](docs/RULE_AUDIT.md).

## Multi-Shot (ZIDF)

Click **🎬 Multi-Shot** in the studio bar (or add the *Multi-Shot* window from **Windows**), press **📂 Upload .zidf**, pick a ZIDF episode definition (or drop the `.zidf` on the panel), then press **🎬 Generate**. Zaude runs `timing_engine/zidf` against your ComfyUI server: it checks models/nodes/RefMods, renders every shot in order (chaining `continue` shots to their parents' latents), applies the approved edits and assembles the episode MP4 under `~/Videos/Zaude Multi-Shot/<episode>/<tier>/`. Progress, per-shot lines, errors and the output path stream into the panel (with **Check server**, **Dry run**, tier selection, custom ComfyUI URL/output folder and **Cancel**).

Need to author a `.zidf`? Open **Help & Tips → 📦 ZIDF** for a copy-ready AI agent prompt covering the ZIDF 1.2 schema, pinned models/node packs/builder hash, validation rules, render/check commands and a working Python starter template (also reachable from the Multi-Shot panel's **📖 ZIDF prompt** button).

### Shot Composer (cohesive compositions)
Use **🎞️ Compose Shot** beside the prompt box (or the `zaude_compose_shot` / `zaude_plan_shot_sequence` MCP tools) to build validated prompts with one lens, one motivated camera move, foreground/midground/background depth, blocking, lead room, lighting and negative rules from 12 curated compositions and 3 style anchors. Sequence Planner varies neighboring compositions while locking style and scene. See [docs/SHOT_COMPOSER.md](docs/SHOT_COMPOSER.md).

### Storyboard first frames (cheap preview pass)
After importing a `.zidf`, press **🎞️ Generate Single-Frame Storyboard** to render every shot as a fresh preview at the lowest practical settings and extract its first frame into a grid + contact sheet:
- **5 frames (0.21 s) @ 24 fps** — MiniMax H3's minimum; its frame grid is `17k+5` (5, 22, 39, …) and the Easy node's `seconds` minimum is 0.2, so one frame is not possible.
- **576×320 custom canvas · 4 steps** with the Turbo LoRA, no latent chains, no edits and no audio conditioning (chained shots are rendered fresh so each shot gets its own composition preview).
- The full shot prompt is **compacted** for 5 frames: timestamps, dialogue tags, soundscape/music are removed, the setting/style/subject anchors and every action beat are kept, and H3 prompt speed modifiers are raised to `at fast speed` / `with large amplitude`, with an explicit instruction to compress the whole action into the preview.
- Outputs land under `<outDir>/storyboard/` (`frames/<Scene>/<ID>.jpg`, `320/takes/<Scene>/<ID>.mp4`, `manifest.json`, `contact_sheet.jpg`). Re-running reuses cached clips for unchanged shots.

### Recast characters + RefMods / reference images
In **🧬 Characters & RefMods** rename a recurring character (display/first/last name, including literal mentions and `{{char:...}}` placeholders across every shot), choose a reference source, then **💾 Apply Recast → Save .zidf**:
- **RefMod pack**: pick a `.safetensors` file or a Zaude RefMod library entry (resolved from local caches / the server over SSH when configured). The pack is embedded in the new `.zidf`, and every shot where the character appears gets a `GEN.refmods` binding (`CHARACTER.refmods` is updated); subject headers are renumbered to match loaded RefMod slots.
- **Reference image**: optional PNG/JPG/WEBP, embedded as `identity_style` conditioning on fresh shots with a `<Picture N>` reference lock note (chained shots stay valid because they inherit identity from their parent). Storyboard previews use it on every shot, including the fresh render of chained shots.
- The original `.zidf` is never overwritten; the new recast file is loaded into the panel so storyboard and full render use it.

## Install

Zaude is distributed via GitHub Releases (`LaudeDeflectere/Zaude`). If the repo is private, install the GitHub CLI (`gh`) and run `gh auth login` once first.

### Windows (`v0.3.2`)

Download either:
- **Portable `.exe`:** `Zaude-0.3.2-windows-x64.exe`
- **Installer (NSIS):** `Zaude-0.3.2-windows-x64-setup.exe`

Or paste this into PowerShell (one line):

```powershell
New-Item -ItemType Directory -Force "$HOME\Zaude" | Out-Null; gh release download --repo LaudeDeflectere/Zaude --pattern "*windows-x64.exe" --dir "$HOME\Zaude" --clobber; Start-Process (Get-ChildItem "$HOME\Zaude\*windows-x64.exe" | Select-Object -First 1).FullName
```

Windows SmartScreen may warn that the binary is unsigned — click **More info**, then **Run anyway**.

### Linux (`v0.3.2`)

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
