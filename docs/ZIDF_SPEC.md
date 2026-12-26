# ZIDF — Zaude Interchange Definition Format, version 1.2

ZIDF is to Zaude what DXF is to DWG. A `.zd` file is the binary project bundle: timeline plus embedded media (`electron/zd-format.cjs`). A `.zidf` file is the **text definition** from which an episode can be rebuilt: every shot, how it was generated, which take was chosen, and every edit applied afterwards. It contains no rendered video. Given the `.zidf`, the model files it names and a ComfyUI server, the episode can be rendered again at the same tier, at a higher tier on better hardware, or with a different cast.

**Portability rule (1.1).** Everything *universal* is **linked**, everything *project-specific* is **embedded**:

| Linked (receiver downloads; pinned by sha256) | Embedded (travels inside the file) |
|---|---|
| model weights: `TABLES.MODEL` (sha256, size, folder, upstream name, download URL at a fixed revision, license) | RefMod identity packs (`ASSETS`, pure safetensors, sha256-checked) |
| ComfyUI core and node packs: `TABLES.NODEPACK` (repo, commit, version, `tree_sha256` of the code) | the script (`ASSETS`, kind `script`) |
| the graph builder (vendored in Zaude, pinned by `$GENERATOR.builder_sha256`) | characters, locations, scenes, prompts, seeds, edits, overlay blocks, QA, rules |

Code is never embedded: only data. The receiver's workflow:

```bash
python3 -m timing_engine.zidf deps    ep01.zidf                    # what to download, with URLs and hashes
python3 -m timing_engine.zidf install ep01.zidf /path/to/ComfyUI   # write the embedded RefMods
python3 -m timing_engine.zidf check   ep01.zidf --comfy-root /path/to/ComfyUI --verify-hashes
python3 -m timing_engine.zidf render  ep01.zidf out/ --tier 720 --url http://127.0.0.1:8188
python3 -m timing_engine.zidf recast  ep01.zidf kenji_sato -o mine.zidf --full "Taro Yamada" --first Taro --last Yamada --refmod taro.safetensors
```

Reference implementation: `timing_engine/zidf/` (Python). CLI: `python3 -m timing_engine.zidf --help`.

## 1.2 workflow guide

A shot has two clocks. `GEN.seconds` requests the raw H3 duration including context and handles. `SHOT.seconds` describes the intended delivery duration. EDIT actually applies the cuts. All offsets are integer frames at `$FPS`. Store media through `Document.add_asset`, including final voice recordings. Keep project files private when they contain voice recordings.

### Input media and dialogue

Merge these fields into GEN for an audio-driven close-up.

```json
{
  "mode": "generate", "tier": "480", "steps": 4,
  "input_mode": "digital_human",
  "conditioning": [
    {"type":"image", "asset":"face", "role":"identity_style"},
    {"type":"audio", "asset":"padded_line", "role":"performance"}
  ]
}
```

The list order determines H3 media slots. The type selects LoadImage or LoadAudio. The role describes intent for human readers and agents. Only the prompt and connected inputs steer the model. Optional image strength is 0–5. Use `resolution_label: "custom"` to reproduce explicit custom canvases. Use `input_mode: "reference"` for image-only shots, including a dynamic scene anchor. For inner monologue keep lips closed in the prompt, omit driving audio and place the approved voice in EDIT. For digital_human include exactly one driving recording and at least one image. The delivery mix can differ from the driving WAV.

Raw inputs are embedded, verified and uploaded once per distinct digest on a render cache miss. The renderer uses the name returned by ComfyUI. The compile command produces a graph with content-addressed filenames and performs no upload. Include LoadImage and LoadAudio under the builtin node pack when used. Optional voice metadata on audio assets can retain character, model, mode, seed, instructions, original text and processing history. Use the actual WAV for replay. Recasting a table entry alone does not rewrite recorded audio, literal prompts or face images.

### Continuity, tiers and cache

Set `GEN.tier` on each shot as needed. A CLI tier override applies to the whole selection. Without it, the default tier provides the output directory and final canvas. A latent chain must stay at one tier. Save the parent's latent and supply its handle in `GEN.chain_from`. Set `context_length` to the actual context used. Add an explicit structural trim for replayed guide frames, once only. No fresh media is attached to a continuation.

Optional `GEN.continuity` records a reviewed decision, for example `{"confidence":0.76,"threshold":0.7,"action":"continue"}`. The Python helper `continuity_decision(confidence=...,cut=...)` recommends continue at or above threshold, reset below it at a cut, and reframe below it during continuous movement. Supply a closer prompt for reframe. Record a deliberate exception with `override_reason`. This is a decision based on a supplied assessment. It does not measure identity from pixels.

