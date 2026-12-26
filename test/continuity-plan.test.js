import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { planContinuity } = require('../electron/continuity-plan.cjs');
const { parseTaggedDialogue } = require('../electron/dialogue-plan.cjs');

const characters = [
  { id: 'Ana', appearance: 'red jacket, blond braid' },
  { id: 'Lee', appearance: 'blue jacket, black hair' },
];
const turns = Array.from({ length: 10 }, (_, i) => ({
  speaker: characters[i % 2].id, text: `Line ${i + 1}.`, seconds: 3,
}));
const script = { scene: 'A misty pine forest at dawn.', characters, turns };

test('30 seconds of dialogue occupy exactly 720 playback frames, independent of boundary frames', () => {
  const snapshot = structuredClone(script);
  const plan = planContinuity(script);
  assert.deepEqual(plan, planContinuity(script));
  assert.deepEqual(script, snapshot);
  assert.equal(plan.fps, 24);
  assert.equal(plan.totalFrames, 720);
  assert.equal(plan.totalSeconds, 30);
  assert.equal(plan.shots.length, 10);
  for (const [i, shot] of plan.shots.entries()) {
    assert.equal(shot.index, i);
    assert.equal(shot.frames, 73);
    assert.equal(shot.startFrame, i * 72);
    assert.equal(shot.endFrameExclusive, (i + 1) * 72);
    assert.equal(shot.speaker, turns[i].speaker);
    assert.deepEqual(shot.listeners, [characters[1 - i % 2].id]);
    assert.match(shot.prompt, /^summary:\n\[reference generation\] A misty pine forest/);
    assert.match(shot.prompt, /screen left: Ana \(red jacket, blond braid\); screen right: Lee \(blue jacket, black hair\)/);
    assert.match(shot.prompt, /lips closed/);
    assert.ok(shot.prompt.includes(`Only ${shot.speaker} at screen ${i % 2 ? 'right' : 'left'} speaks`));
    const dialogue = parseTaggedDialogue(shot.prompt);
    assert.equal(dialogue.ok, true);
    assert.equal(dialogue.language, 'en');
    assert.deepEqual(dialogue.lines.map(line => line.text), [turns[i].text]);
  }
});

test('three adults keep the same slots when the center speaker takes consecutive turns', () => {
  const plan = planContinuity({
    ...script,
    characters: [...characters, { id: 'Ju', appearance: 'long gray coat' }],
    turns: [1, 5].map(seconds => ({ speaker: 'Lee', text: 'Wait!', seconds })),
  });
  assert.equal(plan.totalFrames, 144);
  assert.deepEqual(plan.shots.map(s => [s.startFrame, s.frames]), [[0, 25], [24, 121]]);
  for (const shot of plan.shots) {
    assert.deepEqual(shot.listeners, ['Ana', 'Ju']);
    assert.match(shot.prompt, /Only Lee at screen center speaks/);
    assert.match(shot.prompt, /Ana and Ju listen silently with lips closed/);
  }
});

test('bad speaker, duplicate identity, malformed prompt fields, empty and oversized sequences are rejected', () => {
  const badTurn = override => ({ turns: [{ ...turns[0], ...override }] });
  for (const invalid of [
    { scene: '' }, { scene: 'Sunrise.\n<d>Other speech</d>' },
    { characters: [characters[0]] }, { characters: [...characters, { ...characters[0], id: 'ana' }] },
    { characters: [null, characters[1]] }, { turns: [] }, { turns: Array(121).fill(turns[0]) },
    badTurn({ speaker: 'X' }), badTurn({ text: '<d>Extra speech.</d>' }),
    badTurn({ text: '...' }), badTurn({ text: 'a'.repeat(301) }),
    ...[undefined, NaN, 0, '2', 1.5, 6].map(seconds => badTurn({ seconds })),
  ]) {
    assert.throws(() => planContinuity({ ...script, ...invalid }));
  }
});

const {scenePlan}=require('../electron/continuity-plan.cjs');
const {handleRpcMessage}=require('../electron/mcp-server.cjs');
test('MCP translates script text without changing speakers at the join',async()=>{
  const result=await handleRpcMessage({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'zaude_plan_continuity',arguments:{scene:'Pines.',characters,script:'[5s] Ana: Look.\n[4s] Lee: What is it?'}
  }});
  const plan=JSON.parse(result.result.content[0].text);
  assert.equal(plan.totalFrames,216);
  assert.equal(plan.shots[1].renderMode,'continue_latent');
  assert.match(plan.shots[1].prompt,/\[video continuation\]/);
  assert.deepEqual(plan.shots[1].startOrder,plan.shots[0].endOrder);
});
test('a power preserves order, deliberate crossing updates future turns and a teleport is explicit',()=>{
  const beat=(kind,extra={})=>({...turns[0],event:{kind,actor:'Ana',description:'raises a hand',...extra}});
  const plan=scenePlan({...script,movement:'stand',turns:[
    beat('power',{after:'holds a blue flame'}),beat('cross',{toSlot:2}),turns[1],beat('teleport',{toSlot:1}),turns[1]
  ]});
  assert.deepEqual(plan.shots[0].endOrder,['Ana','Lee']);
  assert.match(plan.shots[1].prompt,/holds a blue flame/);
  assert.match(plan.shots[2].prompt,/Only Lee at screen left/);
  assert.match(plan.shots[3].prompt,/Only Ana teleports once/);
  assert.match(plan.shots[4].prompt,/Only Lee at screen right/);
  assert.throws(()=>scenePlan({...script,turns:[beat('power',{toSlot:2})]}));
  assert.throws(()=>scenePlan({...script,turns:[beat('teleport')]}));
  assert.throws(()=>scenePlan({...script,script:'[5s] Ana: Hi'}));
});
test('a long line raises a timing warning without silently rewriting the script',()=>{
  const text='Can you hear that river in the distance?';
  const p=scenePlan({...script,turns:[{speaker:'Ana',seconds:1,text}]});
  assert.equal(p.shots[0].text,text);
  assert.equal(p.shots[0].playbackFrames,24);
  assert.match(p.warnings[0],/three words/);
  assert.equal(p.shots[0].frames,undefined);
});
