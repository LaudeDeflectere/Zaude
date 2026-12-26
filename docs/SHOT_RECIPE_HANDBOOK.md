# Zaude Anime Shot Recipe Handbook (Living Edition)

> **Purpose:** Battle-tested shot recipes, blocking patterns, step-tiering settings, and QA checklists distilled from producing *Level-1 Middle Manager in Another World* (`51` rendered shots: Episode 1, Episode 2, 5 Codex Bridge Shots, 4 QA Regenerations, and a 6-shot 30s Anime Opening). Continually refine and append winning recipes below as we test new models, LoRAs, and genres.

---

## 1. Golden Production Settings (RTX 3090, Locked `640p`)

Keep resolution **locked at `640p` (`1152×640`, `16:9`, `24 fps`)** across an entire episode so cuts never shift sharpness or aspect, and tier **diffusion steps** by shot type (implemented automatically in `electron/story-architect.cjs` → `classifyShotStepTier`):

| Shot Tier | Use Cases | Mode | Steps | Measured Render Time (RTX 3090) |
| --- | --- | --- | --- | --- |
| **Normal — Fresh** | Dialogue, establishing, reactions, romance, RPG popups, group poses | `refmod` (`generate`) | **`4`** | `326–369s` (~5.5–6 min) |
| **Normal — Continue** | In-scene dialogue, reaction cuts, gentle motion | `continue` | **`5`** | `379–498s` (~6.3–8.3 min) |
| **Action — Fresh** | Standoffs, dynamic entrances, OP sakuga cuts, monster reveals | `refmod` (`generate`) | **`6`** | `380–475s` (~6.3–7.9 min) |
| **Action — Continue** | Judo throws, combat rolls, sword slashes, shockwaves, sprints | `continue` | **`7`** | `542–692s` (~9.0–11.5 min) |

### Hard Speed & Stability Rules
- **Cap `continue` shots at `6–7s`:** `continue` uses `context_length: 22` extra latent frames in $O(N^2)$ attention. An `8s` 2-RefMod `continue` shot (`Ep1_S11`) jumped to **`885s` (14.8 min)**; keeping `continue` shots at `6–7s` avoids the attention cliff.
- **Keep ComfyUI weights warm in VRAM:** Free execution cache first (`{"unload_models":false,"free_memory":true}`) and only unload models if free VRAM stays `< 800 MB` (`mannimmate/gpu_guard.py`).
- **Avoid 20-step `text-render` when possible:** A single `6s` `text-render` (`preset=normal`, 20 steps) took **`804s`**. For RefMod-free shots, either use the installed `minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors` LoRA at `8` steps or keep a cast RefMod in frame.
- **Subfolder RefMods:** Always resolve local Zaude slugs (`folder__char`) to `meta.json`'s ComfyUI `file` path (`folder\char`) — handled automatically by `resolveRefmodFile()` in `electron/mannimmate.cjs`.

---

## 2. Reusable Shot Recipes

### Recipe 1 — Skyward Anime OP / Establishing Intro (`Normal`, `4` steps, `5s`)
- **Proven Win:** `OP Shot 1` (`52f63a33bf1f_generate.mp4`, `340s`) — citadel → skyward crane → floating Goddess wink.
- **Framing & Lighting:** `wide_establishing` · `fantasy_day_bright`
- **Prompt Blueprint:**
  - *Camera:* `"Sweeping upward anime OP crane shot soaring through [floating petals / clouds] toward a bright sunlit sky above [landmark]"`
  - *Subject:* `"<Subject 1> floats gracefully in midair, hair and robes billowing in the breeze, turning toward camera with a radiant playful wink in a burst of golden sparkles"`
- **Why it works:** Strong vertical camera motion + single RefMod + bright daylight silhouette reads cleanly even at 4 steps.

### Recipe 2 — Dual-Heroine Dynamic Action Showcase (`Action`, `6` steps, `5s`)
- **Proven Win:** `OP Shot 2` (`aec1334135f8_generate.mp4`, `380s`) — Lyra & Elara sunlit meadow sword/staff pose.
- **Framing & Lighting:** `wide_establishing` · `fantasy_day_bright`
- **Prompt Blueprint:**
  - *Action:* `"High-energy tracking shot across [sunlit meadow / ruins]: <Subject 1> leaps forward spinning [weapon] while <Subject 2> twirls beside her raising [glowing staff] in a spiral of [color] light; both land side-by-side flashing confident smiles toward camera."`
- **Why it works:** Contrasting hair colors + contrasting weapon colors + side-by-side landing beat prevents character blending.