Render resume compares the graph fingerprint, model and node records, media digests, parent generation ID and local take hash. A changed parent invalidates its dependent jobs on the next render. Fresh shots break the chain. Run render again after changes before assembling, including any affected descendants. Legacy logs without fingerprints are regenerated. Saved latent filenames describe server state. On a new machine start with a clean output directory to rebuild the chain.

### Sound and editorial replay

```json
[
  {"op":"trim","in":0,"out":120,"scope":"structural","state":"approved"},
  {"op":"mix","tracks":[{"asset":"voice_a","role":"inner_monologue","speaker":"kenji_sato","start":0,"offset":0,"frames":120,"gain_db":0}],"scope":"structural","state":"approved"}
]
```

Mix replaces generated audio by default. Set `keep_original` to true to retain it. Start is the destination frame, offset is the source frame, frames limits the source length. Multiple tracks add without normalization. Audio is padded or trimmed to picture at 48 kHz. A full scene master can be reused with different offsets. Store SRT files as data assets. Mute creates a silent track. Mirror flips horizontally. Reframe interpolates `keyframes` of [frame, zoom, normalized pivot x, normalized pivot y]. Retime takes an explicit zero-based source frame index for every output frame and silences the old performance. Follow retime with mix. Use take scope for changes bound to a specific performance.

### Capture and verification

```bash
python -m timing_engine.zidf capture base.zidf receipt.json Scene_A/A01 --input face.png=/path/to/face.png --take take.mp4 -o episode.zidf
python -m timing_engine.zidf validate episode.zidf
python -m timing_engine.zidf render episode.zidf out --dry-run
```

Start from a document with the correct tiers and model and builder pins. Supply a receipt with a graph and any latent, media, prompt_id and elapsed_sec fields. Map each loader filename explicitly with repeated --input arguments. Use --parent Scene_A/A01 for the next shot. Capture checks graph equivalence before adding the shot and refuses unsupported differences. Add EDIT and review data with the Document API. The embedded recordings are authoritative. Reproducing a render requires the linked models and compatible server. Exported MP4 encoders and regenerated pixels may differ.

## 1. Encoding

- UTF-8 JSON, one object, file extension `.zidf`.
- Top-level keys in this order: `ZIDF`, `HEADER`, `TABLES`, `BLOCKS`, `ENTITIES`, `OBJECTS`, `ASSETS`. Readers must reject a file whose `ZIDF` major version they do not know.
- Header variables start with `$`, as in DXF.
- Every entity and table record carries a **handle**: an upper-case hex string, unique in the file. References between records use handles (`owner`, `chain_from`, `ref_shot`) or table names, never positions.
- Times are in **frames** at `$FPS`. Image positions are **normalized** (0–1 of width and height), so edits stay valid at any resolution. Store them at full float precision: rounding moves an overlay by a fraction of a pixel and breaks byte-exact replay.
- Unknown keys must be preserved by readers and writers; that is how files written by newer tools survive older ones.

## 2. HEADER

| Variable | Type | Meaning |
|---|---|---|
| `$ZIDFVER` | str | format version, `"1.2"` (1.0 and 1.1 still load) |
| `$PROJECT` / `$TITLE` / `$EPISODE` | str | identity |
| `$FPS` | number | frame rate of all frame counts |
| `$ASPECT` | str | canvas aspect, e.g. `"16:9"` |
| `$TIER` | str | default render tier, a key of `TABLES.TIER` |
| `$GENERATOR` | obj | backend, ComfyUI version, and `builder_sha256`: the sha256 of the graph builder's code. The compiler refuses a builder with a different hash. Optional `builder_path`/`graph_builder_module` select an external builder; default is the copy vendored in `timing_engine/zidf/builders/` |
| `$SEEDPOLICY` | str | how a shot without a recorded seed gets one; `"sha256"` = first 4 bytes of sha256(`$PROJECT/shot key`) |
| `$SCRIPT` | obj | `asset` id and sha256 of the embedded script the shots come from |
| `$MEDIAROOT` | str | where recorded takes lived when the file was written (a hint, not required) |
| `$HANDSEED` | str | next free handle |
| `$CREATED` / `$WRITER` | str | provenance |

## 3. TABLES (definitions)

