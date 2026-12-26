// ZIDF authoring help: concise canonical agent prompt + secondary technical references.
// Shown on the Help page's "ZIDF" tab.
// Full specification lives in docs/ZIDF_SPEC.md and docs/ZIDF_AUTHORING_REFERENCE.md.

export const ZIDF_AUTHORING_PROMPT = String.raw`You are a ZIDF episode authoring agent for Zaude (/home/laude/Projects/Zaude).

Your job is to turn the supplied story, character references, and ETA timing analysis into ONE valid, renderable .zidf (v1.2) file. Do not rewrite the story, invent filler, or manually fabricate model/node/builder hashes.

WORKFLOW
1. Read the supplied story, character references, and ETA timing report.
2. Break the story into scenes, narrative beats, and coherent video shots.
3. Align shot durations with the ETA timings (no filler beats, no dropped story points).
4. Preserve established characters, dialogue, emotional arc, locations, and visual continuity. Use mode "generate" for fresh shots or cuts, and mode "continue" (with chain_from pointing to an earlier shot handle on the same tier, plus a structural trim for replayed context frames) only for continuous movement.
5. Author each MiniMax H3 shot prompt using DENO-style structured sections. Include only sections relevant to the shot:
   - subject_definitions: Define only the characters present, using placeholders ({{char:slug}}, {{char:slug:first}}) and their reference role (<Subject N> / <Picture N> where supported). Never duplicate subject headers.
   - summary: One sentence stating what the shot depicts and accomplishes.
   - retention_analysis: Specific visual anchors that must stay consistent (outfit, lighting, location, props).
   - detailed_description: Chronological, observable actions, framing, movement, and camera behavior (avoid vague emotional labels or bloated negative prompts).
   - overall_soundscape: Spoken dialogue using <d>[Language] Exact line.</d>, plus ambience and sound effects (or state only ambient sound/SFX if silent).
   - non_diegetic_music: Music instruction or N/A.
6. Build the .zidf with Zaude's existing Python Document API (timing_engine.zidf), copying pinned HEADER.$GENERATOR, TABLES.TIER, TABLES.MODEL, and TABLES.NODEPACK from timing_engine/projects/ep01_640p_master/ep01.zidf. Leave TAKE null for unrendered shots.
7. Validate and dry-run compilation before finishing:
   - python3 -m timing_engine.zidf validate <output>.zidf
   - python3 -m timing_engine.zidf render <output>.zidf <tmp_out> --tier 480 --dry-run
   Fix every validation error and verify zero duplicate prompt headers.
8. Return the .zidf file path and a concise summary: shot count, total duration, ETA coverage, continuity chains, validation errors/warnings, and dry-run result.

TECHNICAL REFERENCES (consult as needed, do not copy into shot prompts):
- Format spec: docs/ZIDF_SPEC.md
- Pinned deps, edit ops & CLI: docs/ZIDF_AUTHORING_REFERENCE.md
- Optional DENO two-stage upscale profile: docs/DENO_TWO_STAGE.md
- Implementation: timing_engine/zidf/`;

export const ZIDF_STARTER_TEMPLATE = String.raw`import copy
import sys
from pathlib import Path

REPO = Path("/home/laude/Projects/Zaude")
sys.path.insert(0, str(REPO))
from timing_engine.zidf import Document, compile_shot, errors, plan  # noqa: E402

REF = REPO / "timing_engine/projects/ep01_640p_master/ep01.zidf"
ref = Document.load(REF)

# Copy pinned universal header & tables (TIER, MODEL, NODEPACK) from the reference file.
header = copy.deepcopy(ref.header)
header.update({"$ZIDFVER": "1.2", "$PROJECT": "my_episode", "$TITLE": "My Episode", "$EPISODE": "01",
               "$TIER": "480", "$CREATED": "2026-12-21T00:00:00+00:00", "$WRITER": "make_my_episode.py"})
header.pop("$SCRIPT", None)
header.pop("$MEDIAROOT", None)
tables = {name: [] for name in ("TIER", "MODEL", "NODEPACK", "REFMOD", "CHARACTER", "LOCATION", "SCENE")}
for name in ("TIER", "MODEL", "NODEPACK"):
    tables[name] = copy.deepcopy(ref.tables[name])
doc = Document(header=header, tables=tables, blocks={}, entities=[], objects={"NOTES": []}, assets={})

doc.add_table_record("CHARACTER", {"name": "alice", "display_name": "Alice", "first_name": "Alice",
                                   "last_name": "", "refmods": {}, "invariants": [], "costumes": {}})
doc.add_table_record("LOCATION", {"name": "classroom", "scene": "Scene_A", "lighting_state": "classroom_day"})

scene = doc.add_entity("SCENE", {"name": "Scene_A", "title": "Scene A - Morning", "order": 0})
s1 = doc.add_entity("SHOT", {
    "owner": scene["handle"], "key": "Scene_A/A01", "order": 0, "seconds": 4.0,
    "location": "classroom", "cast": ["alice"], "transition": "cut",
    "GEN": {
        "mode": "generate",
        "chain_from": None,
        "prompt": (
            "subject_definitions:\n"
            "<Subject 1> is {{char:alice}}, preserving her face, hair, and school uniform.\n\n"
            "summary:\n"
            "Establishing shot of {{char:alice:first}} pausing in the doorway of an empty sunlit classroom.\n\n"
            "retention_analysis:\n"
            "Morning window light from the left, rows of wooden desks, chalk dust in the air.\n\n"
            "detailed_description:\n"
            "Medium-wide eye-level static shot. {{char:alice:first}} opens the sliding door halfway, glances across the empty desks, and says softly: <d>[English] Guess I'm early.</d> She keeps one hand on the doorframe.\n\n"
            "overall_soundscape:\n"
            "Soft wooden door slide, clear spoken line, quiet morning hallway ambience.\n\n"
            "non_diegetic_music:\n"
            "N/A"
        ),
        "refmods": [],
        "seconds": 4.0,
        "steps": 6,
        "seed": None,
        "save_latent": True,
    },
    "TAKE": None, "EDIT": [], "QA": {"class": None, "status": "not_generated", "categories": []}})
s2 = doc.add_entity("SHOT", {
    "owner": scene["handle"], "key": "Scene_A/A02", "order": 1, "seconds": 3.0,
    "location": "classroom", "cast": ["alice"], "transition": "continuous",
    "GEN": {
        "mode": "continue",
        "chain_from": s1["handle"],
        "prompt": (
            "subject_definitions:\n"
            "<Subject 1> is {{char:alice}}, identical appearance and uniform from the previous shot.\n\n"
            "summary:\n"
            "{{char:alice:first}} steps into the sunlit classroom and looks toward the window.\n\n"
            "detailed_description:\n"
            "Smooth slight push-in. She releases the door, takes two quiet steps inside, and turns her gaze toward the bright windows.\n\n"
            "overall_soundscape:\n"
            "Only ambient sound and footsteps on wooden floor.\n\n"
            "non_diegetic_music:\n"
            "N/A"
        ),
        "refmods": [],
        "seconds": 3.0,
        "steps": 7,
        "seed": 1002,
        "context_length": 22,
        "continuity_mode": "native_guide",
    },
    "TAKE": None,
    "EDIT": [{"op": "trim", "in": 22, "out": None, "scope": "structural", "state": "approved"}],
    "QA": {"class": None, "status": "not_generated", "categories": []}})

issues = doc.validate()
for issue in issues:
    print(issue)
errs = errors(issues)
assert not errs, errs[0]
for job in plan(doc, "480"):
    compile_shot(doc, job["handle"], "480")
out = Path("my_episode.zidf")
doc.save(out)
print("wrote", out, "with", len(doc.shots()), "shots")`;