### Recipe 3 — Solo Comedic Reaction / Close-Up *(Anti-Clone Guard)* (`Normal`, `4` steps, `6s`)
- **Proven Win:** `Fix 1 / Ep1_S10` (`79411daf08f4_generate.mp4`) — clean solo Goddess Aurelia stunned reaction.
- **Framing & Lighting:** `medium_single` (or `close_up` with zero environment items in `mustShow`) · `continuityMode: "fresh"` when switching from a different character's shot!
- **Prompt Blueprint:**
  - *Anti-Clone Guard:* Explicitly specify `"sole <Subject 1> alone in frame with no other people"` and omit ALL off-screen RefMods from `visibleCharacters[]`.
  - *Eyeline:* Lock gaze direction (`"looking screen-left in stunned disbelief"`).
- **Lesson Learned:** Continuing from another character's latent into a solo reaction caused a **double-Kenji clone** (`Ep1_S10` v1). Use `fresh` generate (4 steps) for clean solo reaction cutaways when cast changes!

### Recipe 4 — Two-Side Standoff / Confrontation *(Strict Left/Right Eyelines)* (`Action`, `6` steps, `7s`)
- **Proven Win:** `Fix 2 / Ep2_S03` (`91a64c353094_generate.mp4`, `475s`) — Elara & Lyra screen-left facing bandits screen-right.
- **Framing & Lighting:** `wide_establishing` · `night_clear` + explicit `"warm glowing wall lanterns illuminating every face clearly"` (prevents dark muddy silhouettes!).
- **Prompt Blueprint:**
  - *Blocking:* `"<Subject 1> stands at far screen-left; <Subject 2> stands directly in front of her on screen-left, turning her body, fierce glare, and drawn blade strictly SCREEN-RIGHT to confront [enemies] on screen-right who step forward facing SCREEN-LEFT."`
- **Lesson Learned:** Without explicit `SCREEN-LEFT` / `SCREEN-RIGHT` body+weapon+gaze vectors, models frequently turn defenders *away* from enemies (`Ep2_S03` v1).

### Recipe 5 — Sakuga Combat Move & Concrete Hit-Feedback (`Action`, `6–7` steps, `6–7s`)
- **Proven Wins:** `Ep2_S05` (judo shoulder throw), `Ep2_S11` (low combat roll + pillar-vault spinning slash), `Ep2_S12` (Lightning Lance), `Ep2_S14` (*Executive Veto* rescue shockwave).
- **Framing & Lighting:** `medium_wide` · `tavern_warm_torch` or `night_clear`
- **Prompt Blueprint:**
  - Structure every combat shot as **Setup → Atomic Move → Concrete Physical Hit-Feedback**:
    1. *Incoming threat:* `"As [enemy] swings a wide [hook / claw]"`
    2. *Atomic move:* `"<Subject 1> drops into a low combat roll underneath with stone dust kickup, springs onto a broken pillar, and launches a spinning roundhouse slash"` (or `"ducks under and executes a side-swap judo shoulder throw"`)
    3. *Hit-feedback:* `"sending bright impact sparks scattering and knocking [enemy] skidding backward across the flagstones into a cloud of dust."`
- **Why it works:** Concrete ground/dust/recoil physics grounds the motion and avoids floaty morphing.

### Recipe 6 — Romantic / Emotional Blush Moment (`Normal`, `5` steps, `6–7s`)
- **Proven Wins:** `Ep2_S15` (`498s` @ 5 steps) + `Ep2_S16` (`379s` @ 5 steps).
- **Framing & Lighting:** `medium_two_shot` → `close_up` · warm flickering light + drifting embers.
- **Prompt Blueprint:**
  - Keep `mustShow` on `close_up` strictly to face-level cues (`["sparkling eyes", "deep rosy blush on her cheeks", "shy warm smile"]`) — never list background/full-body items in a `close_up`.
  - Give dialogue `>= 0.9s` breathing room after the last word so the blush expression lands cleanly.

### Recipe 7 — In-World RPG HUD / Status Popup *(Anti-Clone Guard)* (`Normal`, `4` steps, `6s`)
- **Proven Win:** `Fix 3 / Br_01` (`181989adfaed_generate.mp4`, `383s`) — sole Kenji holding red pen beside razor-sharp `EXECUTIVE VETO: TEST CAST COMPLETE`.
- **Framing & Lighting:** `medium_single` · warm lantern-lit night.
- **Prompt Blueprint:**
  - Explicitly anchor **prop-to-popup spatial relationship**: `"exactly ONE <Subject 1> alone in frame on screen-left holding briefcase in left hand and raising red ballpoint pen in right hand; a crisp glowing golden RPG popup floats directly beside the raised pen tip reading 'EXACT SHORT TEXT' before he lowers the pen."`
