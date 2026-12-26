'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const batch = require('../electron/refmod-batch-agent.cjs');

test('scanBatchFolder + prepareBatchPrompts preserves originals and writes N prompts + manifests', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaude-batch-refmod-'));
  try {
    const chDir = path.join(tmp, 'Elara');
    fs.mkdirSync(chDir, { recursive: true });
    const sheetPath = path.join(chDir, 'Elara_Character_Sheet.png');
    const descPath = path.join(chDir, 'description.txt');
    fs.writeFileSync(sheetPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(descPath, 'Elara, red-haired swordswoman in silver pauldron and crimson cape.');

    const scan = batch.scanBatchFolder(tmp);
    assert.equal(scan.ok, true);
    assert.equal(scan.characters.length, 1);
    assert.equal(scan.characters[0].name, 'Elara');
    assert.equal(scan.characters[0].sheetImage, sheetPath);
    assert.equal(scan.characters[0].descFile, descPath);

    const prep = batch.prepareBatchPrompts({
      rootDir: tmp,
      appRoot: path.resolve(__dirname, '..'),
      imagesPerCharacter: 12,
      agent: 'codex',
    });
    assert.equal(prep.ok, true);
    assert.equal(prep.imagesPerCharacter, 12);
    assert.ok(fs.existsSync(path.join(chDir, 'Prompt.txt')));
    assert.ok(fs.existsSync(path.join(chDir, 'generation_manifest.json')));
    assert.ok(fs.existsSync(path.join(chDir, 'Generated')));
    assert.ok(fs.existsSync(path.join(chDir, 'Rejected')));
    assert.ok(fs.existsSync(path.join(chDir, 'Review')));
    assert.ok(fs.existsSync(path.join(tmp, 'CODEX_BATCH_JOB.md')));

    const promptTxt = fs.readFileSync(path.join(chDir, 'Prompt.txt'), 'utf8');
    assert.match(promptTxt, /Elara, red-haired swordswoman/);
    assert.match(promptTxt, /12\./);
    assert.match(promptTxt, /EVOLVING ZAUDE PRODUCTION RULESET/);

    const manifest = JSON.parse(fs.readFileSync(path.join(chDir, 'generation_manifest.json'), 'utf8'));
    assert.equal(manifest.requested_count, 12);
    assert.equal(manifest.images.length, 12);
    assert.equal(manifest.images[0].assigned_subagent, 'Subagent_A');
    assert.equal(manifest.images[11].assigned_subagent, 'Subagent_B');
    // Originals untouched
    assert.equal(fs.readFileSync(descPath, 'utf8'), 'Elara, red-haired swordswoman in silver pauldron and crimson cape.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
