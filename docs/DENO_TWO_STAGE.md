# DENO Two-Stage MiniMax H3 Upscaling in Zaude

Profile: **`deno-two-stage` v1.0**  
Reference workflow: `Ep49 Deno_MiniMax_H3_R2V_Turbo_8plus2.json`

## Overview

Zaude now supports DENO's two-stage latent upscaling and short refinement pass as an **optional** mode alongside the existing one-stage MiniMax H3 RefMod pipeline.

- Existing generation defaults, checkpoints, and `timing_engine/zidf/builders/refmod_graph.py` (`builder_sha256`) are **preserved unchanged**.
- When a compatible MiniMax take has a saved first-stage AV latent (`.h3latent.safetensors` referenced in its sidecar `.json`), you can upscale and refine it repeatedly at **`1.2×`, `1.4×`, `1.6×`, `1.8×`, or `2.0×`** **without re-running the first-stage sampler**.
- Exported MP4 files **without** a saved latent sidecar are never treated as reusable latents; use **Fast 2× Upscale (SPAN/RealESRGAN)** or **RefMod Face-Fix V2V** for plain MP4s.

## Stage-2 Pipeline

1. `MiniMaxH3EasyLoadLatent_SatoDive` loads the saved Stage-1 AV latent.
2. `LTXVSeparateAVLatent` separates video and audio latents.
3. `MinimaxH3LatentUpscaler3D` upscales **only** the video latent (32-pixel aligned, temporal chunking & force unload enabled for RTX 3090 24 GB safety).
4. `SolidMask(0.0)` + `SetLatentNoiseMask` locks the audio latent.
5. `LTXVConcatAVLatent` recombines upscaled video and preserved audio latents.
6. `BasicScheduler` + `SplitSigmas` + `SamplerCustomAdvanced` runs the short Stage-2 refinement pass (default: final **2** steps of an 8-step schedule).
7. `VRAM_Debug` clears cache before VAE decode.
8. `VAEDecode` decodes the refined video; `VAEDecodeAudio` decodes the preserved Stage-1 audio latent (when **Keep original audio** is enabled, default).
9. `CreateVideo` + `SaveVideo` exports a **new separate take** (`<name>_deno_<mult>x_<steps>s_<ts>.mp4`) with full provenance in its `.json` sidecar, leaving the original take untouched for comparison.

## Usage in Zaude

Right-click a video clip on the timeline and select **Upscale / Refine (DENO Latent)…**:

- **Upscale multiplier**: `1.2×`, `1.4×`, `1.6×`, `1.8×`, `2.0×`
- **Stage-2 refinement steps**: default `2`
- **Keep original audio**: enabled by default
- **Reuse saved first-stage latent**: enabled whenever the clip has a compatible `.h3latent.safetensors` sidecar
- Live preview displays estimated aligned output dimensions and estimated peak VRAM on an RTX 3090 (24 GB).

## ZIDF Integration

- Versioned adapter: `timing_engine/zidf/builders/deno_two_stage.py`
- Node runner & cache manager: `electron/deno-upscale.cjs`
- Stage-1 cache index: `<outDir>/deno-cache.json` (latent tensors stay in ComfyUI/renderer storage, never embedded inside `.zidf`).
- Cache keys hash only Stage-1 inputs/dependencies/model/seed/conditioning/latent hash — changing the upscale multiplier or Stage-2 refinement settings never invalidates the Stage-1 cache.

## Tranklena Compatibility Notes

Installed and used by default:
- `Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors`
- `minimax_h3_video_vae_int8_convrot.safetensors`, `minimax_h3_audio_vae_fp32.safetensors`
- `minimax_h3_latent_upscaler_3d_conv_v1_fp16.safetensors`
- `H3\Minimax-h3_Acc-8Step_lora_fp16.safetensors`
- Nodes: `LTXVSeparateAVLatent`, `LTXVConcatAVLatent`, `MinimaxH3LatentUpscaler3D`, `MiniMaxH3SigmaShift`, `ModelAttentionBackend`, `BlockSparseAttention`, `SplitSigmas`, `VRAM_Debug`, `SetLatentNoiseMask`, `SolidMask`

Reference DENO assets **not currently installed** (used automatically if added later; never downloaded automatically):
- `H3\MiniMax-H3_DenoMix_ref2va_pruned_int8_v3.safetensors`
- `minimax_h3_sol_vae_int8_convrot.safetensors`
- `minimax_h3_latent_upscaler_3d_bf16.safetensors`
- `H3\minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors`
- `H3\minimax_h3_open_regenerate_2k_refiner_rank_16_bf16.safetensors`
- Optional nodes: `MolmoH3EncoderLoader`, `DialsLoadDial`, `DialsApplyDial`
