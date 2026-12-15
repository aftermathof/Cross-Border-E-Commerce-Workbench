import { createProjectWithListing } from './fixtures/listing-material.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchApp } from '../lib/workbench-app.js';

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');

test('前面的图位未确认也可以出后面的图，图位之间不再串行', async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-parallel-slots-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProjectWithListing({projectsDir:root,name:'并行',market:'br',category:'MLB5412',price:120});
  let renders = 0;
  const imageEngine = {
    async generateImage({directory,onQa,index}) {
      if(index===2) onQa({passed:true,retried:true,executionPrompt:'复拍后的实际提示词'});
      await writeFile(join(directory,'render-'+(++renders)+'.png'),pixel);
      return 'render-'+renders+'.png';
    }
  };
  const server = createWorkbenchApp({root,cases:async()=>({cases:[]}),imageEngine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url = 'http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(book.id)+'/images';
  let view = await (await fetch(url)).json();
  async function action(action,data={}) {
    const response = await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action,revision:view.revision,...data})});
    const body = await response.json();
    assert.equal(response.status,200,JSON.stringify(body));
    view = body;
  }
  await action('generate',{index:3,prompt:'第三张先出'});
  assert.ok(view.slots[2].preview);
  assert.equal(view.slots[1].confirmed,false);
  await action('generate',{index:2,prompt:'第二张后出'});
  assert.ok(view.slots[1].preview);
  assert.equal(view.slots[1].prompt,'复拍后的实际提示词');
  assert.equal(renders,2);
  // 后一张先确认，前一张仍可继续调整
  await action('confirm',{index:2});
  assert.equal(view.slots[1].confirmed,true);
  const reloaded=await (await fetch(url)).json();
  assert.equal(reloaded.slots[1].prompt,'复拍后的实际提示词');
  assert.equal(view.slots[0].confirmed,false);
});
