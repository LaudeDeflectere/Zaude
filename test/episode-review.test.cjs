const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {readReview}=require('../electron/episode-review.cjs');
const {handleRpcMessage}=require('../electron/mcp-server.cjs');
test('review stays within allowlist',()=>{
  assert.throws(()=>readReview({view:'../secret'}));
  assert.throws(()=>readReview({view:'toString'}));
});
test('MCP filters and paginates without access to the editor',async(t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zaude-review-'));
  const prev=process.env.ZAUDE_REVIEW_DIR;
  process.env.ZAUDE_REVIEW_DIR=dir;
  t.after(()=>{if(prev)process.env.ZAUDE_REVIEW_DIR=prev;else delete process.env.ZAUDE_REVIEW_DIR;fs.rmSync(dir,{recursive:true});});
  fs.mkdirSync(path.join(dir,'story'));
  fs.writeFileSync(path.join(dir,'story/SHOT_STATE_MANIFEST.json'), JSON.stringify({shots:[{id:'F-01'},{id:'A-01'},{id:'F-02'}]}));
  const result=await handleRpcMessage({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'zaude_episode_review',arguments:{query:'f-',limit:1,offset:1}}});
  assert.deepEqual(JSON.parse(result.result.content[0].text),{ok:true,total:2,rows:[{id:'F-02'}]});
});
