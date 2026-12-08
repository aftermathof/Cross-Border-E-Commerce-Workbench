import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { classifyReferences, derivePrompt, optimizePrompt, planTopic } from '../skills/image-generation/scripts/engine.js';
import { slotAssignment } from '../skills/image-generation/scripts/visual-topics.js';

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
const category = '产品对比';
const options = {project:{name:'样品',market:'BR',facts:[{field:'安装',value:'配三脚架及磁吸支架'}],sellingPoints:[{point:'两种固定方式',proof:'配三脚架及磁吸支架'}],userSpecifications:[{parameter:'高度',value:'80 cm'}]}, category,index:3,
  references:[{id:'r1',bytes:pixel}], priorSlots:[{index:1,topic:'光线可见度',prompt:'白天清楚可见'}]};

test('九个默认图位逐行读取 Skill 分镜，换类时只提供当前类别候选',async()=>{
  const categories=['主图','产品展示','产品展示','产品对比','产品对比','产品对比','用户体验','用户体验','用户体验'];
  const assignments=[];
  for (let index=1;index<=9;index++)
    assignments.push(await slotAssignment({index,category:categories[index-1]}));
  assert.ok(assignments.every((item,i)=>item.startsWith('当前图位分镜（第 '+(i+1)+' 张）')));
  await assert.rejects(slotAssignment({index:2,category:'主图'}),/第 1 张固定/);
  await assert.rejects(slotAssignment({index:1,category:'产品展示'}),/第 1 张固定/);
  assert.match(assignments[6],/场景/);
  assert.match(assignments[7],/人群|女性|儿童/);
  const changed=await slotAssignment({index:7,category:'产品对比'});
  assert.match(changed,/已改为「产品对比」/);
  assert.ok(!changed.includes(assignments[6].split('：')[1]));
});

test('分类短槽位绑定到真实附件，乱序仍能还原原图编号，读不到的图单独返回', async () => {
  const ids = ['505114407aa6679ee170fa873f5908c9','62cff4f0c2efeda8c65e42ffab9481d2'];
  const references = ids.map(id=>({id,bytes:pixel}));
  const rows = await classifyReferences({references}, async (op,req)=>{
    assert.equal(op,'analyze');
    assert.match(req.prompt,/A = reference-1\.png，B = reference-2\.png/);
    for (const id of ids) assert.ok(!req.prompt.includes(id));
    for (const image of req.images) assert.deepEqual(await readFile(image),pixel);
    assert.deepEqual(JSON.parse(await readFile(req.schema,'utf8')).properties.items.items.properties.category.enum,['display','compare','use']);
    return {items:[{slot:'B',category:'compare'},{slot:'A',category:'display'}]};
  });
  assert.deepEqual(rows,[{id:ids[0],category:'产品展示'},{id:ids[1],category}]);
  const updates = [];
  const mixed = await classifyReferences({references:[{id:'bad',bytes:Buffer.alloc(0)},references[0]],
    onProgress:event=>updates.push(event)}, async (op,req)=>{
    assert.equal(req.images.length,1);
    assert.match(req.prompt,/A = reference-2\.png/);
    assert.deepEqual(updates.at(-1),{phase:'analyzing',groupSize:1,loaded:1,failed:1,classified:0});
    return {items:[{slot:'A',category:'compare'}]};
  });
  assert.match(mixed.find(row=>row.id==='bad').readError,/图片为空/);
  assert.equal(mixed.find(row=>row.id===ids[0]).category,category);
  assert.deepEqual(updates.filter(event=>event.phase==='reading').map(event=>[event.loaded,event.failed]),[[0,0],[0,1],[1,1]]);
  assert.equal(updates.at(-1).classified,1);
});

test('仅单图复核错类、重复和漏答的槽位，忽略陌生编号，仍未得到类别可继续其余原图', async () => {
  const references = ['1','2','3','4','5'].map(id=>({id,bytes:pixel}));
  const calls = [];
  const rows=await classifyReferences({references},async(op,req)=>{
    const files=req.images.map(file=>file.match(/reference-(\d+)\.png$/)[1]);
    calls.push(files);
    if(files.length>1) return {items:[{slot:'A',category:'display'},{slot:'B',category:'use'},
      {slot:'B',category:'compare'},{slot:'C',category:'X'},{slot:'foreign',category:'use'}]};
    if(files[0]==='5') return {items:[{slot:'A',category:'use'}]};
    assert.deepEqual(JSON.parse(await readFile(req.schema,'utf8')).required,['category']);
    return {category:files[0]==='4' ? 'unknown' : 'compare'};
  });
  assert.deepEqual(calls,[['1','2','3','4'],['2'],['3'],['4'],['5']]);
  assert.deepEqual(rows.map(r=>r.category),['产品展示',category,category,undefined,'用户体验']);
  assert.match(rows[3].classificationError,/单独复核/);
});

