# Choreo Edit

Menu → Audio & music → **💃 Choreo Edit**. Pick one song and some clips; Zaude cuts and
time-warps the clips the way a dancer hears the song. The result is ordinary timeline clips,
placed as one undo step. It replaces the current timeline and refuses to if any clip is locked.

## The idea

A song has one general direction, and its parts move around it:

| Part | In the 3D path | What the picture does |
| --- | --- | --- |
| Drums | straight line, bending x/y | Motion builds and builds, then stops on the hit. The cut comes 50 ms after it. |
| Hi-hats | small bends in x/y | Lighter. The cut is on the 3rd or 7th hi-hat of the bar. |
| Vocals | z, up and down | Drums are ignored. Cuts and motion follow the voice only. |
| Chords | – | No drums or voice: one change per bar, even motion. |
| Suspended chord | drifts off the line, then returns | No cut until it resolves. Motion drains away. |

One part leads at a time. Voice wins when somebody sings; otherwise drums and hi-hats take turns,
two bars each. Near silence, the picture stops too.

## Feeling comes first

The leading part only decides *where* a cut lands. *What* may be on screen, and for how long, comes
from the song's feeling:

- The song is divided into sections by its whole sound: loudness, brightness, bass and rhythm
  together. Busy drums in a quiet verse are still a quiet verse, so no fight scenes there.
- Three kinds of change are found: `section` (the intensity moves), `detour` (the chords leave the
  loop) and `melody` (a voice enters or the tune changes). A section change always gets a cut; the
  others usually do. That is also where the picture may move to another scene.
- The edit has one energy curve that climbs **or** comes down, never slow-fast-slow. The last bars
  before a change lead into it, because a dancer needs time to get up to speed. An edit of a minute
  or more may come down once at the end, when the song has an outro.
- When the song kicks in, the picture has to kick in with it: the shot on the change must open harder
  than the one before and start something new, not carry on a fight that is already running. At full power fights run faster than life (about 1.5x or more), strong drums
  give a short punch-in, and the drop itself gets one flash. These are ordinary dance effects on the
  clips, so they can be cleared.
- Shots last a little over a bar when calm and about two beats at full energy, changing gradually.
- With no start time given, Zaude tries the stretches of the song with the clearest climb and keeps
  the one these clips tell best.

## Continuity

Cuts and clips are chosen together, because a cut is only good if both sides of it fit:

- **Actions stay whole.** A clip is entered and left where nothing is under way, and used once. A
  fight is shown from start to end: instead of cutting on every hit, its own blows are moved onto
  the hits by the time-warp. Below full power, speeding up beyond about 1.45x costs a lot.
- **Files that continue each other** (the last picture of one is the first of the next) are played
  in a row. A fighter's own clips are finished before the next fight starts.
- **Eyes.** Looking down and then at us is fine. Once somebody looks at us, the next shot of them
  must not lose our eyes again.
- **Framing.** No leap from far away straight into a face; a clip that pushes in is played from far.
- **Screen movement.** Left-right, up-down and push-pull carry on across a cut, not against it,
  and a swinging camera does not cut to a picture that stands still.
- **Shot numbers** in file names (`s01`, `s14b`) are the story order, also across folders. Consecutive
  ones lead into each other (threat, swing, block), and two takes of one shot count as the same moment.
- **Cast.** Different people share the calm part. The hero has the fights.

Eyes, framing and people are read from single frames by the local vision model (about 15 s per clip
the first time, then cached). Without a model those rules are skipped; the others still apply.

## How it works

1. `electron/choreo-music.py` splits the song into estimated parts and finds beats, bars, hits,
   phrases, chords (including sus2/sus4), sections and changes.
2. `electron/choreo-clips.py` measures how much, and which way, each clip moves per frame, where
   an action can be entered or left, and how the clip begins and ends.
3. `electron/choreo.cjs` asks a local Ollama vision model what each shot shows and who looks where.
   Without one, the plan uses motion and brightness alone. Results are cached. Nothing leaves the computer.
4. `electron/choreo-plan.cjs` draws the energy curve, then picks the cuts, the chain of
   shots and the speed curve of each shot.
5. `applyChoreo` in `src/actions.js` puts it on the timeline.

## Speed ramps

A warped clip has `ramp: [{ t, s }]`: `t` seconds into the clip on the timeline shows `s` seconds
after its in-point. `clip.speed` is the average. Splitting, trimming and Time Warp keep the ramp.
Preview and export both follow it (`src/time-ramp.js`, `rampExpr` in `electron/render.cjs`).

## Limits

- The parts are signal-processing estimates, not clean stems. A lead guitar can be taken for a voice.
- Tempo can be read at half or two thirds of the real value. The hits are still found.
- One edit has one climb or one descent, also when it is minutes long. For a whole song, build it in parts.
- Cuts sit on the 24 fps grid, so "50 ms after" is really about 30 to 70 ms.
- The viewer reloads the video at each cut, so fast cuts play rougher there than in the export.

The assistant and MCP tool is `zaude_choreo_edit`. Tests: `node --test test/choreo.test.js`.