| Table | Record fields | Meaning |
|---|---|---|
| `TIER` | `name, width, height, resolution_label, steps` | render resolutions. `steps` is null for production tiers and set (e.g. 4) for diagnostic tiers. |
| `MODEL` | `name, role, folder, file, canonical, aliases, sha256, size, license, sources[{url, repo, revision, sha256, checked}], note` | one record per role: unet / clip / video_vae / audio_vae / lora (all required). `file` is the loader name the graphs were made with; `canonical` is the upstream file name. **Identity is the sha256**, never the name: the checker accepts the file under `file`, `canonical` or any alias, and the compiler then uses the name the server actually has. A source whose sha256 differs from the record is an error. |
| `NODEPACK` | `name, builtin, dir, repo, version, commit, tree_sha256, provides[], note` | the code that defines every node class the graphs use. `tree_sha256` = sha256 of sorted `relpath<TAB>sha256(file)` lines over all `*.py` (excluding `__pycache__`, `.git`), joined by `\n` with a trailing `\n`. |
| `REFMOD` | `name, display_name, file, sha256, size, asset, status, notes, description` | identity packs, embedded in `ASSETS`. `status` is `ok`, `suspect` or `defective`; the validator warns when a shot uses a non-`ok` pack. |
| `CHARACTER` | `name, display_name, first_name, last_name, refmods, invariants, costumes` | the people of the story. `refmods` maps look (`japan`, `eldoria`, `default`) → REFMOD name; it may be empty for characters generated from the prompt alone. Changing one record recasts every shot. |
| `LOCATION` | `name, scene, lighting_state` | location groups (the chaining unit) |
| `SCENE` | `name, title, order` | scene list |

## 4. BLOCKS (deterministic assets)

Named, generator-independent assets that edits composite onto shots: contracts, clocks, phone screens, signs. A block has `type` (`contract`, `clock`, `phone`), `spec` (the full parameters understood by `timing_engine/core/overlays.py`) and `fingerprint` (sha256 prefix of the canonical spec). The validator checks the fingerprint, so an asset cannot drift silently between shots.

## 5. ENTITIES

### SCENE
`{type:"SCENE", handle, name}`.

### SHOT
```
{ type: "SHOT", handle, owner: <SCENE handle>, key: "Scene_D/D07", order, seconds,
  location: <LOCATION name>, cast: [<CHARACTER name>...], transition: "cut"|"continuous"|"unknown",
  GEN:  { mode: "generate"|"continue", chain_from: <SHOT handle>|null,
          prompt: <scene prose>, prompt_raw: <exact text>|absent,
          refmods: [{character, look, strength, copies} | {refmod, name, strength, copies}], steps, seed,
          context_length, continuity_mode, params: {<builder overrides>} },
  TAKE: { attempt, tier, sha256, path, gpu_sec, chain_source_attempt } | null,
  EDIT: [ <op>... ],
  EDIT_ALT: [[ <op>... ], ...]   (optional: alternative edit pipelines, not in the timeline)
  QA:   { class, status, categories: [...] } }
```

- `GEN` is everything the graph builder needs. `prompt` is the prose body; the builder adds the `subject_definitions` header from `refmods`. `prompt_raw`, when present, is sent as is (after placeholder substitution).
- **Cast by reference.** A refmod entry `{character, look}` resolves through `TABLES.CHARACTER` to a pack and a display name. Names in prompts are placeholders: `{{char:kenji_sato}}` (display name), `{{char:kenji_sato:first}}`, `{{char:kenji_sato:last}}`. The validator rejects unknown characters, looks and placeholders. A direct `{refmod, name}` entry is still allowed.
- `chain_from` names the shot whose saved latent seeds a continuation. The renderer passes the latent of the take it just rendered for that shot. A chain must be rendered at one tier, because latents do not cross resolutions.
- `TAKE` records the chosen render (hash of the clip). It is what makes edits verifiable.
- `QA` mirrors the audit's verdict so tools can filter (e.g. "re-render everything that is not P3").

### EDIT operations
Applied in order to the take. Each op has `op`, `scope` and `state`:
- `scope`: `structural` means the op stays valid for any new take of the shot (e.g. dropping the context-replay frames of a chained cut, or scripted black). `take` means the op was tuned to the recorded take (`bound_sha256`); after a re-render it is skipped and reported for review.
- `state`: `approved` (in the timeline) or `candidate` (built, not yet accepted).

