const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseCriticJson}=require('../electron/shot-critic.cjs');
function verdict(identity,artStyle){
 return parseCriticJson(JSON.stringify({scores:{overall:10,identity,artStyle},verdict:'pass'}),'fixture','final',7.5).verdict;
}
test('overall cannot hide an off-model face',()=>assert.equal(verdict(6,10),'fail'));
test('overall cannot hide a different art style',()=>assert.equal(verdict(10,6),'fail'));
test('missing assessment cannot pass final',()=>assert.equal(verdict(10,undefined),'fail'));
test('both checks can pass',()=>assert.equal(verdict(9,9),'pass'));
