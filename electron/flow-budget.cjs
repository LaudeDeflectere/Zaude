'use strict';
// Estimates reflect the dated capability snapshot; provider UI is authoritative.
function estimate({model,duration,resolution,outputs=1,tier,mode='frames'}={}) {
 const unknown=reason=>({credits:null,reason});
 if(!Number.isInteger(outputs)||outputs<1||outputs>100||!Number.isInteger(duration)) return unknown('Invalid output count or duration');
 if(model==='omni-flash-1.2') {
  if(![360,720].includes(resolution)||duration<3||duration>15||!['frames','ingredients','text','video-edit'].includes(mode))return unknown('Unsupported or unknown settings');
  if(duration>10&&!['plus','pro','ultra'].includes(tier))return unknown('Subscription tier required for duration >10s');
  const rate=resolution===360?1:3; return {credits:(Math.min(duration,10)*rate+Math.max(0,duration-10)*rate*2)*outputs,reason:'Estimate only; verify in Flow'};
 }
 if(model==='veo-3.1-lite') {
  if(resolution!==720||![4,6,8].includes(duration)||!['text','frames','ingredients'].includes(mode)||(mode==='ingredients'&&duration!==8))return unknown('Unsupported or unknown settings');
  if(!['ultra','other'].includes(tier))return unknown('Specify tier; lower-priority eligibility not inferred');
  return {credits:(tier==='ultra'?5:10)*outputs,reason:'Estimate only; verify in Flow'};
 }
 return unknown('Unknown model');
}
function summarize(records, budget=120) {
 if(!Array.isArray(records)||!Number.isFinite(budget)||budget<0) throw new TypeError('Invalid records or budget');
 let known=0,unknown=0,seconds=0;
 for(const row of records) {
  if(!row||typeof row!=='object')throw new TypeError('Invalid generation record');
  if(row.actualCredits==null)unknown++; else if(Number.isFinite(row.actualCredits)&&row.actualCredits>=0)known+=row.actualCredits; else throw new TypeError('Invalid credits');
  if(row.status==='accepted') {if(!Number.isFinite(row.acceptedSeconds)||row.acceptedSeconds<0)throw new TypeError('Accepted seconds required');seconds+=row.acceptedSeconds;}
 }
 return {generations:records.length,acceptedCount:records.filter(r=>r.status==='accepted').length,rejectedCount:records.filter(r=>r.status==='rejected').length,failedCount:records.filter(r=>r.status==='failed').length,knownActualCredits:known,unreportedCosts:unknown,acceptedSeconds:seconds,remainingCredits:unknown?null:Math.max(0,budget-known),overBudget:known>budget,creditsPerAcceptedSecond:unknown||!seconds?null:known/seconds,disclaimer:'Only user-recorded usage; actual account balance is not connected.'};
}
module.exports={estimate,summarize};
