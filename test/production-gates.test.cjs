const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {runProgressiveTestBatch}=require('../electron/testing-runner.cjs');
const {parseCriticJson}=require('../electron/shot-critic.cjs');
for(const [name,verdict,extra] of [['reject','fail',{}],['retry','tweak_retry',{}],['missing',undefined,{}],['critical','pass',{criticalFailure:true}],['provider failure','pass',{ok:false}],['audio','pass',{hardCut:true}]]){
 test('hold '+name+' despite 10/10',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zaude-gate-')); t.after(()=>fs.rmSync(root,{recursive:true}));
  let calls=0;
  const r=await runProgressiveTestBatch({appRoot:root,shots:[{prompt:extra.hardCut?'Kenji says hello':'Street',seconds:5}],maxRetries:0,enableStage1:!extra.hardCut,enableStage2:false,enableAudioPass1:!!extra.hardCut,
  renderShotFn:async()=>{calls++;return {ok:true,videoPath:'fixture.mp4'}},audioCheckFn:async()=>({ok:true,hasAudio:true,hardCut:true}),
  critiqueStageFn:async()=>({scores:{overall:10},verdict,...extra})});
  assert.equal(calls,1);assert.equal(r.results[0].finalVideoPath,null);assert.equal(r.held,1);assert.equal(r.screened,0);assert.equal(r.ok,false);
 });
}
test('missing verdict or critical finding cannot default to pass',()=>{
 for(const obj of [{},{verdict:'pass',criticalFailure:true},{verdict:'fail'}]){
  assert.notEqual(parseCriticJson(JSON.stringify({...obj,scores:{overall:10}}),'fixture','final').verdict,'pass');
 }
});
