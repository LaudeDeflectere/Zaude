function native(value) {
  const n = [320,480,640,720].find(x => x >= value);
  if (!Number.isFinite(value) || value <= 0 || !n) throw Error(`Invalid Story resolution: ${value}`);
  return n;
}

function plan(story, predictions = []) {
  const fallback = native(story.resolution ?? 640);
  const groups = [];
  const rows = [];
  let previous, previousScene;
  for (const scene of story.scenes) {
    for (const shot of scene.shots) {
      const continuing = shot.continuityMode === 'continue_latent' && shot.resetLatent !== true;
      if (!continuing) groups.push([]);
      const advice = [];
      if (previous) {
        const cues = [];
        if (shot.cut || !continuing) cues.push('cut');
        if (scene !== previousScene) cues.push('scene change');
        if (shot.cameraAngle && previous.cameraAngle && shot.cameraAngle !== previous.cameraAngle) cues.push('angle change');
        if (shot.occlusion || shot.visibility === 'occluded') cues.push('occlusion');
        if (shot.drift || (continuing && groups.at(-1)?.length >= 4)) cues.push('review accumulated drift');
        if (cues.length) advice.push(`${continuing ? 'Consider reset' : 'Restart'}: ${cues.join(', ')}.`);
      }
      if (/wide/i.test(shot.framing) && shot.identity === 'high') advice.push('Consider tighter framing for facial identity.');
      previous = shot;
      previousScene = scene;
      if (!groups.length) throw Error('A continuation needs a previous shot.');
      const prediction = predictions[rows.length];
      const row = {
        group: groups.length, continuing, advice,
        kind: prediction?.resolution == null ? 'abstain' : (prediction.kind || 'prediction'),
        target: prediction?.resolution ?? null,
        recommendation: prediction?.resolution == null ? null : native(prediction.resolution),
        reason: prediction?.reason || 'No matched calibration. Supply a profile and composition.',
        evidence: prediction?.evidence || [],
        override: shot.resolutionOverride == null ? null : native(shot.resolutionOverride),
      };
      groups.at(-1).push(row);
      rows.push(row);
    }
  }
  for (const group of groups) {
    const overrides = new Set(group.map(r => r.override).filter(Boolean));
    if (overrides.size > 1) throw Error(`Conflicting overrides in latent group ${group[0].group}.`);
    const required = Math.max(...group.map(r => r.recommendation ?? fallback));
    const resolution = [...overrides][0] ?? required;
    for (const row of group) Object.assign(row, {resolution, required, overridden: !!overrides.size});
  }
  return rows;
}
module.exports = {plan};
