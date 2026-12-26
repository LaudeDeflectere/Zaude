import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { route } = createRequire(import.meta.url)('../electron/direct-gpu.cjs');

const job = (name, log) => () => { log.push(name); return { promise: Promise.resolve({ ok: true, by: name }), cancel() { log.push(`cancel ${name}`); } }; };
const setup = (up, answers = [{ decision: 'granted', lease: { lease_id: 'L1' } }]) => {
  const log = [];
  return { log, opts: { runnerUrls: ['http://queue'], comfyUrl: 'http://comfy', viaRunner: job('queue', log), direct: job('direct', log), askAgainMs: 1,
    free: async () => { log.push('free'); }, alive: async (u) => up.some((x) => u.startsWith(x)), broker: async (w) => { log.push(w.split(' ')[0]); return w.startsWith('request') ? answers.shift() : { ok: true }; } } };
};

test('the queue is used while it answers', async () => {
  const { log, opts } = setup(['http://queue', 'http://comfy']);
  assert.equal((await route(opts).promise).by, 'queue'); assert.deepEqual(log, ['queue']);
});
test('with nothing reachable the durable queue keeps the job', async () => {
  const { opts } = setup([]); assert.equal((await route(opts).promise).by, 'queue');
});
test('queue off, ComfyUI on: waits for the card, renders, gives it back', async () => {
  const { log, opts } = setup(['http://comfy'], [{ decision: 'busy' }, { decision: 'granted', lease: { lease_id: 'L1' } }]);
  assert.equal((await route(opts).promise).by, 'direct'); assert.deepEqual(log, ['request', 'request', 'direct', 'free', 'release']);
});
test('the card is given back when the render breaks', async () => {
  const { log, opts } = setup(['http://comfy']); opts.direct = () => ({ promise: Promise.reject(new Error('broken')) });
  await assert.rejects(route(opts).promise, /broken/); assert.equal(log.at(-1), 'release');
});
test('cancel while waiting never starts a render', async () => {
  const { log, opts } = setup(['http://comfy'], Array(500).fill({ decision: 'busy' })); const j = route(opts); setTimeout(j.cancel, 15);
  assert.equal((await j.promise).cancelled, true); assert.ok(!log.includes('direct'));
});
test('old models without a job are put away, a working neighbour is left alone', async () => {
  const full = (n) => ({ decision: 'denied', reason: 'insufficient_vram', capacity: { active_leases: n } }); const ok = { decision: 'granted', lease: { lease_id: 'L1' } };
  const a = setup(['http://comfy'], [full(0), ok]); await route(a.opts).promise; assert.deepEqual(a.log.slice(0, 3), ['request', 'free', 'request']);
  const b = setup(['http://comfy'], [full(1), ok]); await route(b.opts).promise; assert.deepEqual(b.log.slice(0, 2), ['request', 'request']);
});
