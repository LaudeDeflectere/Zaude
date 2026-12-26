# Sakuga Action, 12 Principles & Beat-Synced Anime OP Playbook (Zaude)

This is the verified production reference for generating 10/10 anime action, sakuga combat, heroic walks, and beat-synced 90-second Anime Openings (OPs) in Zaude using MiniMax H3 Singularity on Tranklena.

---

## 1. Tranklena GPU & Exact Verified Model Stack

- **ComfyUI Endpoint:** `http://127.0.0.1:8189` (SSH tunnel to `tranklena:8190`).
  - If down, restart cleanly via: `ssh tranklena "schtasks /Run /TN ZaudeComfy8190"`.
  - **ALWAYS** call `client.wait_idle()` before submitting a job so active user jobs are never interrupted.
- **Exact Models Installed on Tranklena (Do NOT substitute):**
  - **Diffusion UNET:** `Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors`
  - **Text Encoder (CLIP):** `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` *(Note: `int8_convrot` is NOT installed on Tranklena.)*
  - **Video/Audio VAEs:** Loaded via `timing_engine.action_lock.run_experiment.build_h3_experiment_graph`.
- **Native Frame Grid (24 fps):** MiniMax H3 requires `17k + 5` frames:
  - `39f = 1.625s`, `56f = 2.333s`, `73f = 3.042s`, `90f = 3.750s`, `107f = 4.458s`, `124f = 5.167s`.
  - Keep max `124f` at `640P` (`1152x640`) for guaranteed zero-OOM execution on RTX 3090 (24 GB).

---

## 2. Proven Sampling & Quality Recipe (User-Approved 10/10)

| Shot Type | Resolution (Draft -> Final) | Steps | Sampler / Scheduler | Turbo LoRA | Why |
|---|---|---|---|---|---|
| **Emotional / Character / Heroic Walks** | `320P` (`576x320`) -> Native `640P` (`1152x640`) | **`14` steps** | `res_multistep` / `beta57` | **OFF** | Preserves organic painted anime motion blur; 4-6 step turbo or Stage-2 DENO over-sharpens and looks artificial/fake. |
| **High-Action Sakuga Fights & Sprints** | `320P` (`576x320`) -> Native `640P` (`1152x640`) | **`18–20` steps** | `res_multistep` / `beta57` | **OFF** | Extra denoising passes stabilize fast limbs, smears, dust shockwaves, and 3D camera orbits at native 640p. |

- **CRITICAL RULE:** Do **NOT** run Stage-2 DENO upscaling on sakuga shots — users prefer the natural motion blur of native `14–20` step `res_multistep / beta57` (Lanczos scale only when previewing 320p drafts; render native `640P` `1152x640` directly for approved finals).

### Proven LoRA Stacks (`timing_engine.action_lock.compiler.COMBAT_LORAS` & `sakuga_techniques.CROWN_VFX_LORA`)
- **Character / Walk / Drama Shots:**
  - `motion_repair_v2` (`strength: 0.45`)
- **Sakuga Combat / High-Action Shots:**
  - `h3_combat_v2` (`strength: 0.55–0.60`)
  - `h3_fight_flow_v2` (`strength: 0.55–0.60`)
  - `motion_repair_v2` (`strength: 0.50–0.55`)
  - `CROWN_VFX_LORA` (`strength: 0.35`)

---

## 3. Reference Image Conditioning (`media_1..3` Zero-Text Plate Rule)

