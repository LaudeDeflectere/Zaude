'use strict';

function prepareConsolidation({ cadence, records }) {
  if (!['session', 'daily', 'weekly'].includes(cadence)) throw new TypeError('invalid cadence');
  if (!Array.isArray(records)) throw new TypeError('records must be an array');
  const copy = structuredClone(records);
  const seen = new Map();
  const ids = new Set();
  for (const record of copy) {
    if (!record || typeof record.id !== 'string' || !record.id.trim() || typeof record.text !== 'string' || !record.text.trim() || ids.has(record.id)) throw new TypeError('records require unique id and nonempty text');
    ids.add(record.id);
    const group = seen.get(record.text) || [];
    group.push(record.id);
    seen.set(record.text, group);
  }
  const candidates = [];
  const contradictions = [];
  const tokens = text => new Set(text.toLocaleLowerCase('en').match(/[\p{L}\p{N}]+/gu) || []);
  for (let i = 0; i < copy.length; i++) {
    for (let j = i + 1; j < copy.length; j++) {
      const a = copy[i], b = copy[j];
      if (a.text !== b.text) {
        const x = tokens(a.text), y = tokens(b.text);
        const intersection = [...x].filter(t => y.has(t)).length;
        const score = intersection / (x.size + y.size - intersection || 1);
        if (score >= 0.5) candidates.push({ ids: [a.id, b.id], score, status: 'unreviewed' });
      }
      if (typeof a.claimKey === 'string' && a.claimKey && a.claimKey === b.claimKey && ['yes', 'no'].includes(a.polarity) && ['yes', 'no'].includes(b.polarity) && a.polarity !== b.polarity) {
        contradictions.push({ ids: [a.id, b.id], claimKey: a.claimKey, status: 'unresolved' });
      }
    }
  }
  return { cadence, records: copy, duplicates: { exact: [...seen.values()].filter(g => g.length > 1).map(ids => ({ ids })), candidates }, contradictions };
}

function revisePreparation(preparation, { note }) {
  if (!preparation || typeof note !== 'string' || !note.trim()) throw new TypeError('revision requires a nonempty note');
  return { ...structuredClone(preparation), note, previousRevision: structuredClone(preparation) };
}

function undoRevision(revision) {
  if (!revision || !revision.previousRevision) throw new TypeError('no previous revision');
  return structuredClone(revision.previousRevision);
}
module.exports = { prepareConsolidation, revisePreparation, undoRevision };
