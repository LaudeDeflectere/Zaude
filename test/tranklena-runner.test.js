import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../electron/tranklena-runner.cjs');

test('remote runner config honors explicit overrides and stays off in tests unless forced', () => {
  const forced = R.parseRunnerConfig({ url: 'http://box:8798', token: 'abc' }, { ZAUDE_REMOTE_RUNNER_FORCE: '1' });
  assert.equal(forced.enabled, true);
  assert.equal(forced.url, 'http://box:8798');
  const disabled = R.parseRunnerConfig({ url: 'http://box:8798', token: 'abc', enabled: false }, {});
  assert.equal(disabled.enabled, false);
  const missing = R.parseRunnerConfig({ url: 'http://box:8798' }, {});
  assert.equal(missing.enabled, false);
  const blocked = R.parseRunnerConfig({ url: 'http://box:8798', token: 'abc' }, { ZAUDE_REMOTE_RUNNER_DISABLE: '1' });
  assert.equal(blocked.enabled, false);
});

test('buildMannimmateRemoteSpec uploads prompt + referenced files and preserves remote latent names', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-remote-mm-'));
  try {
    const video = path.join(tmp, 'source.mp4');
    fs.writeFileSync(video, Buffer.from('fake-video'));
    const model = path.join(tmp, 'ref.safetensors');
    fs.writeFileSync(model, Buffer.from('fake-refmod'));
    const built = R.buildMannimmateRemoteSpec({
      request: {
        mode: 'refmod',
        prompt: 'A character walks',
        seconds: 4,
        quality: '480',
        refmods: [{ file: model, name: 'Hero', identityStrength: 0.9, voiceStrength: 0.5 }],
        refmodMode: 'continue',
        seedVideo: video,
      },
    });
    assert.equal(built.ok, true);
    const seedIdx = built.args.indexOf('--seed-video');
    assert.ok(seedIdx > 0);
    assert.match(built.args[seedIdx + 1], /^\{\{file:file\d+\}\}$/);
    const refmodArg = built.args[built.args.indexOf('--refmod') + 1];
    assert.match(refmodArg, /^\{\{file:file\d+\}\}\|Hero\|0\.9\|0\.5$/);
    assert.ok(!built.args.includes('--latent'));
    assert.ok(!built.args.includes('--out-dir')); // server owns the output directory
    const uploadedPaths = built.files.filter((f) => f.path).map((f) => f.path).sort();
    assert.deepEqual(uploadedPaths, [model, video].sort());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildMannimmateRemoteSpec adds prompt file for auto stylize requests', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-remote-mm-auto-'));
  try {
    const video = path.join(tmp, 'clip.mp4');
    const ref = path.join(tmp, 'ref.png');
    fs.writeFileSync(video, Buffer.from('fake-video'));
    fs.writeFileSync(ref, Buffer.from('fake-image'));
    const built = R.buildMannimmateRemoteSpec({
      request: { mode: 'auto', video, ref, start: 0, end: 3, objectPrompt: 'a glowing cat', stylizeAction: 'object' },
    });
    assert.equal(built.ok, true);
    assert.equal(built.args[0], 'render');
    const promptIdx = built.args.indexOf('--prompt-file');
    assert.equal(built.args[promptIdx + 1], '{{file:prompt}}');
    assert.ok(built.files.some((f) => f.key === 'prompt' && Buffer.isBuffer(f.buffer) && String(f.buffer).includes('glowing cat')));
    const vidIdx = built.args.indexOf('--video');
    assert.match(built.args[vidIdx + 1], /^\{\{file:file\d+\}\}$/);
    const bgIdx = built.args.indexOf('--ref');
    assert.match(built.args[bgIdx + 1], /^\{\{file:file\d+\}\}$/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildZidfRemoteSpec builds placeholders and rejects a missing zidf', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-remote-zidf-'));
  try {
    const file = path.join(tmp, 'ep.zidf');
    fs.writeFileSync(file, 'zidf-content');
    const spec = R.buildZidfRemoteSpec({ file, localOutDir: path.join(tmp, 'out'), kind: 'storyboard', flags: ['--skip-check', '--dry-run'] });
    assert.equal(spec.ok, true);
    assert.deepEqual(spec.args.slice(0, 6), ['storyboard', '{{file:zidf}}', '--out', '{{out_dir}}', '--url', '{{comfy_url}}']);
    assert.ok(spec.args.includes('--skip-check'));
    assert.equal(spec.files.length, 1);
    assert.equal(spec.files[0].key, 'zidf');
    const missing = R.buildZidfRemoteSpec({ file: path.join(tmp, 'nope.zidf'), localOutDir: path.join(tmp, 'out'), kind: 'render' });
    assert.equal(missing.ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('remote output mapping handles Windows paths, traversal protection, and ZIDF event rewriting', () => {
  const root = 'E:\\AI-Workspace\\Zaude-Remote\\data\\jobs\\j1\\output';
  const local = path.resolve('/home/me/Videos/Zaude Multi-Shot/rain'); // with a drive letter on Windows
  assert.equal(R.mapRemoteToLocal('E:/AI-Workspace/Zaude-Remote/data/jobs/j1/output/frames/A01.jpg', root, local),
    path.join(local, 'frames', 'A01.jpg'));
  assert.equal(R.mapRemoteToLocal('E:/somewhere/else.mp4', root, local), null);
  const mapped = R.mapRemoteFile('E:\\other\\contact_sheet.jpg', { output_root: root }, local, [{ rel: 'contact_sheet.jpg', size: 10 }]);
  assert.equal(mapped, path.join(local, 'contact_sheet.jpg'));
  const line = '@@ZIDF@@' + JSON.stringify({ event: 'storyboard_done', manifest: 'E:\\AI-Workspace\\Zaude-Remote\\data\\jobs\\j1\\output\\manifest.json', contact_sheet: 'E:/AI-Workspace/Zaude-Remote/data/jobs/j1/output/contact_sheet.jpg' });
  const rewritten = R.rewriteRemoteTextPaths(line, root, local);
  const ev = JSON.parse(rewritten.slice('@@ZIDF@@'.length));
  assert.equal(ev.manifest, path.join(local, 'manifest.json'));
  assert.equal(ev.contact_sheet, path.join(local, 'contact_sheet.jpg'));
  // Crafted traversal paths must never be rewritten into local paths outside the output folder.
  const bad = JSON.parse(R.rewriteRemoteTextPaths('@@ZIDF@@' + JSON.stringify({ p: root + '\\..\\..\\evil.txt' }), root, local).slice('@@ZIDF@@'.length));
  assert.equal(bad.p, root + '\\..\\..\\evil.txt');
});

test('multi-machine config routes capability requirements to the right connected machine', () => {
  const oldCfg = process.env.ZAUDE_REMOTE_RUNNER_CONFIG;
  const oldJobs = process.env.ZAUDE_REMOTE_JOBS_FILE;
  const oldForce = process.env.ZAUDE_REMOTE_RUNNER_FORCE;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-machines-'));
  try {
    const cfgFile = path.join(tmp, 'remote-runner.json');
    fs.writeFileSync(cfgFile, JSON.stringify({
      enabled: true,
      machines: [
        { id: 'legacy', name: 'Legacy', url: 'http://127.0.0.1:1', token: 'tok', priority: 10, capabilities: ['mannimmate', 'zidf', 'comfy'] },
        { id: 'gpu-box', name: 'GPU Box', url: 'http://127.0.0.1:2', token: 'tok', priority: 100, capabilities: ['mannimmate', 'zidf', 'zaude_task', 'packet', 'node', 'comfy'] },
      ],
    }));
    process.env.ZAUDE_REMOTE_RUNNER_CONFIG = cfgFile;
    process.env.ZAUDE_REMOTE_JOBS_FILE = path.join(tmp, 'pending.json');
    process.env.ZAUDE_REMOTE_RUNNER_FORCE = '1';
    const cfg = R.loadRunnerConfig();
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.machines.length, 2);
    assert.equal(cfg.url, 'http://127.0.0.1:1');
    assert.equal(R.enabled(['mannimmate', 'comfy']), true);
    assert.equal(R.enabled(['zaude_task', 'node', 'comfy']), true);
    fs.writeFileSync(cfgFile, JSON.stringify({ enabled: true, machines: [cfg.machines[0]] }));
    assert.equal(R.hasMachineFor(['zaude_task', 'node', 'comfy']), false);
    assert.equal(R.hasMachineFor(['zidf', 'comfy']), true);
  } finally {
    if (oldCfg === undefined) delete process.env.ZAUDE_REMOTE_RUNNER_CONFIG; else process.env.ZAUDE_REMOTE_RUNNER_CONFIG = oldCfg;
    if (oldJobs === undefined) delete process.env.ZAUDE_REMOTE_JOBS_FILE; else process.env.ZAUDE_REMOTE_JOBS_FILE = oldJobs;
    if (oldForce === undefined) delete process.env.ZAUDE_REMOTE_RUNNER_FORCE; else process.env.ZAUDE_REMOTE_RUNNER_FORCE = oldForce;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