- **Lesson Learned:** Keep HUD text short (`2–4` words, ALL CAPS) and explicitly state `"exactly ONE <Subject 1> alone in frame"` to prevent duplicate characters (`Br_01` v1).

### Recipe 8 — Monster-Behind / Party-Fleeing Directional Blocking (`Action`, `6` steps, `6s`)
- **Proven Win:** `Fix 4 / Br_05` (`3a4d4c9739ef_generate.mp4`, `478s`) — single brute rising on screen-left while single Kenji/Elara/Lyra flee screen-right toward exit archway.
- **Framing & Lighting:** `wide_establishing` · `tavern_warm_torch`
- **Prompt Blueprint:**
  - Explicitly separate **body velocity direction** from **head glance direction**: `"Far in the background on SCREEN-LEFT, exactly ONE [monster] rises out of settling dust. In the foreground on center-right, exactly ONE <Subject 1>, ONE <Subject 2>, and ONE <Subject 3> keep their bodies and running motion facing strictly SCREEN-RIGHT toward the exit stairs; only <Subject 3>'s head turns briefly screen-left over her shoulder while pointing urgently SCREEN-RIGHT."`
- **Lesson Learned:** Saying *"looks back at the monster while fleeing"* without separating body direction vs. head turn causes characters to run *toward* the monster (`Br_05` v1).

### Recipe 9 — Grand Multi-Heroine Group Finale (`Normal`, `4` steps, `5s`)
- **Proven Win:** `OP Shot 6` (`b519a3a46de8_generate.mp4`) — all 6 female heroines + Kenji raising his pen on a sunlit hilltop.
- **Framing & Lighting:** `wide_establishing` · `fantasy_day_bright`
- **Prompt Blueprint:**
  - Assign explicit depth planes: floating character (`Goddess`) above in the sunburst, protagonist (`Kenji`) centered raising signature prop, heroines arrayed cleanly across left/right foreground with distinct color silhouettes, smooth camera pullback.

---

## 3. Continuity, QA & Post-Production Stitching Checklist

### Pre-Render (Script & Validation)
1. **Lock lighting & acoustics per scene:** Never mix daylight/fluorescent/torchlight keywords inside a scene.
2. **Strict `visibleCharacters[]`:** Omit off-screen characters so their RefMods are never loaded.
3. **Verbatim `entryState` handoff:** For every `continue_latent` shot, copy the previous shot's `exitState` verbatim into the next shot's `entryState` (`10/10` validation score).
4. **Dialogue headroom:** Keep spoken words under `(durationSec - 0.8) * 2.5` so every line has `>= 0.45s` breathing room.
5. **Pre-render Codex audit:** For complex blocking or regenerations, run `codex exec` on the story JSON to catch missing motivation beats, name-introduction gaps, or ambiguous eyelines *before* spending GPU time.

### Post-Render (Visual QA & Final Stitch)
1. **4-frame contact sheet sweep:** Generate `tile=4x1` contact strips for every shot (`fps=0.6–0.8`) and visually inspect (plus run `codex exec -i sheet.jpg`) for:
   - Duplicate character clones (`Ep1_S10` v1, `Br_01` v1)
   - Reversed eyelines / facing direction (`Ep2_S03` v1, `Br_05` v1)
   - Trailing black/blank frames (`Ep1_S06`)
   - Pre-fight / wrong-scene head bleed (`Ep2_S04`, `Ep2_S06`)
2. **Mandatory `continue` overlap trim (`~1.00s–1.25s`):**
   - `refmod/continue` (`seed_video_reserved_seconds: 1.0`) prepends `1.00s` of the previous shot's tail.
   - Always run boundary MAE frame comparison across consecutive clips and trim `trim=start=1.00` (video + audio `atrim=start=1.00`) on every `continue` boundary! *(Removed `21.00s` of repeated frames across our 41-shot movie!)*
3. **Unified FFmpeg normalization:** Normalize every clip to `1152×640`, `setsar=1`, `fps=24`, `yuv420p`, `48 kHz` stereo AAC (`192 kbps`), H.264 `CRF 18` + `+faststart`.

---

## 4. Known Failure Modes & Instant Fixes