1. **NEVER feed raw multi-panel character turnaround sheets or setting boards directly into H3.** Text labels, height bars, and borders bleed into video.
2. **Crop clean, single-pose, zero-text PNG plates** for each character (full body + face close-up) and each location, and visually inspect a verification contact sheet before rendering.
3. Wire up to 3 plates into `MiniMaxH3Easy_SatoDive` (`mode="reference"`, `media_1..3`, `media_type_1..3="image"`) and ALWAYS structure prompts with explicit `subject_definitions:` + `summary:`:
   ```text
   subject_definitions:
   <image 1> is Kuze Ritsu, a lean 16-year-old teenage boy with messy black hair, sharp amber eyes, silver Bolnisi cross pendant...
   <image 2> is Daigo Arakawa, a towering 190cm muscular delinquent with spiky maroon hair, vertical scar over his left eye...
   <image 3> is the Kiyomizu High School sunlit hallway corridor...

   summary:
   [reference generation] ...
   ```

---

## 4. Spatial Interaction Blocking & 12 Principles of Animation

- **Action Lock & Choreography Compiler:**
  - Module: `timing_engine/action_lock/compiler.py` (`ChoreographyCompiler`, `ActionGraph`, `ActionNode`, `ActorState`, `TimingConfig`).
  - Heroic walk & combat primitives: `timing_engine/action_lock/primitives_catalog.json`.
  - All 12 Sakuga techniques: `timing_engine/action_lock/sakuga_techniques.py`.
  - Disney / Alan Becker 12 Principles of Animation (Anticipation, Follow-Through, Overlapping Action, Arcs, Slow In/Slow Out, Staging, Appeal, etc.): `timing_engine/action_lock/animation_principles.py`.
- **CRITICAL SPATIAL INTERACTION RULE (Left-vs-Right Staging):**
  - If you only describe "A punches B" or "A whispers to B", video models often place both characters side-by-side facing the camera or 2 meters apart.
  - **ALWAYS specify explicit screen slots and facing directions:**
    - *Confrontation / Block:* `"on the LEFT side of frame, Daigo lunges from LEFT to RIGHT punching straight toward the right; on the RIGHT side of frame, Ritsu faces LEFT directly toward Daigo, catching Daigo's fist dead-stop in his raised left palm at center frame."`
    - *Whisper / Manipulation:* `"Daigo stands on the LEFT; Reina stands RIGHT BESIDE him touching his shoulder, leaning in so her lips are inches from his right ear."`
- **Action-From-Frame-1 Rule:** On high-energy musical drops, explicitly prompt `"starting IN MID-ACTION from the very first frame"` (or trim any dead leading frames during assembly) so the drop never opens on an empty corridor/rooftop.
- **Anticipation Frames on Direction Changes:** When a character grins at the camera and sprints off in a new direction, include clear anticipation/weight-shift frames before the launch.

---

## 5. Deterministic Sakuga Post-FX & Seamless Retiming

- **Deterministic Post-FX (`timing_engine.action_lock.sakuga_techniques.apply_post_fx_pipeline`):**
  - First extract a contact sheet of the rendered fight clip (`evaluate_sequence.extract_contact_sheet`) to find the **EXACT contact frame** (never guess!).
  - Apply deterministic post-FX anchored to that exact frame:
    ```python
    apply_post_fx_pipeline(
        src_mp4,
        fx_mp4,
        [
            ("hit_stop", {"hold_frames": 3}),
            ("impact_frames", {"duration": 2, "invert_first": True}),
            ("camera_whip_shake", {"duration": 8, "max_px": 10, "zoom_peak": 1.08}),
        ],
        impact_frame=exact_contact_frame,
    )
    ```
- **CRITICAL RETIMING / SPEED-RAMP RULE (Zero Repeated Frames):**
  - **NEVER** slice and concatenate compressed H.264 chunks with `-ss`/`-to` for slow-motion or speed-ramps — GOP keyframe rounding causes visible repeated frames at seams.
  - Always decode to exact PNG frames and sample strictly monotonically (or apply a single continuous `minterpolate` pass).

---

## 6. Two-Stage Beat-Synced Anime OP Production Workflow

