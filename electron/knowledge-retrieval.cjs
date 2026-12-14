'use strict';

/*
 * Shadow-only integration API:
 *   const { retrieve, retrieveFiles } = require('./knowledge-retrieval.cjs');
 *   const shadow = retrieve({ knowledge, rules, tags: ['dialogue'] });
 *   // Or retrieveFiles({ knowledgePath, rulesPath, tags }) reads JSON only.
 *   // Keep the existing legacy output as the authoritative prompt regardless
 *   // of shadow.ok; compare shadow.entries for evaluation, never replace it.
 *
 * `rules` is the complete authoritative legacy rules array, not a pre-filtered
 * selection. `fallbackRules` returns it untouched, including new/unmapped rules.
 * `unresolved` exposes mappings that were not reviewed, missing snapshot rules,
 * and rules absent from the draft. A linked theme never replaces a whole rule.
 * Source originals are those passed by the caller; matching IDs do not prove
 * identity with the archived snapshot. Evidence and entries are returned intact.
 * Tags select draft themes only, not rules; missing/malformed tags are unknown
 * and retained. Other metadata (including model/version) is not filtered.
 * Failure returns ok:false and requires the caller to use its existing legacy
 * result; no empty shadow result is ever a safe replacement. Production use
 * requires separately validated coverage and a complete legacy fallback.
 */
const fs = require('node:fs');

function retrieve({ knowledge, rules, tags } = {}) {
  try {
    if (!knowledge || knowledge.format !== 'zaude-knowledge-audit-v1' || !Array.isArray(knowledge.entries) || !Array.isArray(knowledge.mapping) || !Array.isArray(rules)) throw new Error('Invalid knowledge or rules');
    if (tags !== undefined && (!Array.isArray(tags) || tags.some(t => typeof t !== 'string' || !t))) throw new Error('Invalid tags');
    const ids = new Set();
    for (const rule of rules) {
      if (!rule || typeof rule.id !== 'string' || !rule.id || ids.has(rule.id)) throw new Error('Invalid or duplicate rule id');
      ids.add(rule.id);
    }
    const mapped = new Set();
    const unresolved = [];
    for (const item of knowledge.mapping) {
      if (!item || typeof item.source_id !== 'string' || !item.source_id || mapped.has(item.source_id) || !Array.isArray(item.consolidated_entries)) throw new Error('Invalid or duplicate mapping');
      mapped.add(item.source_id);
      if (!item.consolidated_entries.length || !ids.has(item.source_id)) unresolved.push({ ...item, reason: !ids.has(item.source_id) ? 'source-missing' : 'not-yet-reviewed' });
    }
    for (const rule of rules) if (!mapped.has(rule.id)) unresolved.push({source_id: rule.id, reason: 'not-in-draft'});
    for (const entry of knowledge.entries) if (!entry || typeof entry.id !== 'string') throw new Error('Invalid entry');
    const entries = knowledge.entries.filter(entry => !tags || !tags.length || !Array.isArray(entry.tags) || !entry.tags.length || entry.tags.some(t => typeof t !== 'string') || entry.tags.some(t => tags.includes(t)));
    return {ok:true, productionSafe:false, status:knowledge.status, scopeLimit:knowledge.scope_limit, entries, unresolved, fallbackRules:rules, notice:'Review draft only; retain all original rules and legacy output. Original identity and coverage are not established.'};
  } catch (error) {
    return {ok:false, productionSafe:false, error:error.message, fallbackRules:Array.isArray(rules) ? rules : null, notice:'Use the existing legacy result; shadow retrieval failed.'};
  }
}
function retrieveFiles({knowledgePath, rulesPath, tags} = {}) {
  try {
    const rulesDoc = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
    const rules = Array.isArray(rulesDoc) ? rulesDoc : rulesDoc.rules;
    try {
      const knowledge = JSON.parse(fs.readFileSync(knowledgePath, 'utf8'));
      return retrieve({knowledge, rules, tags});
    } catch (error) {
      return {ok:false, productionSafe:false, error:error.message, fallbackRules:Array.isArray(rules) ? rules : null, notice:'Use the existing legacy result; shadow retrieval failed.'};
    }
  } catch (error) {
    return {ok:false, productionSafe:false, error:error.message, fallbackRules:null, notice:'Use the existing legacy result; shadow retrieval failed.'};
  }
}
module.exports = { retrieve, retrieveFiles };
