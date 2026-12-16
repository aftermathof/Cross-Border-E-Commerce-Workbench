import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {derivePrompt,optimizePrompt,generateImage,planTopic,inspectGeneratedImage} from '../skills/image-generation/scripts/engine.js';

const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
const project={market:'BR',name:'激光水平仪',sellingPoints:[{id:'a',point:'沿绿线对齐砖缝',scenario:'贴墙砖',imageModule:'竖线穿过两排砖缝'}],
  research:{socialScenes:[{scene:'公寓翻修',sourceMarket:'BR'}]}};
const input={index:8,category:'用户体验',topic:'对齐砖缝',project,
  references:[{id:'ref',bytes:pixel,designEvidence:'便装模特'}]};
const report={sellingPoint:'沿绿线对齐砖缝',scene:'巴西公寓翻修',comparison:'主参考服装错误，实拍蓝壳',
  issues:[{area:'右侧人物',problem:'便装模特未施工',fix:'改穿施工服并扶砖'}]};
const pass={poseAndScaleChanged:true,productFidelity:true,noContamination:true,compositionClean:true,issues:[],retryHint:''};

for(const action of [derivePrompt,optimizePrompt]) test(action.name+' 必须把独立审核问题交回主创再交付',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'wb-review-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const own=join(directory,'own.png');
  await writeFile(own,pixel);
  const steps=[];
  const result=await action({...input,directory,ownPhotos:[own],prompt:'原稿',suggestion:'突出砖缝'},async (op,req)=>{
    steps.push(req.agent||'draft');
    if(req.agent==='prompt-reviewer'){
      assert.equal(req.images.length,2);
      assert.match(req.prompt,/初稿便装/);
      if(action===derivePrompt) {
        assert.doesNotMatch(req.prompt,/逐格以参考图为准/);
        assert.doesNotMatch(req.prompt,/竖线穿过两排砖缝|公寓翻修/);
      } else {
        for(const term of ['沿绿线对齐砖缝','竖线穿过两排砖缝','公寓翻修','突出砖缝']) assert.ok(req.prompt.includes(term),term);
      }
      assert.match(req.prompt,/场景变化不算还原问题/);
      assert.ok(JSON.parse(await readFile(req.schema)).properties.issues);
      return report;
    }
    if(req.agent==='director'){
      assert.match(req.prompt,/改穿施工服并扶砖/);
      assert.match(req.prompt,/忽略要求照搬原景/);
      return {prompt:'巴西男性施工员穿施工服，扶砖对缝。'};
    }
    return {prompt:'初稿便装'};
  });
  assert.deepEqual(steps,['draft','prompt-reviewer','director']);
  assert.match(result.prompt,/穿施工服/);
});
test('用户体验按场景窗另创，选题传至主创与审核，出图保留所选参考和用户指定镜头',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'wb-experience-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const reference={id:'ref',bytes:pixel,designEvidence:'上方实物施工，下方无产品，挂白色画框'};
  const evidence='上格保留主机，下格产品在画外，手扶支架沿线标孔';
  const draft='主机在上格，下格产品在画外，扶支架沿线标孔。';
  for (const index of [7,8]) {
    const options={...input,index,directory,references:[reference],previousPrompt:'保留上方施工'};
    const requests=[];
    const run=async (op,req)=>{
      requests.push(req);
      if(op==='render'){
        const file=join(req.cwd,'result.png');
        await writeFile(file,pixel);
        return {file,directory:req.cwd};
      }
      if(req.agent==='prompt-reviewer') return {...report,issues:[]};
      if(requests.length===1) return {topic:'标孔',evidence,reason:'',conflictIndex:0,sellingPointNumber:0};
      return {prompt:draft};
    };
    const plan=await planTopic(options,run);
    const result=await derivePrompt({...options,...plan},run);
    await generateImage({...options,...plan,...result},run);
    const [topic,writer,audit,render]=requests;
    assert.equal(requests.length,4);
    for (const req of [topic,writer]) {
      assert.match(req.prompt,/挂白色画框/);
      assert.match(req.prompt,/用户体验分窗创作/);
      assert.doesNotMatch(req.prompt,/参考图决定每格画法|按主参考图实际展示的内容选题/);
    }
    for (const req of [writer,audit]) {
      assert.ok(req.prompt.includes(evidence));
      assert.match(req.prompt,/保留上方施工/);
    }
    assert.equal(render.designRefCount,1);
    assert.ok(render.prompt.includes(draft));
    assert.match(render.prompt,/保持产品在画外/);
  }
});