1. **Audio Beat & Energy Mapping:** Decode the OP track via `ffmpeg` to float32 PCM (`16 kHz` mono), compute `0.5s` RMS energy bins to pinpoint exact intro ramps, surges, quiet breaks, chorus drops, and outro resolves.
2. **Stage 1 — Fast `320P` Draft (`576x320`, `14` steps):**
   - Cache every shot individually to `raw/<shot_id>.mp4` (100% resumable).
   - Conform each shot smoothly to its exact musical slot (`setpts=target_dur/avail_dur*(PTS-STARTPTS)`), add short `0.20–0.25s` white light-leak flash bridges on emotional transitions, hard-cut on combat beats, and mux the exact master audio track (`90.000s`).
3. **Granular 6-Frame Filmstrip Audit:**
   - Extract 6 frames (`4%, 22%, 40%, 58%, 76%, 94%`) per shot across the entire timeline and inspect visually for: slow starts vs. audio ramp, spatial positioning errors, cloth/limb morphs, and dead leading frames.
   - Re-render ONLY the flagged shots at `320P` until all 90 seconds flow seamlessly.
4. **Stage 2 — Native `640P` Final Master (`1152x640`):**
   - Re-render all locked shots natively at `640P` using the winning seeds/prompts (`14` steps for drama/walks, `18–20` steps for high-action sakuga takes).
   - Output BOTH the full-bitrate master (`CRF 16`) AND an inline-playable **under-20 MB preview** (`CRF 30`, AAC `128k`, `-movflags +faststart`) for UI display limits.

### Reference Production Scripts (Ready to Copy/Adapt)
- `timing_engine/action_lock/run_jobunda_showcase.py` — 3-shot character-locked Sakuga 12 + heroic walk showcase.
- `timing_engine/action_lock/run_jobunda_op_draft.py` — Stage 1 beat-synced 90s OP generator.
- `timing_engine/action_lock/run_jobunda_op_v2.py` — Granular 6-frame audit + targeted 320p re-renders + fluid optical bridges.
- `timing_engine/action_lock/run_jobunda_op_640p.py` — Stage 2 native `640P` (`1152x640`) master with `18–20` step action passes.
- `timing_engine/action_lock/remake_op_s11_s12_640p.py` — Single-scene surgical `640P` remake & instant re-mux.

---

## 7. System-Wide Character Identity & Solo Close-Up Lock (Zero Unreferenced-Character Hallucination)

**CRITICAL H3 RULE (Prevents "Wrong Person Drawn" & Wardrobe Drift System-Wide):**

1. **NEVER mention any character in a prompt unless their reference plate is attached in `media_1..3` AND explicitly bound via `subject_definitions:`!**
   - If a shared scene-level lighting/time-of-day lock is prepended to every shot in a scene, that scene lock MUST be **100% character-free** (time-of-day, light color, shadows, room atmosphere ONLY).
   - If a solo close-up of Character A accidentally includes a scene header mentioning Character B ("Ritsu wears X; Mother wears Y") while only Character A's face plate is attached, MiniMax H3 will **pull the camera back into a two-shot and hallucinate a random stranger** for Character B!
2. **Always bind every attached reference image with explicit `subject_definitions:`:**
   ```text
   subject_definitions:
   <image 1> is Ritsu's Mother, a 40-year-old composed woman with long wavy dark charcoal-black hair, amber eyes, silver bar drop earrings, dark burgundy-brown knit cardigan over a cream pleated blouse.
   <image 2> is the nighttime Japanese home setting.

   summary:
   ...
   ```
   Without explicit `<image N>` binding, H3 drifts toward generic anime archetypes (wrong hair color, wrong sweater color, wrong earrings).
