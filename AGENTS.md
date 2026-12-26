# Zaude shot generation

Before using Zaude tools, read Help & Tips -> Agent Start Here (`src/agent-guide.json`). MCP agents must call `zaude_read_agent_guide` then `zaude_acknowledge_agent_guide` with the checkpoint answer; HTTP bridge agents must use `/api/agent/guide` and `/api/agent/acknowledge` and send `X-Zaude-Agent-Session`. AI Chat fenced calls require a `Zaude-Guide-Answer:` line. The guide contains the optimized workflow for a consistent anime series.

For shot planning, rendering and review, read memory/preferred-style/README.md and inspect the two reference clips there. Follow current user directions first, then the saved shot preference over conflicting generic presets. Keep experimental motion guidance optional.

For framing, lens, depth layers, blocking, lead room and cohesive multi-shot composition, use the Shot Composer (`electron/shot-composer.cjs`, MCP `zaude_compose_shot` / `zaude_plan_shot_sequence`) and read docs/SHOT_COMPOSER.md before writing free-form shot prompts.

## Sakuga action, 12 Principles & Anime OP generation

For high-action anime fights, heroic walks, 12 Principles of Animation, and beat-synced 90s Anime Openings, follow `docs/SAKUGA_AND_ANIME_OP_PLAYBOOK.md` and the `timing_engine/action_lock/` toolchain (`compiler.py`, `sakuga_techniques.py`, `animation_principles.py`, `run_jobunda_op_640p.py`). Use 14-step `res_multistep / beta57` (no Turbo LoRA) for organic motion blur, 18–20 steps for high-action native `640P` (`1152x640`) takes, zero-text cropped reference plates, explicit Left-vs-Right interaction blocking, 6-frame filmstrip audits before final 640p renders, and exact contact-frame post-FX.

## Fight scenes: user-approved method

Before making any fight, read `memory/fight-wins/README.md`: build the scene in 3D with plain blocks first, make the prompt from the same plan, then render. It holds the approved clips, exact settings and all rules. Where it differs from the playbook above, it wins, because it is newer and approved by the user.

## ZIDF shot handoff

For reusable shots follow docs/ZIDF_SPEC.md (1.2 workflow guide). Capture each H3 receipt with timing_engine.zidf.capture_shot or the capture CLI. Include the approved face or scene image, the voice recording, any driving WAV, the actual seed, tier, steps, timing, parent, trims, and final mix. Record reviewed continuity decisions honestly. Never invent confidence scores. Validate and dry-run the project before handing it off. Preserve existing project files and save revisions separately.
