import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const { estimate, summarize }=require('../electron/flow-budget.cjs');
test('documented six second prices, no subscription guessing',()=>{
 assert.equal(estimate({model:'omni-flash-1.2',duration:6,resolution:360,outputs:1}).credits,6);
 assert.equal(estimate({model:'omni-flash-1.2',duration:6,resolution:720,outputs:2}).credits,36);
 assert.equal(estimate({model:'veo-3.1-lite',duration:6,resolution:720,outputs:1}).credits,null);
 assert.equal(estimate({model:'veo-3.1-lite',duration:6,resolution:720,outputs:1,tier:'ultra'}).credits,5);
});
test('unknown mode, unsupported settings and unknown actual cost do not masquerade as zero',()=>{
 assert.equal(estimate({model:'veo-3.1-lite',duration:6,resolution:720,outputs:1,tier:'ultra',mode:'ingredients'}).credits,null);
 assert.equal(estimate({model:'omni-flash-1.2',duration:2,resolution:360,outputs:1}).credits,null);
 let result=summarize([{status:'accepted',actualCredits:null,acceptedSeconds:2}],120);
 assert.equal(result.knownActualCredits,0); assert.equal(result.unreportedCosts,1); assert.equal(result.remainingCredits,null); assert.equal(result.creditsPerAcceptedSecond,null);
 assert.equal(result.acceptedCount,1); assert.equal(result.rejectedCount,0); assert.equal(result.failedCount,0);
});