test('非 JSON 和未证明读图可单图复核；模型服务中断会带上已判定的分类', async () => {
  const references=['r1','r2'].map(id=>({id,bytes:pixel}));
  const malformed=Object.assign(Error('视觉模型未返回有效的 JSON 结果。'),{code:'IMAGE_ANALYSIS_FORMAT'});
  const unread=Object.assign(Error('视觉模型未逐张读取原图。'),{code:'IMAGE_ANALYSIS_UNREAD'});
  let n=0;
  const rows=await classifyReferences({references},async()=>{
    n++;
    if(n===1) throw Error('已切换至 Codex',{cause:malformed});
    if(n===2) throw unread;
    return {category:'compare'};
  });
  assert.equal(n,3);
  assert.match(rows[0].classificationError,/逐张读取/);
  assert.deepEqual(rows[1],{id:'r2',category});
  const denied=Object.assign(Error('需要登录'),{code:'AGY_AUTH'});
  await assert.rejects(classifyReferences({references},async(op,req)=>{
    if(req.images.length===2) return {items:[{slot:'B',category:'contrast'},{slot:'A',category:'compare'}]};
    throw denied;
  }),error=>error===denied && error.partialClassifications.length===1 && error.partialClassifications[0].id==='r1');
});

test('明确临时故障仅重试本次模型调用一次', async () => {
  let attempts=0;
  const transient=Object.assign(Error('临时连接失败'),{code:'CODEX_TRANSIENT'});
  await assert.rejects(classifyReferences({references:[{id:'r',bytes:pixel}]},async()=>{
    attempts++;
    throw transient;
  }),error=>error===transient);
  assert.equal(attempts,2);
});

test('维度规划核对本品证据、同类历史及改词，缺证或非法冲突编号不能放行', async () => {
  const proposed = {topic:'安装方式',evidence:'配三脚架及磁吸支架',conflictIndex:0,reason:''};
  const input = {...options,references:[{designEvidence:'双分栏'}],prompt:'换成安装方式对比'};
  const result = await planTopic(input,async (op,req)=>{
    assert.equal(op,'analyze');
    for (const term of ['配三脚架及磁吸支架','白天清楚可见','换成安装方式对比','两种固定方式','80 cm']) assert.ok(req.prompt.includes(term));
    assert.match(req.prompt,/双分栏/);
    return proposed;
  });
  assert.deepEqual(result,proposed);
  await assert.rejects(planTopic(input,async()=>({...proposed,evidence:''})),/依据|证据/);
  await assert.rejects(planTopic(input,async()=>({...proposed,conflictIndex:8})),/图位/);
});

test('参考图按四张分批反推，优化建议作用于中文稿', async () => {
  const references = Array.from({length:5},(_,i)=>({id:'r'+i,bytes:pixel,source:i<2?'品类库':'当前竞品'}));
  const draft = {prompt:'支架靠左，保留右侧空间'};
  let count = 0;
  const result = await derivePrompt({...options,project:{...options.project,market:'MX'},references,
    previousPrompt:'支架放在正中央',suggestion:'改在左侧'},async (op,req)=>{
    assert.equal(op,'analyze');
    if (req.images.length) {
      assert.equal(req.images.length,count?1:4);
      assert.match(req.prompt,/借构图/u);
      return {observations:req.images.map(()=>({number:++count,evidence:'设计记录'+count}))};
    }
    assert.match(req.prompt,/两种固定方式/u);
    assert.match(req.prompt,/80 cm/u);
    assert.equal(count,5);
    for (let i=1;i<=count;i++) assert.ok(req.prompt.includes('设计记录'+i));
    assert.match(req.prompt,/"source":"品类库"/u);
    assert.match(req.prompt,/"source":"当前竞品"/u);
    assert.match(req.prompt,/支架放在正中央/u);
    assert.match(req.prompt,/改在左侧/u);
    assert.match(req.prompt.split('\n').at(-1), /当前为副图：禁止新增 Logo/u);
    assert.match(req.prompt,/"language":"墨西哥西班牙语"/u);
    return draft;
  });
  assert.equal(count,5);
  assert.deepEqual(result,draft);
});