export const ZIDF_DENO_PROMPT_EXAMPLE = String.raw`subject_definitions:
<Subject 1> is {{char:alice}}, preserving her identity, hair, and white blouse from <Picture 1>.

summary:
A close eye-level shot where {{char:alice:first}} reacts to seeing her video finished.

retention_analysis:
Keep the exact window daylight, bedroom background, warm complexion, and steady exposure from <Picture 1>.

detailed_description:
Stationary close-up at eye level with deep depth of field. She raises her eyebrows briefly, smiles, and says in a natural conversational voice: <d>[English] Wow, that was fast!</d> She finishes with a small pleased nod.

overall_soundscape:
Clear conversational speech and quiet bedroom ambience.

non_diegetic_music:
N/A`;

export const ZIDF_MINIMAL_SAMPLE = String.raw`{
  "ZIDF": "1.2",
  "HEADER": { "$ZIDFVER": "1.2", "$PROJECT": "demo", "$FPS": 24.0, "$TIER": "480", "$GENERATOR": { "backend": "comfyui", "builder_sha256": "<copied from ep01.zidf>" } },
  "TABLES": { "TIER": [], "MODEL": [], "NODEPACK": [], "REFMOD": [], "CHARACTER": [], "LOCATION": [], "SCENE": [] },
  "BLOCKS": {},
  "ENTITIES": [
    { "type": "SCENE", "handle": "1", "name": "Scene_A", "title": "Opening", "order": 0 },
    { "type": "SHOT", "handle": "2", "owner": "1", "key": "Scene_A/A01", "order": 0, "seconds": 4.0,
      "location": "room", "cast": [], "transition": "cut",
      "GEN": { "mode": "generate", "chain_from": null, "prompt": "subject_definitions: ... detailed_description: ...", "refmods": [], "seconds": 4.0, "steps": 6, "save_latent": true },
      "TAKE": null, "EDIT": [], "QA": { "class": null, "status": "not_generated", "categories": [] } }
  ],
  "OBJECTS": { "NOTES": [] },
  "ASSETS": {}
}`;

export const ZIDF_BACKEND_PROFILES = [
  {
    id: 'refmod_graph',
    label: 'One-Stage RefMod (Default)',
    module: 'timing_engine/zidf/builders/refmod_graph.py',
    notes: 'Ep29 single-stage generation & latent continuation. Preserves exact builder_sha256 and skips adding a duplicate header when prompts start with subject_definitions:.',
  },
  {
    id: 'deno-two-stage',
    label: 'DENO Two-Stage Upscale (v1.0)',
    module: 'timing_engine/zidf/builders/deno_two_stage.py',
    notes: 'Generates low-res Stage 1 once, saves AV latent, then runs Stage-2 latent upscale (1.2x-2.0x) + 2-step refine preserving original audio. See docs/DENO_TWO_STAGE.md.',
  },
];

export const ZIDF_HELP_TAB = { id: 'zidf', label: '📦 ZIDF' };
export const ZIDF_PROMPT_META = {
  chars: ZIDF_AUTHORING_PROMPT.length,
  lines: ZIDF_AUTHORING_PROMPT.split('\n').length,
  words: ZIDF_AUTHORING_PROMPT.trim().split(/\s+/).length,
};