3. **Solo Close-Up Framing & 180° Off-Axis Eyeline Lock:**
   - For solo `CU`/`MCU` dialogue or reaction shots, attach ONLY that single character's face plate (`<image 1>`) + setting (`<image 2>`), state **"Tight solo head-and-shoulders close-up of ONLY `<image 1>` alone in frame (NO second person visible in frame)"**, and **never name the off-screen listener** in the visual description.
   - **NEVER let dialogue characters stare dead-on into the camera lens** (breaks shot-reverse-shot immersion!). Enforce strict **180-degree off-axis 3/4 eyelines**:
     - Screen-left character's Solo CU: **3/4 angle facing and looking slightly OFF-SCREEN RIGHT** (toward their conversation partner, NOT looking at the camera).
     - Screen-right character's Solo CU: **3/4 angle facing and looking slightly OFF-SCREEN LEFT** (toward their conversation partner, NOT looking at the camera).
4. **Hybrid Resolution Budget Strategy (`480P` CU-Heavy Latent Dialogue + `640P`/`768P` Fights Only):**
   - Favor **close-up (`CU`/`MCU`) heavy coverage** for dialogue scenes — close-ups are dramatically cheaper to make look crisp, and at close-up framing **`480P` (`854x480`, `10–12` steps, latent-chained from 2 base off-axis 3/4 CU anchors)** is nearly indistinguishable from `640P` while rendering ~2.5× faster.
   - Reserve native **`640P` (`1152x640`)** or native **`768P` (`1376x768`, `86x48` latent)** (`16–20` steps + Sakuga Combat LoRAs) specifically for **fight / high-action sakuga sequences** where full-body movement and wide framing actually benefit from the higher resolution.
   - **Empirical Native `768P` (`1376x768`, `16` steps, RTX 3090 24 GB) Latent-Continuation Sweet Spot (incl. fixed `22f` / `0.917s` context cost):**
     - `2.50s` → `171.7s / net s` (too short — `22f` overhead dominates)
     - **`3.25s` → `157.1s / net s` (optimal minimum!)**
     - **`4.00s` → `157.5s / net s` (tied sweet spot!)**
     - `4.75s` → `165.5s / net s` (quadratic attention climbs back up)
     - **Empirical Combat LoRA Strength Guide (Verified 4-way `768P` Sweep):**
     - `0.40` (`h3_combat_v2: 0.40`, `h3_fight_flow_v2: 0.40`, `motion_repair_v2: 0.35`): **Best controlled combat** (crisp readable staging + punchy counter recoil).
     - `0.60` (`h3_combat_v2: 0.60`, `h3_fight_flow_v2: 0.55`, `motion_repair_v2: 0.45`): **Most fluid kinetic motion** (best for high-speed dashes/flurry exchanges).
     - `0.25` behaves nearly identically to `0.00` base motion.
     - **Smear Localization Note:** Current `H3_Combat_V2` applies smear globally (softening low-motion faces/torsos). Pair `0.40`/`0.60` renders with `restore_shot.py` (MiniMax H3 Image → RIFE → Real-ESRGAN) to snap low-motion faces/ink crisp, and when refining combat LoRAs in Colab, explicitly caption **localized limb/impact smears + razor-sharp faces/low-motion torsos**.
   - **Rule:** Keep native `768P` latent-chained chunks at **`3.25s – 4.00s`** (never over `5.0s`).
4. **Wardrobe-Ref Alignment:**
   - Never attach a full-body reference plate wearing Outfit A (e.g., school blazer) when prompting Outfit B (e.g., track-club tracksuit or casual home t-shirt). Use the character's **face-only crop** (`*_face.png`) plus an explicit wardrobe description + negation (`"NOT a school blazer"`).
5. **Stepped Anime Frame-Rate Cadence (On 2s / On 3s — Zero "Video-Game Smoothness"):**
   - Real Japanese TV anime is almost never smooth 24 fps interpolation (which makes AI video feel like a 3D video game cutscene).
   - Always conform shots onto the `24 fps` master timeline with **authentic stepped anime cadence** via FFmpeg (`fps=<draw_fps>,fps=24`):
     - **Calm dialogue & reactions (`CU`/`MCU`):** **On 3s (`fps=8,fps=24`)** — crisp cel-held timing.
     - **Medium motion, walks, emotional blocking:** **On 2s (`fps=12,fps=24`)**.
     - **Peak sakuga fight impacts (`S01`, `S11`):** **On 2s (`fps=12,fps=24`)** or `fps=16,fps=24` for kinetic weight without floaty game-engine smoothness.
