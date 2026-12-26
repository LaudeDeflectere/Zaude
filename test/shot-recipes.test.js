import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as D from '../src/dub.js';
import { describeShots, findShot } from '../src/shot-tools.js';
const require = createRequire(import.meta.url);
const R = require('../electron/shot-recipes.cjs');
const Z = require('../electron/zd-format.cjs');
const P = require('../electron/project.cjs');
const C = require('../electron/claude-circle.cjs');
const { notes } = require('../electron/shot-tools-mcp.cjs');

const recipe = { frames: 124, inputs: { 'a.png': 'refs/a.png' }, graph: {
  13: { class_type: 'MiniMaxH3Easy_SatoDive', inputs: { prompt: 'Aoi from <image 1> sits. She stands up.', seconds: 5, media_1: ['301', 0] } },
  16: { class_type: 'RandomNoise', inputs: { noise_seed: 7 } }, 22: { class_type: 'SaveVideo', inputs: { filename_prefix: 'x_stage1' } }, 301: { class_type: 'LoadImage', inputs: { image: 'a.png' } } } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-recipe-'));

test('a recipe changes only what was asked for', () => {
  const r = R.change(recipe, { replace: [{ from: 'She stands up.', to: 'She stays in her chair.' }], seconds: 6, seed: 42 }, 'new');
  assert.equal(r.words, 'Aoi from <image 1> sits. She stays in her chair.'); assert.equal(r.graph[16].inputs.noise_seed, 42); assert.equal(r.frames % 17, 5);
  assert.equal(r.graph[22].inputs.filename_prefix, 'Zaude/new_first'); assert.equal(recipe.graph[16].inputs.noise_seed, 7);
  assert.throws(() => R.change(recipe, { replace: [{ from: 'not there', to: 'x' }] }), /not in the prompt/);
  assert.throws(() => R.change(recipe, { prompt: 'Ritsu from <image 2>' }), /does not exist/);
});

const clip = (id, start, dur, more = {}) => ({ id, name: id, kind: 'video', track: 'V1', path: `/p/shots/${id}.mp4`, start, dur, srcIn: 0, srcDur: dur, speed: 1, ...more });
const line = (id, more = {}) => ({ id, text: 'Hello', speaker: 'Aoi', who: 'aoi', in: 1, out: 2, ...more });

test('a shot that comes back shorter or longer leaves no gap, and both versions can be exchanged', () => {
  const clips = [clip('0101', 0, 5, { recipe: '/p/recipes/0101.json' }), clip('0102', 5, 4)];
  const short = D.replacePicture(clips, '0101', { path: '/p/shots/n.mp4', recipe: '/p/recipes/n.json', fileDur: 3 });
  assert.equal(short[0].dur, 3); assert.equal(short[1].start, 3); assert.equal(short[0].other.path, '/p/shots/0101.mp4');
  const back = D.swapPicture(short, short[0]);
  assert.equal(back[0].path, '/p/shots/0101.mp4'); assert.equal(back[0].dur, 5); assert.equal(back[1].start, 5); assert.equal(back[0].recipe, '/p/recipes/0101.json');
  assert.equal(D.replacePicture(clips, '0101', { path: '/x.mp4', fileDur: 9 })[1].start, 5);
});

test('Convert voices knows what to do and who still needs a voice', () => {
  const take = (id, more) => ({ id, raw: `/p/${id}.wav`, ...more });
  const dub = (l, t) => ({ id: `d${l}`, name: l, kind: 'audio', track: 'A1', path: '/p/x.wav', start: 1, dur: 1, srcIn: 0, srcDur: 1, speed: 1, dub: { line: l, take: t } });
  const cast = [{ id: 'aoi', name: 'Aoi', voice: '/p/voices/aoi.wav' }, { id: 'ryu', name: 'Ryuji', voice: '' }];
  const clips = [clip('1', 0, 5, { lines: [line('a', { takes: [take('t1')] }), line('b', { speaker: 'Ryuji', who: 'ryu', takes: [take('t2')] }), line('c')] }), dub('a', 't1'), dub('b', 't2')];
  const p = D.conversionPlan(clips, cast, ['aoi']);
  assert.deepEqual(p.jobs, [{ line: 'a', take: 't1', character: 'aoi' }]); assert.deepEqual(p.missing.map((m) => m.name), ['Ryuji']);
  const done = take('t1', { voice: 'aoi', voices: { aoi: '/p/o.wav' }, made: { aoi: '/p/voices/aoi.wav' } });
  clips[0].lines[0].takes = [done]; assert.equal(D.conversionPlan(clips, cast, ['aoi']).jobs.length, 0);
  cast[0].voice = '/p/voices/aoi-2.wav'; assert.equal(D.conversionPlan(clips, cast, ['aoi']).jobs.length, 1); // another sample: do it again
});

test('shots are found by id, name or second', () => {
  const clips = [clip('0101', 0, 5, { lines: [line('a')] }), clip('0102', 5, 4)];
  assert.equal(findShot(clips, '0102').id, '0102'); assert.equal(findShot(clips, 6.5).id, '0102'); assert.equal(findShot(clips, 99), null);
  const list = describeShots(clips, 0, 5); assert.equal(list.length, 1); assert.equal(list[0].lines[0].text, 'Hello'); assert.equal(list[0].canRedo, false);
});

test('recipes travel inside a .zd and are found by the name of the shot', async () => {
  const dir = tmp(); fs.mkdirSync(path.join(dir, 'recipes', 'refs'), { recursive: true }); fs.mkdirSync(path.join(dir, 'shots'));
  fs.writeFileSync(path.join(dir, 'recipes', 'refs', 'a.png'), 'png'); fs.writeFileSync(path.join(dir, 'recipes', '0101.json'), JSON.stringify(recipe)); fs.writeFileSync(path.join(dir, 'shots', '0101.mp4'), 'mp4');
  fs.writeFileSync(path.join(dir, 'zaude-project.json'), JSON.stringify({ clips: [{ ...clip('0101', 0, 5), path: 'C:\\Users\\me\\film\\shots\\0101.mp4' }] }));
  const { data } = P.loadProject(dir); assert.equal(data.clips[0].path, path.join(dir, 'shots', '0101.mp4')); assert.equal(data.clips[0].recipe, path.join(dir, 'recipes', '0101.json'));
  const zd = path.join(dir, 'x.zd'); assert.ok((await Z.writeZdFile(zd, { clips: data.clips, circle: { log: [] } })).ok); const back = await Z.readZdFile(zd, path.join(dir, 'out'));
  const file = back.project.clips[0].recipe; const read = R.read(file); assert.equal(fs.readFileSync(path.resolve(path.dirname(file), read.inputs['a.png']), 'utf8'), 'png');
  fs.rmSync(dir, { recursive: true });
});

test('the circle: Claude gets only Zaude and reading, and its answers are understood', () => {
  const [, args] = C.commandFor({ claude: 'claude', mcpConfig: 'm.json', guide: 'g.md', session: 's1' });
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep'); assert.ok(!args.join(' ').includes('Bash')); assert.equal(args[args.indexOf('--resume') + 1], 's1');
  assert.deepEqual(C.readEvent({ type: 'assistant', message: { content: [{ type: 'text', text: ' Done. ' }, { type: 'tool_use', id: '1', name: 'mcp__zaude__zaude_look', input: {} }] } }).map((e) => e.text || e.tool), ['Done.', 'look']);
  assert.equal(C.readEvent({ type: 'result', is_error: true, result: 'no' })[0].error, 'no');
  assert.ok(fs.existsSync(path.join(C.KNOWLEDGE, 'circle.md')));
  const events = []; const c = C.createCircle({ onEvent: (e) => events.push(e), bridgeFile: 'b', mcpServer: 'm', claude: () => null }); assert.match(c.say({ text: 'hi' }).error, /not installed/);
});

test('project notes are kept in the project folder', () => {
  const dir = tmp(); assert.ok(notes(dir, { action: 'add', text: 'Mother sits\nleft' }).ok); assert.match(notes(dir, { action: 'read' }).notes, /- Mother sits left/); fs.rmSync(dir, { recursive: true });
});
