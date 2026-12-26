import test from 'node:test';
import assert from 'node:assert/strict';
import { binItems, binDetail } from '../src/bin-view.js';
import project from '../electron/project.cjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('type filters combine with both sort directions without changing project order', () => {
  const a = { name:'clip10', kind:'video', sizeBytes:4, mtimeMs:1, width:1920, height:1080 };
  const b = { name:'clip2', kind:'video', sizeBytes:8, mtimeMs:2, width:1280, height:720 };
  const c = { name:'song', kind:'audio' };
  const d = { name:'still', kind:'image' };
  const media = Object.freeze([a,c,b,d]);
  for (const [field, first] of [['name',b],['sizeBytes',a],['mtimeMs',a],['pixels',b]]) {
    const asc = binItems(media,'video',field+':asc');
    assert.equal(asc[0],first);
    assert.deepEqual(binItems(media,'video',field+':desc'),asc.reverse());
  }
  for(const direction of ['asc','desc']) {
    assert.deepEqual(binItems(media,'all','sizeBytes:'+direction).slice(2),[c,d]);
  }
  assert.deepEqual(binItems(media,'audio','name:asc'),[c]);
  assert.deepEqual(binItems(media,'image','name:asc'),[d]);
  assert.deepEqual(binItems([c],'video','name:asc'),[]);
  assert.equal(binDetail(a,'pixels:desc'),'1920 × 1080');
  assert.equal(binDetail(c,'sizeBytes:asc'),'—');
});

test('folder imports capture file metadata and still images', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'zaude-bin-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  for(const ext of ['PNG','jpeg','webp','jpg','wav','mov']) await fs.writeFile(path.join(dir,'sample.'+ext),'abc');
  const {media} = await project.scanFolder(dir,async()=>null);
  assert.equal(media.length,6);
  assert.equal(media.filter(m=>m.kind==='image' && m.duration===5).length,4);
  assert.ok(media.every(m=>m.sizeBytes===3 && m.mtimeMs>0));
});
