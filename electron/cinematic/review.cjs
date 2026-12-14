'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { digest, experiment } = require('./workflow.cjs');

const probeFile = promisify(execFile);

async function fingerprint(file) {
  const stat = await fs.stat(file);
  if (!stat.isFile() || !stat.size) throw new Error('Review media must be a nonempty regular file.');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { bytes: stat.size, sha256: hash.digest('hex') };
}

async function inspect(file, settings) {
  if (typeof file !== 'string' || !file.trim()) throw new Error('Provide the reviewed clip path.');
  const absolute = await fs.realpath(file);
  const identity = await fingerprint(absolute);
  const { stdout } = await probeFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,duration,avg_frame_rate',
    '-of', 'json', absolute], { timeout: 15000, maxBuffer: 128 * 1024 });
  const video = JSON.parse(stdout).streams?.[0];
  const duration = Number(video?.duration);
  const [numerator, denominator] = (video?.avg_frame_rate || '').split('/').map(Number);
  const fps = numerator / denominator;
  if (video?.width !== settings.width || video?.height !== settings.height ||
      !Number.isFinite(duration) || Math.abs(duration - settings.frames / 24) > 1 / 24 + 0.00001 ||
      !Number.isFinite(fps) || Math.abs(fps - 24) > 0.01) {
    throw new Error('Clip dimensions, frame rate or duration differ from the planned render.');
  }
  if (digest(await fingerprint(absolute)) !== digest(identity)) throw new Error('Clip changed during inspection.');
  return { file: absolute, ...identity, duration, fps, width: video.width, height: video.height };
}

async function prepareReview(experimentPlan, decision) {
  const live = experiment({ ir: experimentPlan?.controlIR, shot: experimentPlan?.shot,
    variable: experimentPlan?.variable, variant: experimentPlan?.variant, seed: experimentPlan?.seed });
  if (!live.ok || digest(live) !== digest(experimentPlan) ||
      live.arms.some(arm => !arm.critics.continuity || !arm.critics.graphWiring)) {
    throw new Error('Experiment is stale, modified or structurally invalid.');
  }
  if (typeof decision?.reviewer !== 'string' || !decision.reviewer.trim() || decision.reviewer.length > 200 ||
      !['approve', 'reject'].includes(decision?.outcome)) throw new Error('Provide reviewer and approve/reject outcome.');
  const evidence = await Promise.all(live.arms.map(async arm => {
    const observation = decision[arm.role];
    if (!observation || !['pass', 'fail'].includes(observation.verdict) ||
        !Array.isArray(observation.notes) || observation.notes.length < 2 || observation.notes.length > 20) {
      throw new Error('Each arm needs a verdict and two or more timestamped observations.');
    }
    const media = await inspect(observation.file, arm.settings);
    const notes = observation.notes.map(note => {
      if (!Number.isFinite(note?.second) || note.second < 0 || note.second >= media.duration ||
          typeof note.text !== 'string' || !note.text.trim() || note.text.length > 1000) {
        throw new Error('Review notes need timestamps inside the video and nonempty observations.');
      }
      return { second: note.second, text: note.text.trim() };
    });
    if (new Set(notes.map(note => note.second)).size < 2) throw new Error('Review two distinct times in each arm.');
    return { arm: arm.role, media, verdict: observation.verdict, notes };
  }));
  if (evidence[0].media.sha256 === evidence[1].media.sha256) throw new Error('Review distinct control and treatment media.');
  if (decision.outcome === 'approve' && evidence[1].verdict !== 'pass') {
    throw new Error('Approval requires a passing treatment.');
  }
  return { version: 1, experimentId: live.id, treatmentIRDigest: digest(withTreatment(live)), registryDigest: live.registryDigest,
    reviewer: decision.reviewer.trim(), outcome: decision.outcome, evidence };
}

function withTreatment(plan) {
  const ir = structuredClone(plan.controlIR);
  ir.shots[plan.shot][plan.variable] = plan.variant;
  return ir;
}

// Called from the local operator CLI after interactive confirmation.
async function recordReview(directory, plan, decision, confirmation) {
  const review = await prepareReview(plan, decision);
  if (confirmation !== digest(review)) throw new Error('Decision or evidence changed after confirmation.');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const target = path.join(directory, review.experimentId + '.json');
  const temporary = path.join(directory, '.' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temporary, JSON.stringify({ ...review, confirmation, recordedAt: new Date().toISOString() }, null, 2) + '\n',
      { mode: 0o600, flag: 'wx', flush: true });
    await fs.link(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return target;
}

async function approvedTreatment(directory, plan) {
  const computed = experiment({ ir: plan?.controlIR, shot: plan?.shot, variable: plan?.variable, variant: plan?.variant, seed: plan?.seed });
  if (!computed.ok || digest(computed) !== digest(plan)) throw new Error('Experiment is stale or modified.');
  const file = path.join(directory, computed.id + '.json');
  const { confirmation, recordedAt, ...record } = JSON.parse(await fs.readFile(file, 'utf8'));
  const [control, treatment] = record.evidence || [];
  const decision = { reviewer: record.reviewer, outcome: record.outcome,
    control: { file: control?.media.file, verdict: control?.verdict, notes: control?.notes },
    treatment: { file: treatment?.media.file, verdict: treatment?.verdict, notes: treatment?.notes } };
  const reviewed = await prepareReview(computed, decision);
  if (record.outcome !== 'approve' || confirmation !== digest(reviewed) || digest(record) !== confirmation) {
    throw new Error('Current evidence does not have a recorded approval.');
  }
  return { ok: true, experimentId: computed.id, reviewer: record.reviewer, recordedAt,
    shotIndex: computed.shot, ir: withTreatment(computed), settings: computed.arms[1].settings };
}

module.exports = { approvedTreatment, prepareReview, recordReview };
