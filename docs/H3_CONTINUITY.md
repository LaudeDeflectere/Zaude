# Planning continuous dialogue in Zaude

Use the read-only MCP tool `zaude_plan_continuity` to translate a timed English script into ordered H3 prompts. It returns plans only. It submits no jobs and cannot certify a generated clip. The existing strict dialogue renderer has separate restrictions on continuation shots. Use the research chain to reproduce these tests.

## Minimal input

```json
{
  "movement": "forest",
  "scene": "Morning light on a pine trail. Hand-drawn 2D anime.",
  "characters": [
    {"id":"Mira","appearance":"woman with a short black bob and a red hiking jacket"},
    {"id":"Jon","appearance":"blond man in a blue hiking jacket"}
  ],
  "script": "[5s] Mira: Can you hear that? It sounds like the river.\n[5s] Jon: I hear it too. We must be getting close."
}
```

List characters in initial screen order. Use the same ID exactly on every line. The tool accepts 2–8 adults and up to 120 turns, each 1–5 integer seconds. Use one speaker per turn. Warnings identify crowded dialogue and untested conditions. Split long lines at natural pauses. Keep reactions within the available time. The tested framing is waist-up and cannot establish ground contact.

## Scripted movement

For precise cues use a `turns` array instead of a script string. Each object has speaker, text, seconds and an optional event. For example, this pair keeps the light in the next shot and changes the order through an ordinary crossing.

```json
[
  {"speaker":"Mira","text":"I can light the way.","seconds":4,
   "event":{"actor":"Mira","kind":"power","description":"summons a small blue flame above her palm","after":"holds the blue flame above her palm"}},
  {"speaker":"Jon","text":"I'll take the other side.","seconds":5,
   "event":{"actor":"Jon","kind":"cross","description":"steps behind Mira and passes her on the left","toSlot":1}}
]
```

Only `cross` and `teleport` change the planned order. Use a one-based destination. A power or gesture preserves the slots. An empty `after` clears the actor’s stored state. Other people’s state persists. Review free-text descriptions for contradictions. The planner records intent, and a model can still deviate. After any change, inspect the last frame and do not propagate a failed state. Use `walk`, `run`, `sit` or `stand` for alternative blocking. These modes and superpowers need their own render validation.

## Rendering and acceptance

1. Keep the model, camera direction, cast identifiers, lighting and clothing stable. Use one initial generation, then the previous shot’s saved latent and five context frames. Render each turn in order. Never infer the next state from the prompt alone.
2. Measure native lengths. At 576 × 320, 24 fps and four steps, the tested five-second jobs each returned 124 frames. Here the first four leading frames were silent enough to remove. Later turns lost five context frames and held their last frame one extra tick. Each turn delivered 120 frames. Recheck speech onset before trimming different footage.
3. Check identity and relative order at all joins. Track faces against initial landmarks, also track clothing, and inspect any weak matches. Measure scene motion independently of screen position. A moving background alone does not demonstrate a correct gait.
4. Compare the transcript with the requested words. Check active mouths separately for the intended speaker and all listeners. Review actual voice timbre, foot contact and phoneme synchronization before promoting a take.
5. On a failure, keep the last verified latent, rerun only the affected turn first, then rebuild dependent shots. Do not mix the original suffix with a changed latent unless its join is verified.

Research data lives under `H3_Research/results/p06_*`. The measured checks apply to these characters and shot layouts only. For new blocking, recalibrate the eye patches and coat masks. See `H3_Research/reports/P06_forest.md`.
