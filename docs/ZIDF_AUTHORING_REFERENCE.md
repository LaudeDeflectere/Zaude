# ZIDF Authoring Reference (Technical Appendix)

This document holds the detailed technical reference moved out of the short **ZIDF Authoring Prompt** on Zaude's Help page. The authoritative format specification remains [`docs/ZIDF_SPEC.md`](ZIDF_SPEC.md).

## Pinned Dependencies (from `timing_engine/projects/ep01_640p_master/ep01.zidf`)

Copy `HEADER.$GENERATOR`, `TABLES.TIER`, `TABLES.MODEL`, and `TABLES.NODEPACK` directly from `timing_engine/projects/ep01_640p_master/ep01.zidf` via the Python Document API instead of hardcoding hashes by hand:

- `$GENERATOR.builder_sha256`: `3d9175e52628bfdd54d201e98179a912e003493d05790d2632cf58cd4b0a99e0`
- Standard tiers: `320` (576×320, steps 4), `360` (640×352), `416` (736×416), `480` (864×480), `540` (960×544), `640` (1152×640), `720` (1280×720).
- Required `MODEL` roles: `unet`, `clip`, `video_vae`, `audio_vae`, `lora`. Identity is `sha256`, never filename.
- Required `NODEPACK` entries: `ComfyUI` (builtin), `ComfyUI-MiniMaxH3Mod`, `Minimax-H3-Latent-Continuation`, `minimax-h3-audio-t8`. Add `LoadImage` / `LoadAudio` to builtin `provides` when using `GEN.conditioning`.

## Generation Backend Profiles

| Profile | Builder Module | Purpose |
|---|---|---|
| One-stage RefMod (default) | `timing_engine/zidf/builders/refmod_graph.py` | Existing Ep29 generation & latent continuation workflow. Pinned by `$GENERATOR.builder_sha256`. |
| `deno-two-stage` v1.0 (optional) | `timing_engine/zidf/builders/deno_two_stage.py` | Low-res Stage 1 + saved AV latent + `MinimaxH3LatentUpscaler3D` + short Stage-2 refine preserving audio. See [`docs/DENO_TWO_STAGE.md`](DENO_TWO_STAGE.md). |

## DENO-Style Prompt Compatibility

`refmod_graph.compose_prompt()` checks whether a prompt already starts with `subject_definitions:`. When it does, the prompt is preserved **verbatim** with no duplicate header. Placeholders (`{{char:<name>}}`, `{{char:<name>:first}}`, `{{char:<name>:last}}`) are expanded before `compose_prompt()` runs.

Recommended six sections (include only relevant sections):
1. `subject_definitions:` — character identity and `<Picture N>` / `<Subject N>` roles
2. `summary:` — concise statement of what the shot depicts and accomplishes
3. `retention_analysis:` — visual elements that must remain consistent
4. `detailed_description:` — chronological observable actions, framing, movement, camera behavior
5. `overall_soundscape:` — dialogue (`<d>[Language] ...</d>`), ambience, SFX
6. `non_diegetic_music:` — music cue or `N/A`

## Edit Operations

Each op requires `op`, `scope` (`"structural"` or `"take"`), and `state` (`"approved"` or `"candidate"`). Take-scoped ops require `bound_sha256`.

- `trim`: `in`, `out` (exclusive frame or `null`)
- `exposure_lock`: `target_luma`
- `color_match`: `ref_shot`, `ref_frame`, optional `ref_stage`
- `fade_out`: `frames`
- `black`, `mute`, `mirror`
- `retime`: `frames` (list of source indices)
- `reframe`: `keyframes` (`[frame, zoom, pivot_x, pivot_y]`)
- `overlay`: `block`, `quad` (4 normalized points), `start`, optional `ramp`, `window`, `matte`, `light_match`, `glow_strength`
- `mix`: `tracks` (`[{asset, start?, offset?, frames?, gain_db?, role?, speaker?}]`), optional `keep_original`

## CLI Commands

```bash
python3 -m timing_engine.zidf validate FILE.zidf
python3 -m timing_engine.zidf info FILE.zidf
python3 -m timing_engine.zidf plan FILE.zidf --tier 480
python3 -m timing_engine.zidf render FILE.zidf OUT_DIR --tier 480 --dry-run
python3 -m timing_engine.zidf check FILE.zidf --url http://127.0.0.1:8189
python3 -m timing_engine.zidf render FILE.zidf OUT_DIR --tier 480 --url http://127.0.0.1:8189
python3 -m timing_engine.zidf assemble FILE.zidf OUT_DIR --tier 480
```
