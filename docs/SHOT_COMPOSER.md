# Zaude Shot Composer

Zaude's **Shot Composer** turns a plain action, cast, and scene into a cohesive, validated video
prompt. It locks the visual style, **one lens**, **one motivated camera move**, foreground /
midground / background depth, subject blocking, lead room, eyeline, lighting direction and negative
rules so shots in a sequence feel directed by one hand instead of drifting between generations.

## Composition library

`electron/shot-composer.cjs` ships 12 compositions spanning single, two-character, group and
environmental shots. Every composition maps to a Story Architect `framingId` and declares its
allowed subject count.

| Composition id | Best for | Lens | Cast |
|---|---|---|---|
| `foreground_frame_arch` | Waiting, arrivals, mystery, layered depth through a frame-within-a-frame | 50mm | 1–2 |
| `one_point_symmetry` | Corridors, arcades, processions, centered vanishing-point scale | 28mm | 1–3 |
| `overhead_geometric` | Crossings, patterns, action sweeps, graphic top-down staging | 35mm | 1–4 |
| `profile_lead_room` | Reaction close-ups with clean neg space and gaze lead room | 85mm | 1 |
| `low_angle_hero_silhouette` | Heroic or threatening low-angle arrivals against backlight | 24mm | 1–3 |
| `reflection_split_depth` | Wet puddles, neon reflections, rain-night atmosphere | 35mm | 1–2 |
| `over_shoulder_compressed` | Dialogue tension and confrontation with compressed perspective | 85mm | 2 |
| `diagonal_action_arc` | Tracking action, chases, fights, movement along a diagonal | 35mm | 1–3 |
| `negative_space_isolation` | Lonely scale, vast environments, small subject in negative space | 35mm | 1 |
| `group_power_triangle` | Crew briefings, family confrontations, 3+ character hierarchy | 50mm | 3–4 |
| `lateral_profile_tracking` | Walking/travelling profile with parallel horizontal motion | 50mm | 1–2 |
| `dutch_tension_close` | Fear, realization and threatening close-ups via controlled 11° tilt | 85mm | 1 |

Style anchors: `preferred_anime` (default Zaude anime look), `cinematic_live_action`, and
`ink_storybook`. Each anchor bundles a positive style lock, tags, and style-specific negative terms.

## Prompt structure

Generated prompts are ordered, line-delimited sections:

```
[STYLE LOCK] ...
[CAMERA] <framing>, <lens> lens, <height>, <angle>. Camera movement: <one move>.
[COMPOSITION] <intent>. Blocking: <midground>. Depth layers — foreground: ...; background: ...
[CAST] Subject: <cast>. <identity/wardrobe lock>. Eye-line ... never into the lens.
[ACTION] Action timing over <N>s: 0.0s–…s: …, …s–…s: …, …s–Ns: …
[ENVIRONMENT] <location; time; weather; props>. ...
[LIGHTING] <motivated key/rim>. Practical sources: ... Keep the palette cohesive: ... Exposure stays locked ...
[NEGATIVE] Avoid: ... camera stare.
```

`composeShot()` cleans and bounds optional inputs so normal long descriptions stay under the
renderer's 4000-character limit. `validateCompositionPrompt()` rejects invalid output before it
can reach a renderer: missing/duplicate sections, multiple or missing lenses, missing camera move,
missing depth layers or blocking, wrong cast count, missing timed beats, duration mismatch,
unlocked exposure, missing `camera stare`, conflicting style terms outside `[NEGATIVE]`, or >4000
characters. `composeShot()` returns `{ ok: false, error, validation }` when validation fails.

## Cohesive sequences

`planSequence({ style, subjects, scene, shots })` shares the style anchor, scene, cast and
duration across shots while choosing a different composition from the previous two for each
undirected shot. Keyword matching selects compositions suited to the action (symmetry/arcade,
overhead/intersection, profile/emotion, reflection/rain, etc.) and usage counts keep longer
sequences from cycling the same few framings. Explicit per-shot `compositionId` overrides are
respected.

## In Zaude

- **Prompt bar → 🎞️ Compose Shot** opens the inline Shot Composer panel. Auto composition or pick
  one, choose a style anchor and duration, describe the action and scene, then **Compose Prompt**,
  **Use This Prompt**, or **Use & Remember** (saves to Prompt DB + `memory/rules.json`).
- Switch the panel to **Sequence Planner** and enter one action per line to plan varied
  neighboring compositions using the currently selected RefMods as cast.
- Prompt DB examples saved from compositions are available to **Advance Prompt** through normal
  relevance ranking, and the matching `rule_composition_<id>` rule is injected into Zaude memory.

## MCP tools

- `zaude_list_compositions` — list compositions, limits, framings and style anchors.
- `zaude_compose_shot` — compose a validated prompt; pass `remember: true` after a tested render to
  save it into Prompt DB and `memory/rules.json`.
- `zaude_plan_shot_sequence` — plan varied compositions for a list of shots with shared anchors.

## Testing renders & remembering them

`scripts/test_compositions.cjs` renders a cohesive representative batch (6 compositions for the
current Mira rain-city setup) through the durable remote runner on Tranklena, copies clips into
`outputs/composition-lab/`, checks ffprobe metadata and full ffmpeg decode, writes a contact sheet
and `report.json`, then `--remember` records each tested prompt into the Prompt DB and Zaude memory
rules with the rendered clip's SHA-256.

```bash
node scripts/test_compositions.cjs            # render batch via Tranklena v2 runner
node scripts/test_compositions.cjs --remember # persist verified prompts after a clean run
```

A prompt is only marked as tested once its clip passes `ffprobe` and full decode and the actual
output is recorded. Never pre-fill memory with untested claims.

## Verified batch (2026-12-20, 320p draft)

Six representative compositions were rendered through the Tranklena v2 remote runner at 2s,
568×320, 24 fps, draft quality, 4 steps. Every clip returned 48 H.264 frames + AAC audio and passed
`ffprobe` plus a full `ffmpeg -f null` decode (`tests_ok: true`). Artifacts live in
`outputs/composition-lab/` (`report.json`, per-shot MP4s/strips and `contact_sheet.jpg`).

| Composition | Prompt chars | Output bytes | Clip SHA-256 (prefix) | Prompt DB id |
|---|---:|---:|---|---|
| `foreground_frame_arch` | 2655 | 326810 | `3debcb5c565b` | `ex-ce667aef` |
| `one_point_symmetry` | 2795 | 662082 | `016ee3f973be` | `ex-7270d4d2` |
| `profile_lead_room` | 2705 | 772625 | `eed0021b2619` | `ex-aa73253f` |
| `overhead_geometric` | 2791 | 306498 | `674558801ec8` | `ex-d001b0ac` |
| `dutch_tension_close` | 2722 | 259036 | `9cd19747690b` | `ex-f0615e52` |
| `lateral_profile_tracking` | 2908 | 335840 | `076512b1580b` | `ex-65bbc78c` |

The prompts are saved in `~/.config/Zaude/prompt-db.json` and as
`rule_composition_<id>` entries in `memory/rules.json` (verifiedCount 1, confidence 0.85, each
linked to its clip SHA-256 prefix). Contact-sheet visual review found clear composition reads and
stable identity/wardrobe with no visible corruption; noted quirks at 320p draft: arcade neon wall
colors pulse between warm red and cool blue during the 2s symmetric shot, and the profile close-up
crops the top of the hair slightly despite the headroom instruction. These are 320p draft previews
for prompt validation, not production-quality approval.
