import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const require = createRequire(import.meta.url);
const { retrieve, retrieveFiles } = require('../electron/knowledge-retrieval.cjs');

const draft = () => ({ format: 'zaude-knowledge-audit-v1', entries: [{ id: 'zk:a', tags: ['dialogue'], evidence: [{rule_id:'a'}] }, {id:'zk:b', tags:['camera']}], mapping: [{source_id:'a', consolidated_entries:['zk:a']}, {source_id:'b', consolidated_entries:[]}] });
test('shadow retrieval keeps original rules available and unresolved', () => {
  const rules = [{id:'a', fix:'original'}, {id:'b', fix:'unreviewed'}];
  const result = retrieve({knowledge:draft(), rules, tags:['dialogue']});
  assert.equal(result.ok, true);
  assert.deepEqual(result.entries.map(x=>x.id), ['zk:a']);
  assert.deepEqual(result.unresolved.map(x=>x.source_id), ['b']);
  assert.deepEqual(result.fallbackRules, rules);
  assert.deepEqual(result.entries[0].evidence, [{rule_id:'a'}]);
  assert.equal(result.productionSafe, false);
});
test('unknown tags remain visible and drift is explicitly unresolved', () => {
  const knowledge = draft(); knowledge.entries.push({id:'zk:unknown'}, {id:'zk:malformed', tags:[3]});
  const result = retrieve({knowledge, rules:[{id:'a'}, {id:'new'}], tags:['dialogue']});
  assert.deepEqual(result.entries.map(e=>e.id), ['zk:a','zk:unknown','zk:malformed']);
  assert.deepEqual(result.unresolved.map(e=>[e.source_id,e.reason]), [['b','source-missing'],['new','not-in-draft']]);
});
test('failures require legacy fallback and do not write files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-retrieval-'));
  try {
    const path = join(dir,'rules.json'); const content = JSON.stringify({rules:[{id:'a',text:'preserved'}]}); writeFileSync(path,content);
    const result = retrieveFiles({knowledgePath:join(dir,'missing'), rulesPath:path});
    assert.equal(result.ok,false); assert.deepEqual(result.fallbackRules,[{id:'a',text:'preserved'}]);
    assert.equal(require('node:fs').readFileSync(path,'utf8'),content);
    assert.equal(retrieveFiles({knowledgePath:'missing',rulesPath:'missing'}).fallbackRules,null);
    assert.equal(retrieve({knowledge:draft(),rules:[{id:'a'},{id:'a'}]}).ok,false);
    assert.equal(retrieve({knowledge:draft(),rules:[],tags:'dialogue'}).ok,false);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
