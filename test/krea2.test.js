import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { imageGenOptions } from '../src/imagegen-ui.js';

const require = createRequire(import.meta.url);
const krea2 = require('../electron/krea2.cjs');

test('buildGenerateArgs maps a full option set to CLI flags', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k2-'));
  const ref = path.join(tmp, 'ref.png');
  fs.writeFileSync(ref, 'x');
  const args = krea2.buildGenerateArgs({
    prompt: 'a fox', model: 'raw', aspect: '16:9', megapixels: 1, seed: 7, steps: 30, cfg: 3, sampler: 'euler',
    scheduler: 'simple', mu: 1.15, negative: 'blur', styles: ['darkbrush', { name: 'retroanime', strength: 0.7 }],
    loras: [{ name: 'my.safetensors', strength: 0.5 }], enhance: true, think: true, styleRefs: [ref], refStrength: 0.8,
    count: 2, upscale: 'RealESRGAN_x2plus.pth', outDir: '/tmp/o', name: 'n', noLease: true,
  });
  assert.deepEqual(args.slice(0, 5), ['--json', 'gen', 'a fox', '--model', 'raw']);
  const pairs = (flag) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
  assert.deepEqual(pairs('--style'), ['darkbrush', 'retroanime:0.7']);
  assert.deepEqual(pairs('--lora'), ['my.safetensors:0.5']);
  assert.deepEqual(pairs('--style-ref'), [ref]);
  assert.equal(pairs('--aspect')[0], '16:9');
  assert.equal(pairs('--mp')[0], '1');
  assert.ok(args.includes('--enhance') && args.includes('--think') && args.includes('--no-lease'));
});

test('buildGenerateArgs rejects invalid input', () => {
  assert.throws(() => krea2.buildGenerateArgs({ prompt: '' }), /prompt/);
  assert.throws(() => krea2.buildGenerateArgs({ prompt: 'x', model: 'sdxl' }), /Unknown model/);
  assert.throws(() => krea2.buildGenerateArgs({ prompt: 'x', styles: ['nope'] }), /Unknown style/);
  assert.throws(() => krea2.buildGenerateArgs({ prompt: 'x', aspect: 'wide' }), /aspect/);
  assert.throws(() => krea2.buildGenerateArgs({ prompt: 'x', count: 99 }), /count/);
  assert.throws(() => krea2.buildGenerateArgs({ prompt: 'x', initImage: '/no/such.png' }), /not found/);
  assert.throws(() => krea2.buildGenerateArgs({ prompt: 'x', styleRefs: ['a', 'b', 'c', 'd'] }), /At most 3/);
});

test('width+height override aspect and megapixels', () => {
  const args = krea2.buildGenerateArgs({ prompt: 'x', width: 1536, height: 1024, aspect: '1:1', megapixels: 4 });
  assert.ok(args.includes('--width') && args.includes('--height'));
  assert.ok(!args.includes('--aspect') && !args.includes('--mp'));
});

test('lastJsonLine finds the final JSON object', () => {
  assert.deepEqual(krea2.lastJsonLine('noise\n{"ok":true,"a":1}\n'), { ok: true, a: 1 });
  assert.equal(krea2.lastJsonLine('no json'), null);
});

test('runCli parses JSON result and surfaces progress + prompt id', async () => {
  const fake = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stderr.emit('data', 'krea2: queued prompt 0123abcd-ffff\nkrea2: image 1/1 running … 5s\n');
      child.stdout.emit('data', '{"ok":true,"files":["/x.png"]}\n');
      child.emit('close', 0);
    });
    return child;
  };
  const seen = [];
  const res = await krea2.runCli(['--json', 'status'], { spawnFn: fake, onProgress: (p) => seen.push(p) }).promise;
  assert.equal(res.ok, true);
  assert.deepEqual(res.files, ['/x.png']);
  assert.equal(seen[0].promptId, '0123abcd-ffff');
  assert.match(seen[1].message, /running/);
});

test('imageGenOptions turns panel state into generate options', () => {
  const o = imageGenOptions({ prompt: ' cat ', model: 'turbo', aspect: '9:16', mp: '2.25', styles: ['darkbrush'], styleStrength: 0.8,
    count: '3', enhance: true, seed: '', steps: '', initImage: '/a.png', denoise: '0.5', styleRefs: ['/b.png'] });
  assert.equal(o.prompt, 'cat');
  assert.equal(o.megapixels, 2.25);
  assert.deepEqual(o.styles, [{ name: 'darkbrush', strength: 0.8 }]);
  assert.equal(o.count, 3);
  assert.equal(o.seed, undefined);
  assert.equal(o.initImage, '/a.png');
  assert.equal(o.denoise, 0.5);
  assert.equal(o.styleRefs, undefined, 'init image wins over style refs');
});