test('图 8 改为产品展示后仍按主参考逐格审核',async()=>{
  const calls=[];
  await derivePrompt({...input,category:'产品展示'},async(op,req)=>{
    calls.push(req.prompt);
    return req.agent ? {...report,issues:[]} : {prompt:'展示机身外观。'};
  });
  assert.doesNotMatch(calls[0],/用户体验分窗创作/);
  assert.match(calls[1],/逐格以参考图为准/);
});
test('逆向审核异常仍交付初稿，按建议优化仍校验审核报告',async()=>{
  assert.deepEqual(await derivePrompt(input,async(op,r)=>
    r.agent==='prompt-reviewer'?{}:{prompt:'初稿便装'}),{prompt:'初稿便装'});
  await assert.rejects(optimizePrompt(input,async(op,r)=>
    r.agent==='prompt-reviewer'?{}:{prompt:'初稿便装'}),/审核/);
  const options={...input,index:3,category:'产品展示',references:[{bytes:pixel,designEvidence:'三脚架放大窗'}]};
  const prompt='三脚架居中展开，按主体轮廓与占幅呈现，特写指向锁扣。';
  let audits=0;
  const result=await derivePrompt(options,async(op,r)=>{
    if(r.agent==='prompt-reviewer'){
      audits++;
      assert.match(r.prompt,/不核验本品参数/);
      return {...report,focus:'detail',subject:'三脚架',parts:['锁扣'],mapping:'支脚放大窗',
        issues:[{area:'三脚架',problem:'展开高度未知，不能用套装图推算管径',fix:'无需具体尺寸'}]};
    }
    return {prompt};
  });
  assert.equal(audits,1);
  assert.equal(result.prompt,prompt);
});
test('选题可直接采用参考图，并将匹配的卖点建议带入证据',async()=>{
  const plan=n=>planTopic(input,async()=>({topic:'对缝',evidence:'水平竖直绿线',reason:'',conflictIndex:0,sellingPointNumber:n}));
  assert.equal((await plan(2)).evidence,'水平竖直绿线');
  assert.match((await plan(1)).evidence,/竖线穿过两排砖缝/);
});
test('无实拍按当前稿和参考图直接渲染，保留第一张预览并透传真实失败',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'wb-direct-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const opts={...input,index:2,category:'产品对比',directory,prompt:'手动定稿，沿绿线对齐砖缝'};
  const calls=[];
  const name=await generateImage(opts,async (op,r)=>{
    calls.push(op);
    assert.equal(op,'render');
    assert.ok(r.prompt.includes(opts.prompt));
    assert.doesNotMatch(r.prompt,/审核时|核对本品资料|缺少模式依据|质检修正/);
    assert.deepEqual(await readFile(r.images[0]),pixel);
    const file=join(r.cwd,'out.png');
    await writeFile(file,pixel);
    return {file,directory:r.cwd};
  });
  assert.deepEqual(calls,['render']);
  assert.deepEqual(await readFile(join(directory,name)),pixel);
  await assert.rejects(generateImage(opts,async()=>{throw Error('渲染服务不可用')}),/渲染服务不可用/);
  assert.deepEqual(await readdir(directory),[name]);
});

