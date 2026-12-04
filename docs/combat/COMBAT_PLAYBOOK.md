# Zaude Combat & Combat Memory Playbook (MiniMax H3)

This playbook is live-synced with `memory/combat-memory.json` and exposed to AI agents (Codex, Claude, Antigravity, OpenCode) via Zaude's Help page (**🥊 Combat & Memory** tab), HTTP API (`/api/combat/memory`, `/api/combat/presets`), and MCP tools (`zaude_get_combat_memory`, `zaude_list_combat_presets`, `zaude_add_combat_move`).

## 1. Verified Combat Methods (RTX 3090, 640p, 24 fps)

| Method ID | Label | Model | Steps | Sampler / Scheduler | LoRA Stack | Best For |
| :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| `m4_hybrid_champion` | **Hybrid Champion (M4)** | `Singularity v1.3` | 20 (No-Turbo) | `res_multistep / beta57` | `H3_Combat_V2 (0.60)` + `H3_Fight_Flow_V2 (0.60)` + `Motion_Repair_V2 (0.55)` + `CROWN_V2_r64 (0.35)` | **#1 Overall 1v1 hero quality** — sharpest silhouettes, locked hood/arena, crisp sparks |
| `m1_noturbo_combat_flow` | **Combat + Flow (M1)** | `Singularity v1.3` | 20 (No-Turbo) | `res_multistep / beta` | `H3_Combat_V2 (0.60)` + `H3_Fight_Flow_V2 (0.60)` + `Motion_Repair_V2 (0.55)` | Cleanest judo throws & maximum wardrobe/arena stability |
| `m2_denomix_8step_wushu` | **Fast Wushu 8-Step (M2)** | `DenoMix v3` | 8 (`Acc-8Step`) | `er_sde / beta` | `Acc-8Step (1.0)` + `wushu_h3_r2v_v7 (0.65)` + `H3_Combat_V2 (0.50)` + `Motion_Repair_V2 (0.50)` + `wushu_spatial_physics (0.35)` | **2× faster (`~15 min/15s`)** for rapid move & angle blocking |
| `m3_noturbo_crown_sakuga` | **CROWN Sakuga (M3)** | `Singularity v1.3` | 20 (No-Turbo) | `res_multistep / beta57` | `CROWN_V2_r64 (0.75)` + `H3_Fight_Flow_V2 (0.55)` + `Motion_Repair_V2 (0.55)` | Sharpest 90° overhead angles & aerial flying kicks |
| `f2_boss_wolf_640p` | **Boss Fight 640p** | `Singularity v1.3` | 20 (No-Turbo) | `res_multistep / beta57` | `H3_Combat_V2 (0.55)` + `H3_Fight_Flow_V2 (0.55)` + `Motion_Repair_V2 (0.55)` | Giant creature boss battles & held greatsword/weapon scale lock |

## 2. Three Compounding Memory Loops
1. **Post-Generation Auto-Audit:** After any AI shot finishes rendering, Zaude extracts a contact sheet and runs an available local CLI agent (Codex / Claude / Antigravity / OpenCode) in the background to check move execution, physical hit-feedback, and angle accuracy — updating `memory/combat-memory.json` and `memory/rules.json`.
2. **Export-Triggered Positive Feedback:** Whenever you export a video (`render:start`), Zaude detects which AI-generated shots made it into the exported timeline, saves their metadata in `memory/exported-wins/`, and runs a background agent to analyze *why* they worked and promote them in Combat Memory.
3. **30-Second Reference Video → Move Discovery Lab:** Drop any ~30s reference clip in the **🥊 Combat & Memory** tab → an agent extracts a 12-frame strip, names the core atomic move, abstracts its entry/exit state + physical hit-feedback, generates 3 angle/direction-generalized prompt templates, and can auto-test them on the RTX 3090 before saving to memory.

## 3. Core Combat Prompting Rules
- **Physical Hit-Feedback Required:** Never rely on "video-game health-bar" tanking — always specify concrete physical recoil (head snap, torso buckle, stagger, paw/shoulder recoil, dust/sparks) on every strike.
- **Cross-Shot State Continuity:** Match `exitState` of Shot N to `entryState` of Shot N+1 (if a fighter ends on the ground, the next shot must start grounded or show them rising).
- **Pink-Elephant Rule:** Never mention fire, flames, smoke, or explosions in global headers or earlier shots where they should not appear.