| op | params |
|---|---|
| `trim` | `in`, `out` (frames, out exclusive or null), audio micro-fade 0.04 s |
| `exposure_lock` | `target_luma` (0–255 mean Rec.709 luma), highlight knee 230/0.4 |
| `color_match` | `ref_shot` (handle), `ref_frame`, `ref_stage` (`edited`/`take`): YCbCr mean/std transfer |
| `fade_out` | `frames` |
| `black` | — (picture to black, audio kept) |
| `overlay` | `block`, `quad` (4 normalized points), `start`, `ramp`, `window` (`top`), `matte` (normalized polygon), `light_match`, `glow_strength` |

## 6. OBJECTS

Non-graphical data: `RULES` (generation rules with evidence status `hypothesis`/`supported`/`verified`/`refuted`, from the failure knowledge base), `AUDIT` (source audit version and counts), `NOTES`, `RECAST` (history of recasts: character, before, after, time).

## 6a. ASSETS (embedded project files)

`ASSETS` maps an id to `{kind, filename, media_type, sha256, size, data}` where `data` is base64. `kind` is `refmod`, `script`, `image`, `audio` or `data`. Readers verify sha256 and size on every read. A `refmod` asset must parse as a pure safetensors file (8-byte header length, JSON header, tensor bytes only), so no pickled code can ride along.

## 6b. Checking a machine

`check` reports per model `ok` / `present_unverified` / `missing` / `size_mismatch` / `hash_mismatch`, per node class `ok` / `missing` / `code_differs`, and per RefMod `ok` / `missing` / `hash_mismatch`.
- Locally (`--comfy-root`), files are found on disk; with `--verify-hashes` every model is hashed (cached by path, size, inode and nanosecond timestamps).
- Against a running server (`--url`), ComfyUI only reports file names, so a model counts as verified only if its sha256 is in a trusted list measured on that server (`--trusted-hashes`).
- `render` runs the check first and refuses to start if anything is missing (`--skip-check` to override).

## 7. Guarantees and limits

- **Graph-exact.** Compiling a SHOT at its recorded tier reproduces the generating ComfyUI graph. Only the output file names differ, and the reference implementation tests this against every delivered Ep01 clip.
- **Not pixel-exact.** The same graph on the same server usually gives the same video, but GPU kernels are not guaranteed to be bit-deterministic. A different tier is a **new take** of the same shot (new noise shape), not an upscale. That is why `TAKE` and `scope` exist.
- Universal dependencies are linked by hash (`TABLES.MODEL`, `TABLES.NODEPACK`, `$GENERATOR.builder_sha256`), the way DXF names fonts and xrefs; project data is embedded (§6a).
- **Same models, same graph.** Identical hashes for models, node code and builder plus an identical file give an identical graph. Pixel identity additionally needs the same GPU class and driver; it was shown on one machine (two runs byte-identical), not across machines.

## 8. Reference file: Ep01

`timing_engine/projects/ep01_640p_master/ep01.zidf` (≈6.7 MB, of which ≈6.3 MB is the embedded RefMods and script) is written by `export_zidf.py` and contains:
- 274 shots: 161 with a recorded take, 113 planned but not yet generated.
- 54 chained shots and 28 edit ops, plus 1 alternative pipeline (B07_s2 colour match).
- The contract block and the knowledge-base rules R01–R08.
- 5 models and 4 node packs, hashed on the reference machine (tranklena); the model hashes match the HuggingFace sources.
- 7 embedded RefMod packs and the Ep01 script; 10 characters (6 with packs, 4 prompt-only); 0 literal character names left in prompts.

Known caveats of the reference machine, recorded in the file:
- The clip loader name `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` is a symlink to the **NVFP4-AWQ** encoder. The MODEL record pins the file actually used (sha256 35a88d51…) and points at the upstream nvfp4_awq download, not at the upstream int8_convrot file, which is a different model.
- The Latent-Continuation node pack has 6 locally modified files, so a clean checkout of its commit will not match `tree_sha256` and `check` reports `code_differs`.

Verification:
- All 161 recorded takes compile to their production graph with **no** `graph_patch`, through the character/placeholder abstraction and the vendored builder.
- Replaying the EDIT lists reproduces the audit's candidate files byte for byte (trim, exposure lock, fade, black, overlay checked).
- `timing_engine/tests/test_zidf.py` covers the format, the compiler, edits, the renderer and the Ep01 integration.

```bash
python3 -m timing_engine.zidf info     timing_engine/projects/ep01_640p_master/ep01.zidf
python3 -m timing_engine.zidf plan     timing_engine/projects/ep01_640p_master/ep01.zidf --tier 720 --delivered
python3 -m timing_engine.zidf render   timing_engine/projects/ep01_640p_master/ep01.zidf out/ --tier 320 --class P0 --dry-run
```
