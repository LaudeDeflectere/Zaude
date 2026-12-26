const fs = require('node:fs');
const path = require('node:path');
const views = {
  storyboard: ['story/SHOT_STATE_MANIFEST.json', 'shots'],
  actions: ['story/SCENE_ACTION_GRAPH.json', 'nodes'],
  timeline: ['recovery/EP01_review_v2.json', 'events'],
  assembly: ['edit/REVISED_TIMELINE.json','events'],
  gate: ['pilots/gate_comparison.jpg'],
  repairs: ['edit/SHOT_REPAIR_QUEUE.json', 'items'],
  failures: ['recovery/review_log.json'],
  roles: ['conditioning/graphs_320p/run_manifest.json', 'trials'],
  experiments: ['pilots/results.json'],
  validation: ['recovery/validation.json'],
  comparisons: ['pilots/F05_strength.jpg'],
  repetition: ['edit/DUPLICATE_SHOT_REPORT.md']
};
function readReview({view='storyboard', query='', offset=0, limit=20}={}) {
  if (!Object.hasOwn(views,view)) throw Error('Unknown episode review view');
  const root=process.env.ZAUDE_REVIEW_DIR || path.resolve(__dirname,'../timing_engine/projects/ep01_640p_master/review');
  const [rel,key]=views[view];
  const file=path.join(root,rel);
  if (!fs.existsSync(file)) return {ok:false,error:'Review data unavailable for '+view};
  if (rel.endsWith('.jpg')) return {ok:true,image:'data:image/jpeg;base64,'+fs.readFileSync(file,'base64')};
  const text=fs.readFileSync(file,'utf8');
  const data=rel.endsWith('.md') ? text.split('\n') : JSON.parse(text);
  let rows=data[key] || data;
  if (!Array.isArray(rows)) rows=[rows];
  const value=String(query).toLowerCase().trim();
  rows=rows.filter(r=>!value || JSON.stringify(r).toLowerCase().includes(value));
  const start=Math.max(0,Number(offset)|0);
  return {ok:true,total:rows.length,rows:rows.slice(start,start+Math.max(1,Math.min(50,Number(limit)|0)))};
}
module.exports={readReview,views};