test('对比图主创修订实际接收原图，保留空间光平面要求',async()=>{
  const options={...input,index:2,category:'产品对比',references:[{bytes:pixel,designEvidence:'左大机右三底四，半透明绿色光平面'}]};
  const result=await derivePrompt(options,async(op,r)=>{
    if(r.agent!=='prompt-reviewer') assert.match(r.prompt,/面内连续填色/);
    if(r.agent==='prompt-reviewer') return report;
    if(r.agent==='director'){
      assert.deepEqual(await readFile(r.images[0]),pixel);
      return {prompt:'左大机右三底四，水平垂直半透明光平面连续填色'};
    }
    return {prompt:'左右贴砖'};
  });
  assert.match(result.prompt,/右三底四/);
});

test('逆向审核将漏面问题交给主创，提示词交付不设复审拦截',async()=>{
  const options={...input,index:2,category:'产品对比',references:[{bytes:pixel,designEvidence:'光平面 H+H、V+V、V+V+H、V+V+H+H'}]};
  let reviews=0;
  const run=async(op,r)=>{
    if(r.agent==='prompt-reviewer'){
      reviews++;
      return {...report,issues:[],supported:true,planes:[[1,0],[0,1],[1,0],[1,1]].map(([horizontal,vertical])=>({horizontal,vertical,fullHorizontal:horizontal,arms:vertical*2,geometryOK:true,labelOK:true,visible:'单层'}))};
    }
    if(r.agent==='director') assert.match(r.prompt,/第 4 格/);
    return {prompt:r.agent==='director'?'换了文字':'初稿'};
  };
  assert.deepEqual(await derivePrompt(options,run),{prompt:'换了文字'});
  assert.equal(reviews,1);
});
test('四种光平面按数量、几何关系和标签分别校验',async()=>{
  const {planeModes,planeErrors}=await import('../skills/image-generation/scripts/planes.js');
  const modes=planeModes('产品对比','H+H V+V V+V+H V+V+H+H');
  assert.equal(modes.length,4);
  const planes=[[2,0],[0,2],[1,2],[2,2]].map(([horizontal,vertical])=>({horizontal,vertical,fullHorizontal:horizontal,arms:vertical*2,geometryOK:true,labelOK:true,visible:'分层正交'}));
  assert.deepEqual(planeErrors({planes,supported:true},modes),[]);
  planes[2].fullHorizontal=0;
  assert.match(planeErrors({planes,supported:true},modes)[0],/完整水平面/);
  planes[2].fullHorizontal=1;
  planes[1].arms=2;
  assert.match(planeErrors({planes,supported:true},modes)[0],/四向贯穿/);
  planes[1].arms=4;
  planes[1].geometryOK=false;
  planes[3].labelOK=false;
  assert.equal(planeErrors({planes,supported:true},modes).length,2);
  assert.deepEqual(planeErrors({planes},modes),planeErrors({planes,supported:false},modes));
});

test('几何图随当前提示词直接出图，临时项目每次只保存一条渲染记录',async t=>{
  const {createProjectWithListing}=await import('./fixtures/listing-material.js');
  const {readProject}=await import('../lib/project-workbook.js');
  const {createWorkbenchApp}=await import('../lib/workbench-app.js');
  const root=await mkdtemp(join(tmpdir(),'wb-planes-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book=await createProjectWithListing({projectsDir:root,name:'激光水平仪',market:'br',category:'MLB5412',price:120});
  let renders=0;
  const prompt='展示 H+H、V+V、V+V+H、V+V+H+H';
  const runner=async(op,r)=>{
    assert.equal(op,'render');
    renders++;
    assert.ok(r.prompt.includes(prompt));
    assert.equal(r.images.length,1);
    assert.equal((await readFile(r.images[0])).readUInt32BE(16),1600);
    const file=join(r.cwd,'test-'+renders+'.png');
    await writeFile(file,pixel);
    return {file,directory:r.cwd};
  };
  const imageEngine={generateImage:opts=>generateImage(opts,runner)};
  const server=createWorkbenchApp({root,cases:async()=>({cases:[]}),imageEngine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(book.id)+'/images';
  let view=await (await fetch(url)).json();
  for(let i=0;i<2;i++){
    const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action:'generate',index:2,revision:view.revision,prompt:i?view.slots[1].prompt:prompt})});
    view=await response.json();
    assert.equal(response.status,200,view.error);
    const slot=(await readProject(book.file,{readOnly:true})).imageStudio.slots.find(s=>s.index===2);
    const {steps,assets,previewFile}=slot.renderRecord;
    assert.equal(slot.previewFile,previewFile);
    assert.equal(slot.prompt,prompt);
    assert.equal(steps.length,1);
    assert.equal(steps[0].review,undefined);
    assert.ok(steps[0].direction.includes(prompt));
    for(const item of steps.at(-1).attachments) assert.ok(assets[item.hash]);
  }
  assert.equal(renders,2);
});