6. **Passage-of-Time & Automated Codex Visual QA:**
   - Lock every scene to an explicit clock time & lighting tag (morning → midday → late afternoon → near-dusk sunset → night → midnight).
   - Score rendered per-scene contact sheets against the base character reference grid via `codex exec -i base_characters_ref.jpg -i scene_SXX.jpg --output-schema ...` to automatically flag and re-render any lighting, artstyle, or character/wardrobe drift.
7. **Local Tranklena `MiniMax H3 Image → RIFE v4.6 → Real-ESRGAN` `1080p` Anime Upscaler (100% Free, Local):**
   - **When to Use vs. Leave As-Is:**
     - **Fast Action / High-Speed Fight Cuts:** **Leave as-is** at native `768P` / `640P` video generation (fast exchanges already read best with native kinetic motion and do not benefit from per-frame `6 fps` H3-Image restyling).
     - **Slow Scenes, Hero Close-Ups & Slow-Motion Impact Beats:** **Use the `MiniMax H3 Image` upscaler** (`1920×1088` @ `6` steps) where low-motion detail, eyes, and cel linework shine.
   - **Strict Character-Reference & Lighting Match Rule (CRITICAL):**
     - **ONLY attach a character reference image (`<image 2>`) that matches the ACTUAL character visible in the video clip AND matches their scene outfit/lighting/background palette.** Never pass a mismatched studio character sheet or wrong character ref — otherwise the upscaled character and the background will look pasted/mismatched. Prefer a clean anchor frame from the same scene or a lighting-matched crop of the exact character on screen.
   - **Verified 8-Node ComfyUI Graph (RTX 3090):** `UNETLoader("minimax_h3_image_pruned_int8_convrot.safetensors")` + `CLIPLoader("qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", type="minimax")` + `VAELoader("minimax_h3_image_vae_fp16.safetensors")` + `MiniMaxH3ImageConditioning` + `ConditioningZeroOut` + `KSampler(steps=6, cfg=1.0, sampler="euler", scheduler="simple")`. (Do NOT use `MiniMaxH3Easy_SatoDive(mode="image")` with `MiniMaxH3DualClockSamplerT8`, which throws `IndexError` in image mode.)
   - **Empirical Resolution × Step Economy Benchmark (Unique Keyframe Wall Time):**
     - `1280×720` @ `4` steps: `~33.5s` | `1600×896` @ `4` steps: `~33.6s` | `1920×1088` @ `4` steps: `~35.0s`
     - `1600×896` @ `6` steps: `~38.0s` (`16.95s` diffusion + `~21s` Qwen3-VL encode)
     - **`1920×1088` @ `6` steps: `~40.0s` (`18.86s` diffusion + `~21s` Qwen3-VL encode) — WINNER!** Because Qwen3-VL prompt/image encoding is a flat `~21s` regardless of output resolution, full `1920×1088` @ `6` steps costs only `+6.5s/frame` over `720p_4st` while delivering noticeably sharper golden eyes, Bolnisi cross detail, and crisp ink lines.
   - **Economical Cadence & Post Pipeline:** Sample every 4th source frame (`6 fps` keyframes), interpolate 2× with `rife-ncnn-vulkan.exe` (`rife-v4.6`) to `12 fps`, upscale/clean with `realesrgan-ncnn-vulkan.exe` (`realesr-animevideov3 -s 2`, `~8–13s` total on RTX 3090), and conform to `1920×1080` `24 fps` **on-2s** (`fps=12,fps=24`).
   - **Prompt Isolation Guard:** Explicitly isolate the hero `<image 2>` to their exact position while forbidding copying their face/blazer onto attackers or background students.
