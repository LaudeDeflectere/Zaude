'use strict';

// Standalone, read-only preflight. Unknown values produce inconclusive checks.
// This does not infer a model's supported settings or a frames/duration convention.
// dialogue: { endSec, tailSec }; audio: { durationSec, mustCoverShot? };
// contactSheet: { sampleCount, availableSamples }. Reference paths are local files.
const fs = require('node:fs');

function validateKnowledgePreflight(input = {}) {
  const checks = [];
  const add = (id, status, message) => checks.push({ id, status, message });
  const missing = v => v === undefined || v === null;
  const positive = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const nonnegative = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const integer = v => positive(v) && Number.isSafeInteger(v);
  if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
  function scalar(id, value, valid) {
    add(id, missing(value) ? 'inconclusive' : valid(value) ? 'pass' : 'fail',
      missing(value) ? 'Not supplied.' : valid(value) ? 'Valid value.' : 'Invalid value.');
  }
  scalar('duration', input.durationSec, positive);
  scalar('fps', input.fps, positive);
  scalar('frames', input.frames, integer);
  const { width, height } = input;
  const dimensionsInvalid = [width, height].some(v => !missing(v) && !integer(v));
  add('resolution', dimensionsInvalid ? 'fail' : missing(width) || missing(height) ? 'inconclusive' : 'pass', 'Width and height require positive integer pixels.');

  const refs = input.references;
  if (missing(refs)) add('references', 'inconclusive', 'Reference list not supplied.');
  else if (!Array.isArray(refs) || refs.some(p => typeof p !== 'string' || !p.trim())) add('references', 'fail', 'References must be file paths.');
  else {
    let status = 'pass';
    for (const p of refs) {
      try { if (!fs.statSync(p).isFile()) status = 'fail'; }
      catch (err) {
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') status = 'fail';
        else if (status !== 'fail') status = 'inconclusive';
      }
    }
    add('references', status, 'Checks local file existence and type, not contents.');
  }
  const d = input.dialogue;
  if (missing(d)) add('dialogue', 'inconclusive', 'Dialogue timing not supplied.');
  else if (typeof d !== 'object' || Array.isArray(d) || [d.endSec, d.tailSec].some(v => !missing(v) && !nonnegative(v))) add('dialogue', 'fail', 'Invalid dialogue timing.');
  else if (missing(d.endSec) || missing(d.tailSec) || !positive(input.durationSec)) add('dialogue', 'inconclusive', 'Dialogue end, tail, and shot duration are required.');
  else add('dialogue', d.endSec + d.tailSec <= input.durationSec ? 'pass' : 'fail', 'Dialogue end plus explicit tail must fit the shot.');

  const a = input.audio;
  if (missing(a)) add('audio', 'inconclusive', 'Audio information not supplied.');
  else if (typeof a !== 'object' || Array.isArray(a) || (!missing(a.durationSec) && !positive(a.durationSec)) || (!missing(a.mustCoverShot) && typeof a.mustCoverShot !== 'boolean')) add('audio', 'fail', 'Invalid audio information.');
  else if (missing(a.durationSec) || (a.mustCoverShot === true && !positive(input.durationSec))) add('audio', 'inconclusive', 'Audio duration or shot duration is unknown.');
  else add('audio', a.mustCoverShot === true && a.durationSec < input.durationSec ? 'fail' : 'pass', 'Audio duration checked; coverage checked only when requested.');

  const s = input.contactSheet;
  if (missing(s)) add('contactSheet', 'inconclusive', 'Contact-sheet information not supplied.');
  else if (typeof s !== 'object' || Array.isArray(s) || [s.sampleCount, s.availableSamples].some(v => !missing(v) && !integer(v))) add('contactSheet', 'fail', 'Sample counts must be positive integers.');
  else if (missing(s.sampleCount) || missing(s.availableSamples)) add('contactSheet', 'inconclusive', 'Requested and available sample counts are required.');
  else add('contactSheet', s.availableSamples >= s.sampleCount ? 'pass' : 'fail', 'Sample counts are independent of delivery frame count.');
  const status = checks.some(c => c.status === 'fail') ? 'fail' : checks.some(c => c.status === 'inconclusive') ? 'inconclusive' : 'pass';
  return { status, checks };
}
module.exports = { validateKnowledgePreflight };