| Symptom | Root Cause | Instant Fix |
| --- | --- | --- |
| Duplicate protagonist / clone in frame | Continuing from another shot's latent into a solo reaction or vague subject count | Use `continuityMode: "fresh"` + `"exactly ONE <Subject 1> alone in frame"` |
| Defender looks away from enemies | Missing explicit `SCREEN-LEFT` / `SCREEN-RIGHT` body + weapon + gaze vectors | Lock left/right positions and facing vectors explicitly (Recipe 4) |
| Party runs *toward* monster while fleeing | Prompt says "glancing back at monster" without separating body velocity vs. head turn | Lock all bodies/movement strictly `SCREEN-RIGHT`; only one head turns `screen-left` (Recipe 8) |
| Dark/muddy night alley faces | `night_clear` without practical light source | Add `"warm glowing wall lanterns illuminating every face clearly"` |
| `refmod/continue` fails in 12–15s | Subfolder RefMod passed as `__` slug instead of `\` path, OR RefMod signature changed on latent | `resolveRefmodFile()` in `mannimmate.cjs` + `refmodKey` `seedVideo` fallback in `gpu-spooler.cjs` |
| 1.0s stuttering repeat at every cut | `refmod/continue` prepends `1.0s` seed overlap | Auto-trim `1.00s` head on `continue` clips during FFmpeg stitch |

---

## 5. Living Refinement Log (Append New Wins Here)

- **2026-12-09 (v1.0 — *Level-1 Middle Manager* Ep1 + Ep2 + 5 Bridges + 30s OP):**
  - Established locked `640p` + `4/5` Normal vs `6/7` Action step tiering (~25–30% faster normal shots with zero resolution mismatch).
  - Verified Codex pre-render + visual contact-sheet QA loop fixed 4/4 defective shots on first regeneration.
  - Verified `21.00s` overlap cleanup across 41 stitched clips and 6-shot English-vocal 30s Anime OP pipeline.


## 2026-12-14 Production & Optimization Learnings (V3 Cast HD + 20-Min Anime Episode)

- **720p VRAM Spill Cap vs. 640p 10-Step Fallback (RTX 3090 24 GB)** (`rule_e38aa39d`):
  - `720p (1280×720)` at `8` steps with `7s @ 24 fps` (`168` frames) and `3` RefMods spilled past 24 GB VRAM into DynamicVRAM RAM offloading (`919s` / `15.3 min`).
  - **Rule:** Cap `720p / 8-step / 24 fps` dynamic shots at **`<= 5s` (`<= 120` frames) and `<= 2` RefMods** (`~6–7 min`). If a dynamic shot needs `>= 6s` or `>= 3` RefMods, use **`640p (1152×640)` at `10` steps** so it stays 100% inside VRAM with razor-sharp detail and zero blur.
- **Anime "On Twos" (`12 fps`) + Longer Takes (`9–10s`) for Dialogue, Banter, Flashbacks & Scenery** (`rule_1e46d173`):
  - `10s @ 12 fps` = `120` frames (identical latent count to `5s @ 24 fps`, `~2.6–3.2 min`), delivering **~2.2× more screen time per GPU hour** and zero `continue_latent` `1.00s` overlap waste. Reserve `24 fps` for dynamic/sakuga action shots.
- **Minimize RefMods Per Shot (`<= 2`) & Stage-Chain Batches** (`rule_1258876f`):
  - Measured OP V2 scaling: `1–2` RefMods = `154–209s`; `3` RefMods = `244–292s` (`+45%`); `6–7` RefMods = `311–389s` (`+100%`).
  - Use classic anime shot/reverse-shot (`1–2` RefMods) and `0`-RefMod scenery plates. Stage-chain in batches: **(1) ComfyUI video batch (keep H3+CLIP hot) → (2) Qwen3-TTS `/qwen/speak` locked-voice batch → (3) `2x-NomosUni SPAN` / `SeedVR2` HD upscale batch**.
- **Bespoke `v3_bundle` RefMods + Qwen3-TTS Locked Cast** (`rule_0fd15e7f`):
  - Always bind all named characters to `level_1_middle_manager/*_2d_v3_bundle` RefMods (full-body anime model sheets + baked Qwen3 voice reference), then overlay/mix locked Qwen3-TTS stems from `http://tranklena:8796/qwen/speak` (`qwen_cast.json`).
- **Remaster_20min QA Defect Prevention**:
  - Always light dark dungeon/night interiors with explicit warm amber `2700K` torch key + cool-blue rim light so midtones stay readable.
  - Never run fast action/punches at 4 steps (causes ghosting/limb smears); keep UI overlays separate from character bodies.
