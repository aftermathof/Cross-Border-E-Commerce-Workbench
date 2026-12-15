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
      for(const term of ['初稿便装','沿绿线对齐砖缝','竖线穿过两排砖缝','公寓翻修','突出砖缝']) assert.ok(req.prompt.includes(term),term);
      assert.ok(JSON.parse(await readFile(req.schema)).properties.issues);
      return report;
    }
    if(req.agent==='director'){
      assert.match(req.prompt,/改穿施工服并扶砖/);
      return {prompt:'巴西男性施工员穿施工服，扶砖对缝。'};
    }
    return {prompt:'初稿便装'};
  });
  assert.deepEqual(steps,['draft','prompt-reviewer','director']);
  assert.match(result.prompt,/穿施工服/);
});
test('缺失审核报告仍报错，未知参数意见不阻断提示词交付',async()=>{
  await assert.rejects(derivePrompt(input,async(op,r)=>
    r.agent==='prompt-reviewer'?{}:{prompt:'初稿便装'}),/审核/);
  const options={...input,index:3,category:'产品展示',references:[{bytes:pixel,designEvidence:'三脚架放大窗'}]};
  const prompt='三脚架居中展开，按主体轮廓与占幅呈现，特写指向锁扣。';
  let audits=0;
  const result=await derivePrompt(options,async(op,r)=>{
    if(r.agent==='prompt-reviewer'){
      audits++;
      assert.match(r.prompt,/只审核视觉还原程度/);
      return {...report,focus:'detail',subject:'三脚架',parts:['锁扣'],mapping:'支脚放大窗',
        issues:[{area:'三脚架',problem:'展开高度未知，不能用套装图推算管径',fix:'无需具体尺寸'}]};
    }
    return {prompt};
  });
  assert.equal(audits,2);
  assert.equal(result.prompt,prompt);
});
test('选题只接受已入选的卖点编号，并将图示建议带入证据',async()=>{
  const plan=n=>planTopic(input,async()=>({topic:'对缝',evidence:'水平竖直绿线',reason:'',conflictIndex:0,sellingPointNumber:n}));
  await assert.rejects(plan(2),/卖点/);
  assert.match((await plan(1)).evidence,/竖线穿过两排砖缝/);
});
test('无实拍也检查成图和参考图，复拍经主创改词后复审，审核异常不能静默通过',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'wb-qa-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let n=0,reviewed=0,final;
  const runner=async (op,r)=>{
    if(op==='render'){
      const file=join(r.cwd,'out'+(++n)+'.png');
      if(n===2)assert.match(r.prompt,/穿施工服扶砖/);
      await writeFile(file,pixel);
      return {file,directory:r.cwd};
    }
    if(r.agent==='director'){
      assert.match(r.prompt,/缺少施工动作/);
      return {prompt:'让工人穿施工服扶砖'};
    }
    assert.equal(r.agent,'image-reviewer');
    assert.match(r.prompt,/沿绿线对齐砖缝/);
    assert.equal(r.images.length,2);
    if(++reviewed>2)throw Error('审核中断');
    return reviewed===1?{...pass,compositionClean:false,issues:['缺少施工动作'],retryHint:'补扶砖动作'}:pass;
  };
  const opts={...input,directory,prompt:'原稿',onQa:r=>{final=r}};
  await generateImage(opts,runner);
  assert.equal(reviewed,2);
  assert.equal(final.executionPrompt,'让工人穿施工服扶砖');
  await assert.rejects(generateImage(opts,runner),/审核中断/);
  assert.equal((await readdir(directory)).length,1);
});

test('对比图主创修订实际接收原图，保留空间光平面要求',async()=>{
  const options={...input,index:2,category:'产品对比',references:[{bytes:pixel,designEvidence:'左大机右三底四，半透明绿色光平面'}]};
  const result=await derivePrompt(options,async(op,r)=>{
    assert.match(r.prompt,/面内连续填色/);
    if(r.agent==='prompt-reviewer') return report;
    if(r.agent==='director'){
      assert.deepEqual(await readFile(r.images[0]),pixel);
      return {prompt:'左大机右三底四，水平垂直半透明光平面连续填色'};
    }
    return {prompt:'左右贴砖'};
  });
  assert.match(result.prompt,/右三底四/);
});

test('主创只改字仍漏面，复审即使无问题也要拒绝',async()=>{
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
  await assert.rejects(derivePrompt(options,run),/复审仍有问题.*第 3 格/);
  assert.equal(reviews,2);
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

test('几何图与待改图按顺序入模，修订记录从临时项目读回',async t=>{
  const {createProjectWithListing}=await import('./fixtures/listing-material.js');
  const {readProject}=await import('../lib/project-workbook.js');
  const {createWorkbenchApp}=await import('../lib/workbench-app.js');
  const root=await mkdtemp(join(tmpdir(),'wb-planes-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book=await createProjectWithListing({projectsDir:root,name:'激光水平仪',market:'br',category:'MLB5412',price:120});
  let renders=0;
  const prompt='展示 H+H、V+V、V+V+H、V+V+H+H';
  const runner=async(op,r)=>{
    if(op==='render'){
      renders++;
      const guide=await readFile(r.images.at(-1));
      assert.equal(guide.readUInt32BE(16),1600);
      if(renders===2) assert.deepEqual(await readFile(r.images[0]),pixel);
      else assert.equal(r.images.length,1);
      const file=join(r.cwd,'test-'+renders+'.png');
      await writeFile(file,pixel);
      return {file,directory:r.cwd};
    }
    if(r.agent==='scene-planner') return {objective:'组合',camera:'轴测',regions:[{area:'底部',action:'组合',check:'四格'}],shapes:[]};
    if(r.agent==='director')return {prompt:prompt+'，修复竖面'};
    assert.equal((await readFile(r.images.at(-1))).readUInt32BE(16),1600);
    return {...pass,checks:[{number:1,visible:'四格',ok:true}],supported:true,planes:[[2,0],[0,2],[1,2],[2,2]].map(([h,v])=>({
      horizontal:h,vertical:v,arms:renders===1?2:v*2,fullHorizontal:h,geometryOK:true,labelOK:true,visible:'检测截面'}))};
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
    assert.equal(steps.length,i?1:2);
    assert.doesNotMatch(steps[0].direction,/Edit image 1/);
    if(!i) assert.match(steps.at(-1).direction,/Edit image 1/);
    assert.ok(steps.at(-1).review.passed);
    for(const item of steps.at(-1).attachments) assert.ok(assets[item.hash]);
  }
  assert.equal(renders,3);
});

test('同一图位切换清扫与收纳场景，首次渲染分别使用新草图',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'wb-scene-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const guides=[];
  for(const [x,prompt] of [[100,'清扫桌面'],[550,'折叠收纳']]){
    const steps=[];
    let qa;
    await generateImage({directory,project:{name:'折叠刷',market:'MX'},index:7,category:'用户体验',
      prompt,prepareScene:true,onQa:r=>qa=r},async(op,r)=>{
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
    assert.equal(qa.record.plan.objective,prompt);
    assert.deepEqual(steps,['scene-planner','render','image-reviewer']);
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
  assert.equal(audits,2);
  const directory=await mkdtemp(join(tmpdir(),'wb-focus-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'out.png');
  await writeFile(file,pixel);
  const qa=await inspectGeneratedImage({...options,generatedImageFile:file,prompt:result.prompt},async()=>({...pass,...wrong}));
  assert.equal(qa.passed,false);
  assert.match(qa.retryHint,/产品细节展示偏题/);
});