test('图 2 重新选题时区分旧稿、当前卖点与参考图画法', async () => {
  const project = {name:'激光水平仪',market:'BR',sellingPoints:[{point:'沿水平线排齐砖沿，沿竖线对齐砖缝',proof:'16 条水平和垂直绿线'}]};
  const result = await planTopic({project,index:2,category:'产品展示',reusingDraft:true,
    prompt:'放大三脚架摇柄',references:[{designEvidence:'参考图用箭头放大手柄'}]},async (operation,{prompt})=>{
    assert.equal(operation,'analyze');
    for (const phrase of ['沿竖线对齐砖缝','参考图用箭头放大手柄','上次保存的稿件','拿掉它，买家会漏掉哪条必要信息'])
      assert.ok(prompt.includes(phrase),phrase);
    assert.doesNotMatch(prompt,/在整机上标出一个关键位置，放大相同部位/);
    return {topic:'贴砖对缝',evidence:project.sellingPoints[0].proof,conflictIndex:0,reason:''};
  });
  assert.equal(result.topic,'贴砖对缝');
});

test('重组复用逐图记录，只读取缺少分析的原图并保持勾选顺序',async()=>{
  const references=[{id:'old',designEvidence:'原图观察'},{id:'new',bytes:pixel}];
  const saved=[];
  const draft=await derivePrompt({...options,references,saveDesigns:rows=>saved.push(...rows)},async(op,req)=>{
    if(req.images.length) {
      assert.equal(req.images.length,1);
      return {observations:[{number:2,evidence:'新图观察'}]};
    }
    assert.ok(req.prompt.indexOf('原图观察')<req.prompt.indexOf('新图观察'));
    return {prompt:JSON.stringify({prompt:'组合新旧参考图'})};
  });
  assert.deepEqual(saved,[{ref:references[1],evidence:'新图观察'}]);
  assert.equal(draft.prompt,'组合新旧参考图');
});

test('优化中文提示词保留指定画面文案', async () => {
  const input = {...options,references:[],project:{...options.project,market:'MX'},prompt:'支架靠左。铭牌印“A-12”。',suggestion:'改为俯拍'};
  const draft = {prompt:'俯拍支架，保持左侧位置和铭牌“A-12”。'};
  const revised = await optimizePrompt(input,async (_op,{prompt:request})=>{
    assert.ok(request.includes(input.prompt.replaceAll('"','\\"')));
    assert.ok(request.includes(input.suggestion));
    assert.match(request.split('\n').at(-1), /当前为副图：禁止新增 Logo/u);
    return draft;
  });
  assert.deepEqual(revised,draft);
  await assert.rejects(optimizePrompt(input,async()=>({prompt:''})),/中文优化稿/u);
});

test('主图反推最终写稿与优化都携带最新整套上传图，包括单独 Logo 和套装清单',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'workbench-kit-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const ownPhotos = ['main.png','logo.png','kit.png'].map(name=>join(dir,name));
  await Promise.all(ownPhotos.map(file=>writeFile(file,pixel)));
  const input = {...options,index:1,category:'主图',references:[{id:'r1',designEvidence:'参考构图'}],
    directory:dir,ownPhotos,previousPrompt:'只放三脚架',prompt:'只放三脚架',suggestion:'展示随附件'};
  const draft = {prompt:'主机居中，其余配件按当前清单分组摆放。'};
  async function inspect(op,{images,prompt}) {
    assert.equal(op,'analyze');
    assert.deepEqual(images.map(file=>basename(file)),['own-product-1.png','own-product-2.png','own-product-3.png']);
    assert.match(prompt,/套装清单/);
    assert.deepEqual(await readFile(images[2]),pixel);
    return draft;
  }
  assert.deepEqual(await derivePrompt(input,inspect),draft);
  assert.deepEqual(await optimizePrompt(input,inspect),draft);
});