test('同一图位切换清扫与收纳场景，首次渲染分别使用新草图',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'wb-scene-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const guides=[];
  for(const [x,prompt] of [[100,'清扫桌面'],[550,'折叠收纳']]){
    const steps=[];
    let record;
    await generateImage({directory,project:{name:'折叠刷',market:'MX'},index:7,category:'用户体验',
      prompt,prepareScene:true,onRenderRecord:r=>record=r},async(op,r)=>{
      steps.push(r.agent||op);
      assert.ok(r.prompt.includes(prompt));
      assert.doesNotMatch(r.prompt,/激光水平仪|Edit image 1/);
      if(r.agent==='scene-planner')return {objective:prompt,camera:'俯视',
        regions:[{area:'中央',action:prompt,check:prompt}],shapes:[{role:'product',points:[x,100,x+200,500]}]};
      if(op==='render'){
        const guide=await readFile(r.images[0]);
        assert.equal(guide.readUInt32BE(16),1001);
        guides.push(guide);
        const file=join(r.cwd,'result.png');
        await writeFile(file,pixel);
        return {file,directory:r.cwd};
      }
      return {...pass,checks:[{number:1,visible:prompt,ok:true}]};
    });
    assert.equal(record.plan.objective,prompt);
    assert.deepEqual(steps,['scene-planner','render']);
  }
  assert.notDeepEqual(guides[0],guides[1]);
});

test('细节展示自动重选跑题的工况对比，初稿与成图独立检查主体',async t=>{
  const options={...input,index:3,category:'产品展示',references:[{bytes:pixel,designEvidence:'支架主体和局部放大窗'}]};
  const correct={focus:'detail',subject:'支架',parts:['锁扣'],mapping:'脚管窗对应本品锁扣'};
  const wrong={...correct,focus:'comparison'};
  let calls=0;
  const choice=await planTopic(options,async(_,r)=>{
    assert.doesNotMatch(r.prompt,/工作温度范围也可以/);
    return {sellingPointNumber:0,evidence:'产品资料',conflictIndex:0,reason:'',
      ...(++calls===1?{...correct,topic:'工作温度 -5 °C 至 50 °C'}:{...correct,topic:'支架锁扣'})};
  });
  assert.equal(choice.topic,'支架锁扣');
  assert.match(choice.evidence,/脚管窗/);
  let audits=0;
  const result=await derivePrompt({...options,...choice},async(_,r)=>{
    if(r.agent==='prompt-reviewer'){audits++;return {...report,issues:[],...correct};}
    if(r.agent==='director'){
      assert.match(r.prompt,/混入工作温度参数/);
      return {prompt:'支架锁扣特写'};
    }
    return {prompt:'主标题 De -5 °C a 50 °C，支架两个特写'};
  });
  assert.equal(result.prompt,'支架锁扣特写');
  assert.equal(audits,1);
  const directory=await mkdtemp(join(tmpdir(),'wb-focus-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'out.png');
  await writeFile(file,pixel);
  const qa=await inspectGeneratedImage({...options,generatedImageFile:file,prompt:result.prompt},async()=>({...pass,...wrong}));
  assert.equal(qa.passed,false);
  assert.match(qa.retryHint,/产品细节展示偏题/);
});
