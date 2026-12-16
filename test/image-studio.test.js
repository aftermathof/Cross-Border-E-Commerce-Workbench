import { createProjectWithListing } from './fixtures/listing-material.js';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { access, copyFile, readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as generation from '../skills/image-generation/scripts/engine.js';
import JSZip from 'jszip';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { createProject, commitProject, readProject, readStudioImage } from '../lib/project-workbook.js';
import { runCaseAction } from '../lib/case-library.js';
import { execute } from '../skills/mercado-workbench/scripts/run.js';

const reviewPass = {sellingPoint:'与选题一致',scene:'符合项目',comparison:'已核对参考图',issues:[]};
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
const productPhoto = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNkYGhgYGBgYgADAAWqAITDD4JjAAAAAElFTkSuQmCC','base64');

test('自由创作从第十张开始，不用参考图即可扩写、按建议优化、确认生成和入库', {
  skip:process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-free-image-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProjectWithListing({projectsDir:root,name:'自由创作验收',market:'br',category:'MLB5412',price:120});
  const cases = (action,data)=>runCaseAction(action,data,{casesDir:join(root,'案例')});
  const requests = [];
  const run = async (op,{prompt,images,cwd})=>{
    requests.push({op,prompt,images});
    if (op==='analyze') return {prompt:requests.length===1 ? '清晨露台，背景绿植，柔光。' : '黄昏露台，背景绿植，右侧留白。'};
    const file = join(cwd,'preview.png');
    await writeFile(file,productPhoto);
    return {file,directory:cwd};
  };
  const imageEngine = Object.fromEntries(['derivePrompt','optimizePrompt','generateImage']
    .map(method=>[method,options=>generation[method](options,run)]));
  const server = createWorkbenchApp({root,cases,imageEngine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser = await launchEgoTestBrowser();
  t.after(()=>browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  const button = name=>page.getByRole('button',{name,exact:true});
  const field = key=>page.locator('[data-draft-key="'+key+'"]');
  await page.goto('http://127.0.0.1:'+server.address().port+'/#images/'+encodeURIComponent(book.id));
  await button('第 9 张').click();
  assert.ok(await button('生成提示词').isDisabled());
  await button('更多').click();
  await page.getByText('第 10 张 · 自由创作').waitFor();
  assert.equal(await page.locator('.slot-ref-picker, [data-ref-pick="10"]').count(),0);
  assert.ok(await button('优化提示词').isDisabled());
  assert.equal(await page.locator('.image-editor textarea').count(),1);
  await field('prompt').fill('清晨露台');
  await button('优化提示词').click();
  await field('suggestion').waitFor();
  assert.equal(await field('prompt').inputValue(),'清晨露台，背景绿植，柔光。');
  await field('prompt').fill('黄昏露台，背景绿植。');
  await field('suggestion').fill('右侧留白');
  assert.ok(await button('确认提示词并生成图片').isDisabled());
  await button('按建议优化提示词').click();
  await page.waitForFunction(()=>document.querySelector('[data-draft-key="prompt"]')?.value==='黄昏露台，背景绿植，右侧留白。');
  assert.deepEqual(requests.map(item=>item.op),['analyze','analyze']);
  await field('prompt').fill('黄昏露台，背景绿植，右侧留白，逆光。');
  await button('确认提示词并生成图片').click();
  await button('确认这张图').click();
  await button('第 10 张成品图入库').click();
  await button('确认入库').click();
  await button('第 10 张成品图出库').waitFor();
  assert.deepEqual(requests.map(item=>item.images),[[],[],[]]);
  assert.match(requests[0].prompt,/清晨露台/);
  assert.match(requests[1].prompt,/黄昏露台，背景绿植。.*右侧留白/);
  assert.match(requests[2].prompt,/黄昏露台，背景绿植，右侧留白，逆光。/);
  await button('更多').click();
  await page.getByText('第 11 张 · 自由创作').waitFor();
  assert.equal(await field('prompt').inputValue(),'');
  await field('prompt').fill('雪地');
  await page.reload();
  await page.getByText('第 11 张 · 自由创作').waitFor();
  assert.equal(await field('prompt').inputValue(),'雪地');
  await button('第 10 张 ✓').click();
  await button('第 10 张成品图出库').waitFor();
  assert.equal(await field('prompt').inputValue(),'黄昏露台，背景绿植，右侧留白，逆光。');
  const saved = await readProject(book.file,{readOnly:true});
  assert.equal(saved.imageStudio.slots.length,11);
  assert.equal(saved.imageStudio.slots[9].confirmedPrompt,'黄昏露台，背景绿植，右侧留白，逆光。');
  await button('提前结束生图').click();
  await button('恢复生图').waitFor();
  assert.ok(await button('更多').isDisabled());
  const download = page.waitForEvent('download');
  await button('打包下载图片 ZIP').click();
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()));
  assert.deepEqual(Object.keys(zip.files),['10-产品展示.png']);
  assert.deepEqual(await zip.file('10-产品展示.png').async('nodebuffer'),productPhoto);
  await button('恢复生图').click();
  await button('删除第 10 张').click();
  await button('取消').click();
  assert.equal(await button('第 10 张 ✓').count(),1);
  await button('删除第 10 张').click();
  await button('确认删除').click();
  await button('第 10 张 ✓').waitFor({state:'detached'});
  assert.equal(await button('删除第 9 张').count(),0);
  await page.reload();
  await button('第 10 张').click();
  assert.equal(await field('prompt').inputValue(),'雪地');
  await button('更多').click();
  await page.getByText('第 11 张 · 自由创作').waitFor();
  const after = await readProject(book.file,{readOnly:true});
  assert.deepEqual(after.imageStudio.slots.slice(9).map(slot=>slot.index),[11,12]);
  for (const n of [11,10]) {
    await button('删除第 '+n+' 张').click();
    await button('确认删除').click();
    await button('第 '+n+' 张').waitFor({state:'detached'});
  }
  await button('更多').click();
  await page.getByText('第 10 张 · 自由创作').waitFor();
  assert.equal(await field('prompt').inputValue(),'');
  await page.reload();
  await page.getByText('第 10 张 · 自由创作').waitFor();
  assert.equal(await button('第 11 张').count(),0);
  const {cases: archivedCases} = await cases('list',{market:'br',categoryId:book.project.categoryId});
  assert.ok(archivedCases.some(item=>item.archivedImages?.some(image=>image.position===10)));
  assert.deepEqual(errors,[]);
});

test('从生图页面选美客多和 Amazon 参考、优化出图并入库，刷新读回最新确认稿', {
  skip:process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-image-flow-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProjectWithListing({projectsDir:root,name:'生图验收',market:'br',category:'MLB5412',price:120});
  const mercadoCover = 'https://http2.mlstatic.com/cover.png';
  const amazonCover = 'https://m.media-amazon.com/images/I/cover.jpg';
  const amazonGallery = 'https://m.media-amazon.com/images/I/gallery.jpg';
  const amazonUrl = 'https://www.amazon.com/dp/B012345678';
  const listings = [
    {id:'mercado',batch:book.project.batch,站点:'br',平台:'美客多',商品ID:'MLB1234567890',标题:'美客多参考',
      链接:'https://produto.mercadolivre.com.br/MLB-1234567890-exemplo',主图及轮播图:[mercadoCover]},
    {id:'amazon',batch:book.project.batch,站点:'US',平台:'Amazon',ASIN:'B012345678',标题:'Amazon 参考',
      链接:amazonUrl,主图及轮播图:[amazonCover,amazonGallery,'https://m.media-amazon.com/images/I/gallery._AC_US100_.jpg',
        'https://m.media-amazon.com/images/I/poster.jpg'],
      视频封面:['https://m.media-amazon.com/images/I/poster.jpg'],
      详情图:['https://m.media-amazon.com/images/I/detail.jpg'],
      价格:30,币种:'USD',价格核对状态:'已核实',价格依据:'Amazon 官网',价格证据位置:amazonUrl}
  ];
  await commitProject(book.file,{expectedRevision:book.revision,append:{官网竞品:listings}});
  const focus = '仅借次图底部留白';
  let renders = 0;
  const cases = (action,data)=>runCaseAction(action,data,{casesDir:join(root,'案例')});
  const imageEngine = {
    async classifyReferences({references}) {
      assert.deepEqual(references.map(ref=>ref.url),[amazonGallery]);
      return references.map(ref=>({id:ref.id,category:'产品展示'}));
    },
    async readReferenceImage(url) {
      assert.equal(url,amazonCover);
      return pixel;
    },
    async planTopic() { return {topic:'',evidence:'',conflictIndex:0,reason:'资料不足，未核实参考图中的模式'}; },
    async derivePrompt({references,secondaryRefFocus}) {
      assert.deepEqual(references.map(ref=>ref.url),[mercadoCover,amazonCover]);
      assert.equal(secondaryRefFocus,focus);
      return {prompt:'白底拍摄套装'};
    },
    async optimizePrompt({prompt,suggestion}) {
      assert.equal(prompt,'白底拍摄套装');
      assert.equal(suggestion,'增加底部留白');
      return {prompt:'白底拍摄套装，底部留白'};
    },
    async generateImage({directory}) {
      await writeFile(join(directory,'preview.png'),++renders===1 ? pixel : productPhoto);
      return 'preview.png';
    }
  };
  const server = createWorkbenchApp({root,cases,imageEngine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser = await launchEgoTestBrowser();
  t.after(()=>browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.noticeTitles = [];
    window.Notification = class {
      static permission = 'default';
      static async requestPermission() { return this.permission = 'granted'; }
      constructor(title) { window.noticeTitles.push(title); }
    };
    document.hasFocus = () => false;
  });
  await page.route('https://http2.mlstatic.com/**',route=>route.fulfill({contentType:'image/png',body:pixel}));
  await page.route('https://m.media-amazon.com/**',route=>route.fulfill({contentType:'image/png',body:pixel}));
  const origin = 'http://127.0.0.1:'+server.address().port;
  await page.goto(origin+'/#images/'+encodeURIComponent(book.id));
  const button = name=>page.getByRole('button',{name,exact:true});
  const field = key=>page.locator('[data-draft-key="'+key+'"]');
  await button('桌面提醒').click();
  await page.waitForFunction(()=>window.noticeTitles.includes('工作台桌面提醒已开启'));
  await page.getByText('参考图片（3）',{exact:true}).waitFor();
  await button('去上方选择参考图').click();
  const refCard = url=>page.locator('.image-ref').filter({has:page.locator('img[src="'+url+'"]')});
  await refCard(mercadoCover).getByRole('button',{name:'选用',exact:true}).click();
  await refCard(amazonCover).getByRole('button',{name:'选用',exact:true}).click();
  await page.getByLabel('具体参考次图的点').fill(focus);
  await button('生成提示词').click();
  await page.waitForFunction(()=>document.querySelector('[data-draft-key="prompt"]')?.value==='白底拍摄套装');
  const pane = page.getByRole('heading',{name:'生成图片',exact:true}).locator('xpath=ancestor::section[1]');
  assert.equal(await pane.getByRole('status').textContent(),'');
  await field('suggestion').fill('增加底部留白');
  await button('按建议优化提示词').click();
  await page.waitForFunction(()=>document.querySelector('[data-draft-key="prompt"]')?.value==='白底拍摄套装，底部留白');
  for (const version of [1,2]) {
    if (version===2) await field('prompt').fill('更新版：镜头拉远');
    await button('确认提示词并生成图片').click();
    await button('确认这张图').click();
    await button('第 1 张成品图入库').click();
    await button('确认入库').click();
    await button('第 1 张成品图出库').waitFor();
  }
  assert.deepEqual(await page.evaluate(()=>window.noticeTitles), [
    '工作台桌面提醒已开启','提示词已生成','提示词已优化','图片预览已生成','图片预览已生成'
  ]);
  await page.reload();
  await button('第 1 张 ✓').click();
  await button('第 1 张成品图出库').waitFor();
  assert.equal(await field('prompt').inputValue(),'更新版：镜头拉远');
  const scope = {market:'br',categoryId:book.project.categoryId};
  const [record] = (await cases('list',scope)).cases;
  assert.equal(record.archivedImages.length,1);
  const [image] = record.archivedImages;
  const result = await cases('readCaseImage',{market:'br',categoryId:book.project.categoryId,caseId:record.id,imageKey:image.key});
  assert.deepEqual(Buffer.from(result.data,'base64'),productPhoto);
  await button('去上方选择参考图').click();
  await refCard(amazonCover).getByRole('button',{name:/入库/u}).click();
  await button('确认入库').click();
  await refCard(amazonCover).getByRole('button',{name:/出库/u}).waitFor();
  const stored = (await cases('list',scope)).cases.find(item=>item.id==='amazon-us:B012345678');
  assert.equal(stored.price,30);
  assert.equal(stored.priceCurrency,'USD');
  assert.equal(stored.archivedImages[0].source,amazonCover);
  await refCard(amazonCover).getByRole('button',{name:/出库/u}).click();
  await button('确认出库').click();
  await refCard(amazonCover).getByRole('button',{name:/入库/u}).waitFor();
  assert.equal((await cases('list',scope)).cases.some(item=>item.id===stored.id),false);
  await page.getByRole('link',{name:'切换项目'}).click();
  const card = page.locator('.history-card').filter({has:page.getByTitle(book.id,{exact:true})});
  await card.getByText('已确认 1 / 9 张',{exact:true}).waitFor();
});

test('第 1 张生成期间第 3 张能选参考并先出图，乱序保存后两张均可读回', {
  skip:process.env.WORKBENCH_EGO_TEST !== '1'
}, async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-concurrent-slots-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProjectWithListing({projectsDir:root,name:'并行图位',market:'br',category:'MLB5412',price:120});
  const url = 'https://http2.mlstatic.com/example.png';
  await commitProject(book.file,{expectedRevision:book.revision,append:{官网竞品:[{
    id:'rival',平台:'美客多',商品ID:'MLB1234567890',标题:'Camera',主图及轮播图:[url]
  }]}});
  const gate = Promise.withResolvers();
  const imageEngine = {async generateImage({directory,index,references}) {
    if (index===1) await gate.promise;
    else assert.deepEqual(references.map(ref=>ref.url),[url]);
    await writeFile(join(directory,'result.png'),index===1 ? pixel : productPhoto);
    return 'result.png';
  }};
  const server = createWorkbenchApp({root,imageEngine,cases:async()=>({cases:[]})}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser = await launchEgoTestBrowser();
  t.after(()=>browser.close());
  const page = await browser.newPage();
  await page.route(url,route=>route.fulfill({contentType:'image/png',body:pixel}));
  await page.goto('http://127.0.0.1:'+server.address().port+'/#images/'+encodeURIComponent(book.id));
  const field = page.locator('[data-draft-key="prompt"]');
  const generate = page.locator('[data-focus="generate"]');
  try {
    await field.fill('第一个任务');
    const accepted = page.waitForResponse(r=>r.url().endsWith('/images') && r.status()===202);
    await generate.click();
    await accepted;
    await page.locator('.image-slots button').nth(2).click();
    await page.locator('[data-focus="goto-refs"]').click();
    await page.locator('[data-ref-filter="主图"]').click();
    await page.getByRole('button',{name:'选用',exact:true}).click();
    await field.fill('第三张先完成');
    await generate.click();
    await page.locator('[data-focus="confirm"]:enabled').waitFor();
    await field.fill('第三张继续编辑');
  } finally { gate.resolve(); }
  await page.locator('.image-slots [aria-busy=true]').waitFor({state:'detached'});
  assert.equal(await field.inputValue(),'第三张继续编辑');
  const saved = await readProject(book.file,{readOnly:true});
  const [first,,third] = saved.imageStudio.slots;
  assert.equal(third.selectedRefs.length,1);
  assert.deepEqual(await readStudioImage(book.file,first.previewFile),pixel);
  assert.deepEqual(await readStudioImage(book.file,third.previewFile),productPhoto);
});

test('三栏确认后，生图工作台把成稿和本批调研交给选题与写词', async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-image-listing-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let book = await createProject({projectsDir:root,name:'激光水平仪',market:'br',category:'MLB5412',price:120});
  const {batch} = book.project;
  const checked = {status:'confirmed',inputs:[]};
  const row = (text,zh) => ({id:'current',text,zh});
  book = await commitProject(book.file,{expectedRevision:book.revision,stages:{
    keywords:checked,title:checked,selling:checked,points:checked,description:{...checked,status:'draft'}
  },append:{
    标题:[row('Nível a laser','激光水平仪成稿')],
    五点:[row('Alinhe as juntas','五点：对齐砖缝')],
    详细描述:[row('Use na instalação de revestimentos','详情：铺装墙面饰材')],
    竞品分析:[{id:'task',batch,kind:'comparison',scene:'贴墙砖',need:'安装师傅核对接缝',dimension:'标线可见性'},
      {id:'old-task',batch:'old',kind:'comparison',scene:'旧批过时场景'}],
    评论原文:[{id:'review',batch,text:'Uso para alinhar rejuntes.'},
      {id:'theme',batch,kind:'reviewTheme',reviewIds:['review'],theme:'排砖后检查接缝'}]
  },project:{socialSceneResearch:{batch,scenes:[{scene:'本地翻修工地定位',audience:'装修工',sourceMarket:'BR'}]}}});
  const contexts = [];
  const runner = async (_operation,{prompt,agent}) => {
    if(agent==='prompt-reviewer') return reviewPass;
    contexts.push(prompt);
    return prompt.includes('conflictIndex=0')
      ? {topic:'',evidence:'',reason:'资料不足，未核实各光面能否独立切换',conflictIndex:0}
      : {prompt:'拍巴西装修工穿施工服对齐墙砖，镜头沿用参考图的侧光。'};
  };
  const cases = async op => op==='list' ? {cases:[{id:'ref',archivedImages:[
    {key:'position:1',imageCategory:'主图',sha256:createHash('sha256').update(pixel).digest('hex')}
  ]}]} : {data:pixel.toString('base64'),sha256:createHash('sha256').update(pixel).digest('hex')};
  const imageEngine = {
    planTopic:opts=>generation.planTopic(opts,async (kind,request)=>request.images.length
      ? {observations:[{number:1,evidence:'参考图是便装女模特，左侧柔光'}]} : runner(kind,request)),
    derivePrompt:opts=>generation.derivePrompt(opts,runner)
  };
  const server = createWorkbenchApp({root,cases,imageEngine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url = 'http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(book.id)+'/images';
  let view = await (await fetch(url)).json();
  const post = (action,data={}) => fetch(url,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({action,revision:view.revision,index:1,...data})});
  view = await (await post('setSlotRefs',{refIds:[view.refs[0].id]})).json();
  const blocked = await post('prompt');
  assert.equal(blocked.status,422);
  assert.match((await blocked.json()).error,/详细描述/);
  assert.equal((await post('generate',{prompt:'直接出图'})).status,422);
  assert.equal(contexts.length,0);
  book = await readProject(book.file,{readOnly:true});
  await commitProject(book.file,{expectedRevision:book.revision,stages:{description:checked}});
  view = await (await fetch(url)).json();
  const drafted = await post('prompt');
  const result = await drafted.json();
  assert.equal(drafted.status,200,result.error);
  assert.match(result.slots[0].prompt,/镜头沿用参考图的侧光/);
  assert.doesNotMatch(JSON.stringify(result),/资料不足|未核实各光面/);
  assert.equal(contexts.length,2);
  for (const context of contexts) {
    for (const input of ['Nível a laser','五点：对齐砖缝','详情：铺装墙面饰材','安装师傅核对接缝',
      '排砖后检查接缝','本地翻修工地定位','便装女模特，左侧柔光']) assert.ok(context.includes(input),input);
    assert.doesNotMatch(context,/旧批过时场景/u);
  }
});

test('手填提示词直接生成，点击前和出图期间的资料更新均保留',async t=>{
  const root=await mkdtemp(join(tmpdir(),'wb-direct-render-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book=await createProjectWithListing({projectsDir:root,name:'样品',market:'br',category:'MLB5412',price:120});
  const prompt='白底展示三脚架。';
  const imageEngine={async generateImage({project,directory,prompt:received}){
    assert.equal(received,prompt);
    assert.ok(project.facts.some(f=>f.value==='黑色三脚架'));
    const latest=await readProject(book.file,{readOnly:true});
    await commitProject(book.file,{expectedRevision:latest.revision,append:{本品资料:[{id:'height',field:'高度',value:'1.2 米',confirmed:true}]}});
    await writeFile(join(directory,'preview.png'),pixel);
    return 'preview.png';
  }};
  const server=createWorkbenchApp({root,cases:async()=>({cases:[]}),imageEngine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(book.id)+'/images';
  const initial=await (await fetch(url)).json();
  await commitProject(book.file,{expectedRevision:book.revision,append:{本品资料:[{id:'color',field:'实物',value:'黑色三脚架',confirmed:true}]}});
  const post=()=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    revision:initial.revision,renderRevision:initial.slots[0].renderRevision,action:'generate',index:1,prompt})});
  const response=await post();
  const result=await response.json();
  assert.equal(response.status,200,result.error);
  assert.equal(result.slots[0].prompt,prompt);
  assert.ok(result.slots[0].preview);
  assert.equal((await post()).status,409);
  const saved=await readProject(book.file,{readOnly:true});
  assert.equal(saved.sheets.本品资料.find(r=>r.id==='height').value,'1.2 米');
});

test('经生图入口选题、反推、优化和出图均综合全部当前选图，按图版本复用观察', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-selected-images-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProjectWithListing({projectsDir:root,name:'支架',market:'br',category:'MLB5412',price:120});
  const pngs = execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-c',[
    'import base64, io',
    'from PIL import Image',
    'for i in range(7):',
    ' b=io.BytesIO(); Image.new("RGB",(2,2),(i*30,32,64)).save(b,"PNG"); print(base64.b64encode(b.getvalue()).decode())'
  ].join('\n')],{encoding:'utf8',windowsHide:true}).trim().split(/\s+/u);
  const digest = data=>createHash('sha256').update(Buffer.from(data,'base64')).digest('hex');
  const versions = [0,1,2];
  const labels = ['左侧柔光','俯拍','侧面','换版斜切窗'].map((v,i)=>v+'-fixture-'+i);
  const cases = async (operation,{caseId})=>{
    if (operation==='list') return {cases:versions.map((version,i)=>({id:'case'+i,archivedImages:[
      {key:'position:1',sha256:digest(pngs[version]),imageCategory:'主图'}]}))};
    assert.equal(operation,'readCaseImage');
    const data = pngs[versions[Number(caseId.replace('case',''))]];
    return {data,sha256:digest(data)};
  };
  const batches = [], compositions = [];
  let expected;
  const hand = '用户手写正面机位';
  const run = async (operation,{images,prompt,cwd,agent})=>{
    if(agent==='prompt-reviewer') {
      compositions.push('审核');
      assert.equal(images.length,expected.length);
      return reviewPass;
    }
    if (agent==='scene-planner' || agent==='image-reviewer') assert.fail('直接出图不应调用 '+agent);
    if (operation==='analyze' && images.length) {
      const observations = [];
      for (const file of images) {
        const source = pngs.indexOf((await readFile(file)).toString('base64'));
        assert.ok(source>=0);
        const number = Number(/reference-(\d+)/u.exec(file)[1]);
        observations.push({number,evidence:labels[source]});
      }
      batches.push(observations.map(r=>r.evidence));
      return {observations};
    }
    if (operation==='render') {
      assert.ok(prompt.includes(hand));
      compositions.push('出图');
      const file=join(cwd,'native.png');
      await writeFile(file,pixel);
      return {file,directory:cwd};
    }
    for (const label of labels) assert.equal(prompt.includes(label),expected.includes(label),label);
    if (prompt.includes('conflictIndex=0')) {
      assert.match(prompt, /"currentTopic":"","currentPrompt":"","savedEvidence":""/);
      compositions.push('选题');
      return {topic:'站立展示',evidence:'底座',reason:'',conflictIndex:0};
    }
    compositions.push(prompt.includes('按用户建议优化当前图位')?'优化':'反推');
    return {prompt:'在白底拍摄支架，'+labels.findLast(label=>prompt.includes(label))};
  };
  const engine = Object.fromEntries(['planTopic','derivePrompt','optimizePrompt','generateImage'].map(
    name=>[name,opts=>generation[name](opts,run)]));
  const server = createWorkbenchApp({root,cases,imageEngine:engine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(book.id)+'/images';
  let view=await (await fetch(url)).json();
  const ids=view.refs.map(r=>r.id);
  const act=async(action,data)=>{
    const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action,revision:view.revision,index:1,...data})});
    view=await response.json();
    assert.equal(response.status,200,view.error);
  };
  await act('setSlotRefs',{refIds:[ids[0],ids[1]]});
  expected=[labels[0],labels[1]];
  await act('prompt',{secondaryRefFocus:'参考次图底座光影'});
  assert.ok(view.slots[0].prompt.endsWith(labels[1]));
  assert.deepEqual(batches,[[labels[0],labels[1]]]);
  await act('setSlotRefs',{refIds:[ids[0],ids[2]]});
  assert.equal(view.slots[0].secondaryRefFocus,'');
  expected=[labels[0],labels[2]];
  await act('optimize',{prompt:hand,suggestion:'拉远镜头',secondaryRefFocus:'参考次图侧面角度'});
  assert.ok(view.slots[0].prompt.endsWith(labels[2]));
  assert.deepEqual(batches.at(-1),[labels[2]]);
  versions[0]=3;
  expected=[labels[3],labels[2]];
  await act('prompt',{prompt:view.slots[0].prompt});
  assert.deepEqual(batches.at(-1),[labels[3]]);
  await act('generate',{prompt:hand});
  const originalPreview = view.slots[0].preview;
  await act('setSlotRefs',{refIds:[ids[0],ids[2]]});
  assert.equal(view.slots[0].preview,originalPreview);
  assert.equal(view.slots[0].prompt,hand);
  assert.deepEqual(view.slots[0].selectedRefs,[ids[0],ids[2]]);
  assert.deepEqual(compositions,['选题','反推','审核','优化','审核','优化','选题','反推','审核','出图']);
  versions.pop();
  const postRender = mode => fetch(url,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({action:'generate',revision:view.revision,index:1,prompt:hand,designRefMode:mode})});
  const missing = await postRender('all_selected');
  assert.equal(missing.status,422);
  assert.match((await missing.json()).error,/参考图已移除/);
  await act('generate',{prompt:hand,designRefMode:'primary_only'});
  versions.length = 0;
  await act('generate',{prompt:hand,designRefMode:'text_blueprint'});
});

test('反推时本品资料更新，保留原稿和逐图分析并用新资料重组',async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-recompose-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const b = await createProjectWithListing({projectsDir:root,name:'相机',market:'br',category:'MLB5412',price:120});
  const listing = {id:'a',平台:'美客多',商品ID:'MLB1234567890',标题:'Camera',
    链接:'https://produto.mercadolivre.com.br/MLB-1234567890-camera',主图及轮播图:['https://http2.mlstatic.com/cover.png']};
  const before = await commitProject(b.file,{expectedRevision:b.revision,append:{'官网竞品':[listing]}});
  const drafts = [];
  const engine = {
    async planTopic({project}) {
      const topic = project.facts.some(row=>row.value==='金属底座')?'金属底座':'整机外形';
      return {topic,evidence:topic,conflictIndex:0};
    },
    async derivePrompt({topic,references,saveDesigns}) {
      const [ref] = references;
      if (!drafts.length) {
        await saveDesigns([{ref,evidence:'俯拍展示底座'}]);
        const latestBook = await readProject(b.file,{readOnly:true});
        await commitProject(b.file,{expectedRevision:latestBook.revision,append:{'本品资料':[
          {id:'base',field:'结构',value:'金属底座',confirmed:true,source:'供应商'}]}});
      } else {
        assert.equal(ref.designEvidence,'俯拍展示底座');
        const interim = await readProject(b.file,{readOnly:true});
        assert.equal(interim.imageStudio.slots[0].prompt,'展示整机外形');
      }
      drafts.push(topic);
      return {prompt:'展示'+topic};
    }
  };
  const srv=createWorkbenchApp({root,cases:async()=>({cases:[]}),imageEngine:engine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>srv.once('listening',resolve));
  t.after(()=>new Promise(resolve=>srv.close(resolve)));
  const url='http://127.0.0.1:'+srv.address().port+'/api/v2/projects/'+encodeURIComponent(b.id)+'/images';
  const initial=await (await fetch(url)).json();
  const picked=await (await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'setSlotRefs',index:1,refIds:[initial.refs[0].id],revision:initial.revision})})).json();
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'prompt',index:1,revision:picked.revision})});
  const result=await response.json();
  assert.equal(response.status,200,result.error);
  assert.deepEqual(drafts,['整机外形','金属底座']);
  assert.equal(result.slots[0].prompt,'展示金属底座');
  assert.equal((await (await fetch(url)).json()).slots[0].prompt,'展示金属底座');
});

test('参考图按官网销量榜卡片的类目和排名归档价格', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-ranking-image-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProject({projectsDir:root,name:'榜单竞品',market:'br',category:'MLB5412',price:120});
  const categoryId = book.project.categoryId;
  const ranking = 'https://www.mercadolivre.com.br/mais-vendidos/'+categoryId;
  const row = {id:'ranking-7',平台:'美客多',商品ID:'MLB1234567890',标题:'Camera',
    链接:'https://produto.mercadolivre.com.br/MLB-1234567890-camera',主图及轮播图:['https://http2.mlstatic.com/cover.png'],
    价格:120,币种:'BRL',价格核对状态:'已核实',价格依据:'美客多官网销量榜',价格证据位置:ranking,
    榜单证据位置:ranking,榜单类目ID:categoryId,排名:7};
  await commitProject(book.file,{expectedRevision:book.revision,append:{'官网竞品':[row]}});
  const cases = (op,payload)=>runCaseAction(op,payload,{casesDir:join(root,'案例')});
  const imageEngine = {readReferenceImage:async()=>pixel};
  const server = createWorkbenchApp({root,cases,imageEngine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url = 'http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(book.id)+'/images';
  const view = await (await fetch(url)).json();
  const response = await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'archiveRef',revision:view.revision,refId:view.refs[0].id,archived:true})});
  const saved = await response.json();
  assert.equal(response.status,200,saved.error);
  assert.equal(saved.refs[0].archived,true);
  const [item] = (await cases('list',{market:'br',categoryId})).cases;
  assert.equal(item.productId,row.商品ID);
  assert.equal(item.price,row.价格);
  assert.deepEqual(item.priceRanking,{url:ranking,categoryId,rank:7});
});

test('参考图批量分类一次写入；未知编号整批拒绝且不改动已存分类', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-reference-categories-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project = await createProject({projectsDir:root,name:'批量分类',market:'br',category:'MLB5412',price:120});
  const id = 'MLB1234567890', category = '产品对比';
  const listing = {id:'a',batch:project.project.batch,站点:'br',商品ID:id,平台:'美客多',标题:'Camera',
    链接:'https://produto.mercadolivre.com.br/MLB-1234567890-camera',主图及轮播图:['https://http2.mlstatic.com/camera.png','https://http2.mlstatic.com/camera-2.png']};
  await commitProject(project.file,{expectedRevision:project.revision,append:{'官网竞品':[listing]}});
  const server = createWorkbenchApp({root,cases:async()=>({cases:[]})}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url = 'http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(project.id)+'/images';
  const initial = await (await fetch(url+'/workbook')).json();
  const target = initial.refs.find(ref=>ref.galleryPosition===2).id;
  function post(body) {
    return fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  }
  // Unknown id must reject the whole batch and persist nothing.
  const bad = await post({action:'setReferenceCategories',revision:initial.revision,choices:[
    {refId:target,category},
    {refId:'missing',category}
  ]});
  assert.equal(bad.status,422);
  assert.equal((await (await fetch(url)).json()).refs.find(r=>r.id===target).classified,false);

  // Selecting a nonexistent image also leaves the revision unchanged.
  const wrong = await post({action:'setSlotRefs',revision:initial.revision,index:2,refIds:['missing']});
  assert.equal(wrong.status,422);

  const good = await post({action:'setReferenceCategories',revision:initial.revision,choices:[{refId:target,category}]});
  assert.equal(good.status,200);
  const saved = await good.json();
  assert.equal(saved.refs.find(r=>r.id===target).category,category);
  assert.equal(saved.refs.every(r=>r.selected===undefined),true,'参考图不再带勾选状态');

  const slot = await post({action:'setSlotRefs',revision:saved.revision,index:2,refIds:[target]});
  assert.equal(slot.status,200);
  const picked = await slot.json();
  assert.deepEqual(picked.slots[1].selectedRefs,[target]);
});

test('首图固定，旧合并类按像素复判；同类库图优先并保留已选竞品图',async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-priority-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProjectWithListing({projectsDir:root,name:'图库优先',market:'br',category:'MLB5412',price:120});
  const cdn = 'https://http2.mlstatic.com/cover.png';
  const listing = {id:'a',batch:book.project.batch,站点:'br',商品ID:'MLB1234567890',平台:'美客多',标题:'Camera',
    链接:'https://produto.mercadolivre.com.br/MLB-1234567890-camera',主图及轮播图:[cdn,'https://http2.mlstatic.com/detail.png']};
  const saved = await commitProject(book.file,{expectedRevision:book.revision,append:{'官网竞品':[listing]}});
  const reads = [], sources = [], inspected = [];
  const cases = async(action,data)=>{
    if(action==='list') return {cases:[{id:'example',platform:'amazon',kind:'competitor',archivedImages:[
      {key:'position:1',sha256:'file-a',imageCategory:'主图'},
      {key:'position:2',sha256:'file-b',imageCategory:'主图'}]}]};
    assert.equal(action,'readCaseImage');
    reads.push(data.imageKey);
    return {sha256:'file-a',data:pixel.toString('base64')};
  };
  const imageEngine = {
    async classifyReferences({references}) {
      inspected.push(...references.map(r=>r.id));
      return references.map(ref=>({id:ref.id,category:'产品展示'}));
    },
    async planTopic({references}) { sources.push(references.map(r=>r.source)); return {topic:'外形',evidence:'实拍',conflictIndex:0,reason:''}; },
    async derivePrompt(){return {prompt:'展示真实外形'};}
  };
  const server=createWorkbenchApp({root,cases,imageEngine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(book.id)+'/images';
  const get=()=>fetch(url).then(r=>r.json());
  let view=await get();
  assert.deepEqual(view.slots.map(slot=>slot.category),['主图','产品对比','产品展示','产品展示','产品展示','产品展示','用户体验','用户体验','产品展示']);
  const current=view.refs.find(ref=>!ref.archived && ref.galleryPosition>1).id;
  await commitProject(book.file,{expectedRevision:saved.revision,imageStudio:{slots:view.slots.map(s=>({index:s.index,category:'主图与产品展示',prompt:''})),
    refCategories:{[current]:'主图与产品展示'}}});
  view=await get();
  const action=async(action,data={})=>{
    const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,revision:view.revision,...data})});
    view=await res.json();
    assert.equal(res.status,200,JSON.stringify(view));
  };
  assert.equal(view.refs.find(r=>r.id===current).category,'产品展示');
  assert.equal(view.refs.find(r=>r.libraryOnly && r.galleryPosition===2).classified,false);
  assert.equal(view.refs.some(r=>r.selected!==undefined),false,'不再有全局勾选状态');
  await action('setSlotRefs',{index:3,refIds:[current]});
  await action('prompt',{index:3});
  assert.deepEqual(sources.pop(),['当前竞品']);
  // A local competitor image needs no archive read.
  assert.equal(reads.length,0);
});

test('成稿后逐图确认、改稿和归档，已确认的原图随 XLSX 恢复', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-image-suite-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project = await createProjectWithListing({projectsDir:root,name:'相机',market:'br',category:'MLB5412',price:120,facts:[{field:'颜色',value:'黑色'}]});
  const imageDirectory = join(root,'生图');
  await assert.rejects(access(imageDirectory),{code:'ENOENT'});
  const workingDirs = new Set();
  const id = 'MLB1234567890';
  const coverUrl = 'https://http2.mlstatic.com/test-cover.png';
  const cdn = 'https://http2.mlstatic.com/test-image.png';
  const listing = {id:'mercado-1',batch:project.project.batch,站点:'br',商品ID:id,平台:'美客多',标题:'Camera',链接:'https://produto.mercadolivre.com.br/MLB-1234567890-camera',
    主图及轮播图:[coverUrl,cdn,{type:'video',url:'https://http2.mlstatic.com/poster.jpg'}]};
  const slots = Array.from({length:9},(_,i)=>({index:i+1, category:i===0?'主图':'产品展示',refs:[],prompt:''}));
  Object.assign(slots[0],{prompt:'完整商品',confirmedPrompt:'完整商品',confirmedFile:'cover.png',previewFile:'cover.png'});
  await commitProject(project.file,{expectedRevision:project.revision,imageStudio:{slots},studioImageData:{'cover.png':pixel.toString('base64')},append:{'官网竞品':[listing,
    {...listing,id:'amazon-1',平台:'Amazon',ASIN:'B999999999',商品ID:'B999999999',链接:'https://www.amazon.com/dp/B999999999'}]}});
  const display = '产品展示', comparison = '产品对比';
  let version = 0;
  let proposed = '机身外观', conflict = 0;
  const plans = [];
  const engine = {
    async classifyReferences({references}) {
      assert.deepEqual(references.map(ref=>ref.url),[cdn]);
      return references.map(({id})=>({id,category:display}));
    },
    async planTopic({category,index,references,priorSlots,prompt}) {
      plans.push({category,index,priorSlots,prompt});
      assert.deepEqual(references.map(ref=>ref.url),[cdn]);
      return {topic:proposed,evidence:'机身实拍',conflictIndex:conflict,reason:conflict?'与第 2 张的比较维度重复':''};
    },
    async derivePrompt({references,ownPhoto,ownPhotos,suggestion,previousPrompt}) {
      assert.deepEqual(references.map(ref=>ref.url),[cdn]);
      assert.deepEqual(await readFile(ownPhoto),productPhoto);
      assert.deepEqual(await Promise.all(ownPhotos.map(file=>readFile(file))),[productPhoto,pixel]);
      if (suggestion) {
        assert.equal(previousPrompt,'白底，机身居中，正面三分之二视角');
        return {prompt:'白底，让机身靠左'};
      }
      if (previousPrompt.includes('靠左')) return {prompt:'白底，让机身靠左'};
      return {prompt:'白底，机身居中，正面三分之二视角'};
    },
    async optimizePrompt({prompt,suggestion}) {
      assert.equal(prompt,'调整为居中构图');
      assert.equal(suggestion,'将机身移到左边');
      return {prompt:'白底，让机身靠左'};
    },
    async generateImage({directory,prompt,ownPhotos}) {
      workingDirs.add(directory);
      assert.match(prompt,/\p{Script=Han}/u);
      assert.ok(ownPhotos.length);
      if (!version) {
        const active = await readProject(project.file,{readOnly:true});
        await commitProject(project.file,{expectedRevision:active.revision,project:{paused:true}});
      }
      const filename = 'test-render-'+(++version)+'.png';
      await writeFile(join(directory,filename),pixel,{flag:'wx'});
      return filename;
    },
    async readReferenceImage(url) { assert.equal(url,cdn); return pixel; }
  };
  const cases = (op,payload)=>runCaseAction(op,payload,{casesDir:join(root,'案例')});
  const server = createWorkbenchApp({root,cases,imageEngine:engine}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin = 'http://127.0.0.1:'+server.address().port;
  const url = origin+'/api/v2/projects/'+encodeURIComponent(project.id)+'/images';
  const workspace = await fetch(url+'/workbook');
  assert.equal(workspace.headers.get('X-Workbench-Image-Storage'),'workbook');
  let view = await workspace.json();
  assert.equal(view.slots?.length,9,JSON.stringify(view));
  assert.equal(view.promptLanguage,undefined);
  assert.deepEqual(view.refs.map(r=>r.url),[coverUrl,cdn]);
  async function action(action,data={},status=200) {
    const response = await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action,revision:view.revision,...data})});
    const payload = await response.json();
    if (status==='blocked') assert.ok([409,422].includes(response.status),JSON.stringify(payload));
    else assert.equal(response.status,status,JSON.stringify(payload));
    if (response.ok) view=payload;
    return payload;
  }
  await action('slotCategory',{index:1,category:comparison},422);
  await action('slotCategory',{index:2,category:'主图'},422);
  const beforeClassify = view.revision;
  await action('classify');
  const refId = view.refs[1].id;
  assert.equal(view.refs[1].category,display);
  // A classification saved during a copy workflow must survive its independent workbook commit.
  const translated = await execute({action:'translate',file:project.file,root},null,{ask:async()=>{
    await action('setReferenceCategory',{refId,category:comparison});
    return {translations:[{id:1,text:'相机'},{id:2,text:'相机'}]};
  }});
  assert.equal(translated.sheets.官网竞品[0].中文译文.标题.text,'相机');
  view = await (await fetch(url)).json();
  assert.equal(view.refs[1].category,comparison);
  await action('slotCategory',{index:2,category:comparison});
  await action('setSlotRefs',{index:2,refIds:[refId]});
  proposed = '机身配色';
  const form = new FormData();
  form.set('revision',view.revision);
  form.set('photo',new Blob([productPhoto],{type:'image/png'}),'own.png');
  const upload = await fetch(url+'/product-photo',{method:'POST',body:form});
  view = await upload.json();
  assert.ok(view.ownPhoto,JSON.stringify(view));
  const addPhoto = new FormData();
  addPhoto.set('revision',view.revision);
  addPhoto.set('mode','append');
  addPhoto.append('photo',new Blob([pixel]),'side.png');
  const appended = await fetch(url+'/product-photo',{method:'POST',body:addPhoto});
  assert.equal(appended.status,200);
  view = await appended.json();
  assert.equal(view.ownPhotos.length,2);
  addPhoto.set('revision',view.revision);
  for (let i=0;i<8;i++) addPhoto.append('photo',new Blob([pixel]),'extra-'+i+'.png');
  const batch = await fetch(url+'/product-photo',{method:'POST',body:addPhoto});
  assert.equal(batch.status,200);
  view = await batch.json();
  assert.equal(view.ownPhotos.length,11);
  assert.equal((await (await fetch(url)).json()).ownPhotos.length,11);
  const [removedPhoto, ...remainingPhotos] = view.ownPhotos;
  assert.equal((await fetch(origin+removedPhoto)).status,200);
  await action('deletePhoto',{url:removedPhoto});
  assert.deepEqual(view.ownPhotos,remainingPhotos);
  assert.equal(view.ownPhoto,remainingPhotos[0]);
  assert.deepEqual((await (await fetch(url)).json()).ownPhotos,remainingPhotos);
  assert.equal((await fetch(origin+removedPhoto)).status,404);
  form.set('revision',view.revision);
  form.append('photo',new Blob([pixel],{type:'image/png'}),'side.png');
  const restored = await fetch(url+'/product-photo',{method:'POST',body:form});
  assert.equal(restored.status,200);
  view = await restored.json();
  assert.deepEqual(Buffer.from(await (await fetch(origin+view.ownPhoto)).arrayBuffer()),productPhoto);
  assert.equal((await fetch(url+'/files/not-a-project-image.png')).status,404);
  await action('prompt',{index:2});
  assert.equal(view.slots[1].topic,proposed);
  assert.ok(view.slots[1].evidence);
  assert.equal(view.slots[1].prompt,'白底，机身居中，正面三分之二视角');
  assert.equal(view.slots[1].promptZh,undefined);
  await action('translate',{index:2},422);
  await action('optimize',{index:2,prompt:'调整为居中构图',suggestion:'将机身移到左边'});
  assert.equal(view.slots[1].prompt,'白底，让机身靠左');
  assert.equal(version,0);
  proposed = '临时改成另一个主题';
  const planCount = plans.length;
  await action('generate',{index:2});
  assert.equal(plans.length,planCount);
  assert.equal(version,1);
  proposed = '机身配色';
  form.set('revision',view.revision);
  const replacement = await fetch(url+'/product-photo',{method:'POST',body:form});
  assert.equal(replacement.status,200);
  view = await replacement.json();
  await action('generate',{index:2});
  assert.equal(version,2);
  await action('prompt',{index:2});
  await action('generate',{index:2,prompt:view.slots[1].prompt});
  assert.equal(view.slots[1].review,undefined);
  const detached = join(root,'detached.xlsx');
  await copyFile(project.file,detached);
  const beforeConfirmation = await readProject(detached,{readOnly:true});
  assert.deepEqual(await readStudioImage(detached,beforeConfirmation.imageStudio.ownPhoto),productPhoto);
  assert.deepEqual(await readStudioImage(detached,beforeConfirmation.imageStudio.ownPhotos[1]),pixel);
  assert.deepEqual(await readStudioImage(detached,beforeConfirmation.imageStudio.slots[1].previewFile),pixel);
  assert.ok(!beforeConfirmation.imageStudio.slots[1].confirmedFile);
  await action('confirm',{index:2});
  await action('archiveSlot',{index:2,archived:true});
  assert.equal(view.slots[1].archived,true);
  const libraryRef = view.refs.find(ref=>ref.libraryOnly);
  assert.deepEqual(Buffer.from(await (await fetch(origin+libraryRef.url)).arrayBuffer()),pixel);
  await action('archiveRef',{refId,category:comparison,archived:true});
  assert.equal(view.refs.find(r=>r.id===refId).archived,true);
  await action('slotCategory',{index:2,category:display},'blocked');
  await action('prompt',{index:2});
  await action('generate',{index:2,prompt:'白底，机位稍偏左'});
  assert.ok(plans.every(plan => plan.priorSlots.every(prior => prior.index !== plan.index)));
  assert.equal(view.slots[1].confirmed,false);
  assert.ok(view.slots[1].confirmedPreview);
  await action('confirm',{index:2});
  assert.equal(view.slots[1].archived,false);
  await action('archiveSlot',{index:2,archived:true});
  const saved = await readProject(project.file,{readOnly:true});
  assert.equal(saved.project.paused,true);
  assert.equal(saved.imageStudio.slots[1].confirmedPrompt,'白底，机位稍偏左');
  assert.equal(saved.imageStudio.slots[1].confirmedPromptZh,undefined);
  assert.deepEqual(await readStudioImage(project.file,saved.imageStudio.slots[1].confirmedFile),pixel);
  assert.deepEqual(Buffer.from(await (await fetch(origin+view.slots[1].preview)).arrayBuffer()),pixel);
  const beforeDuplicates = version;
  // Switch slot 3 to the comparison category first, then give it one of its own references.
  await action('slotCategory',{index:3,category:comparison});
  await action('setSlotRefs',{index:3,refIds:[refId]});
  // Existing comparison-topic duplicates still fail before generating a prompt.
  await action('prompt',{index:3,prompt:'改一下配色图的背景'},'blocked');
  assert.equal((await (await fetch(url)).json()).slots[2].category,comparison);
  proposed = '黑色与银色外观';
  conflict = 2;
  await action('prompt',{index:3,prompt:'换种说法对比外观配色'},'blocked');
  assert.ok(plans.at(-1).priorSlots.some(prior => prior.index===2 && prior.topic==='机身配色'));
  conflict = 0;
  proposed = '';
  await action('prompt',{index:3,prompt:'直接按参考图写'});
  assert.ok(view.slots[2].prompt);
  assert.equal(version,beforeDuplicates);

  proposed = '机身尺寸';
  await action('prompt',{index:3});
  assert.equal(view.slots[2].category,comparison);
  assert.deepEqual(view.slots[2].selectedRefs,[refId]);
  await action('slotCategory',{index:3,category:display});
  assert.ok(!view.slots[2].prompt && !view.slots[2].preview);
  await action('slotCategory',{index:3,category:comparison});
  // The category sets the default gallery filter. An explicit selection stays on its slot.
  assert.deepEqual((await (await fetch(url)).json()).slots[2].selectedRefs,[refId]);
  await action('setSlotRefs',{index:3,refIds:[refId]});
  await action('prompt',{index:3});
  await action('generate',{index:3,prompt:'对比时采用同一尺度'});
  proposed = '机身配色';
  await action('generate',{index:2,prompt:'展示机身配色'});
  await action('confirm',{index:2});
  await action('confirm',{index:3});
  proposed = '机身尺寸';
  await action('generate',{index:3,prompt:'标出机身尺寸'});
  await action('confirm',{index:3});
  assert.equal(view.slots[2].confirmed,true);
  await action('finish');
  assert.ok(view.finished);
  await action('generate',{index:3,prompt:''},422);
  await action('resume');
  const approved = view.slots[2].confirmedPreview;
  await action('generate',{index:3,prompt:'按比例显示尺寸'});
  assert.notEqual(view.slots[2].preview,approved);
  form.set('revision',view.revision);
  const reupload = await fetch(url+'/product-photo',{method:'POST',body:form});
  assert.equal(reupload.status,200);
  view = await reupload.json();
  assert.equal(view.slots[2].preview,'');
  assert.equal(view.slots[2].confirmedPreview,approved);
  assert.equal(view.slots[1].confirmed,true);
  await action('confirm',{index:3},422);
  await action('archiveSlot',{index:2,archived:false});
  await action('archiveRef',{refId,category:comparison,archived:false});
  assert.ok(!view.refs.find(r=>r.id===refId).archived && !view.slots[1].archived);
  await assert.rejects(access(imageDirectory),{code:'ENOENT'});
  for (const directory of workingDirs) await assert.rejects(access(directory),{code:'ENOENT'});
});

test('图库分批识别，断点续分保留手调分类与选用状态', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-gallery-classify-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProject({projectsDir:root,name:'分类测试',market:'br',category:'MLB5412',price:120});
  const urls = Array.from({length:14},(_,i)=>'https://http2.mlstatic.com/gallery-'+i+'.png');
  const listing = {id:'camera',batch:book.project.batch,站点:'br',商品ID:'MLB1234567890',平台:'美客多',标题:'Camera',
    链接:'https://produto.mercadolivre.com.br/MLB-1234567890-camera',主图及轮播图:urls};
  await commitProject(book.file,{expectedRevision:book.revision,append:{'官网竞品':[listing]}});
  const display = '产品展示', experience = '用户体验';
  const batches = [];
  const analyzing = Promise.withResolvers(), resume = Promise.withResolvers();
  let nextFailure;
  const engine = {
    async classifyReferences({references,onProgress}) {
      batches.push(references.map(ref=>ref.id));
      if (batches.length === 1) {
        onProgress({phase:'analyzing',groupSize:3,loaded:3,classified:0,failed:1});
        analyzing.resolve();
        await resume.promise;
        return [{id:references[0].id,readError:'图库连接已关闭'},
          {id:references[1].id,classificationError:'逐张复核仍未给出有效类别'},
          ...references.slice(2).map(ref=>({id:ref.id,category:display}))];
      }
      if (nextFailure) {
        const error=nextFailure;
        nextFailure=null;
        throw error;
      }
      return references.map(ref=>({id:ref.id,category:display}));
    }
  };
  const server = createWorkbenchApp({root,imageEngine:engine,cases:async()=>({cases:[]})}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url = 'http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(book.id)+'/images';
  const reload = async ()=>(await fetch(url)).json();
  let view = await reload();
  async function action(action,data={},ok=true) {
    const response = await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action,revision:view.revision,...data})});
    const body = await response.json();
    assert.equal(response.ok,ok,JSON.stringify(body));
    if (ok) view = body;
  }
  assert.equal(view.refs.length,14);
  const manual = view.refs[0].id;
  const classification = action('classify',{refIds:view.refs.slice(1,13).map(ref=>ref.id)});
  await analyzing.promise;
  try {
    const inFlight = await fetch(url+'/activity');
    assert.equal(inFlight.headers.get('cache-control'),'no-store');
    const {activity} = await inFlight.json();
    assert.equal(activity.action,'classify');
    assert.equal(activity.phase,'analyzing');
    assert.ok(activity.phaseStartedAt >= activity.startedAt);
    assert.deepEqual([activity.total,activity.galleryTotal,activity.baseClassified,activity.groupSize],[4,14,1,3]);
    assert.deepEqual([activity.loaded,activity.classified,activity.failed,activity.processed],[3,0,1,1]);
    assert.deepEqual(await (await fetch(url.replace(encodeURIComponent(book.id),'another-project')+'/activity')).json(),{activity:null});
  } finally { resume.resolve(); }
  await classification;
  assert.deepEqual(await (await fetch(url+'/activity')).json(),{activity:null});
  assert.equal(batches.length,1);
  assert.equal(batches[0].length,4);
  assert.ok(!batches[0].includes(manual));
  const [unreadable,uncertain]=batches[0];
  const saved = await reload();
  assert.match(saved.refs.find(ref=>ref.id===unreadable).classifyError,/图库连接已关闭/);
  assert.match(saved.refs.find(ref=>ref.id===uncertain).classifyError,/逐张复核仍未给出有效类别/);
  const fresh = saved.refs.filter(ref=>!ref.classified).map(ref=>ref.id);
  nextFailure=Object.assign(Error('模型未登录'),{status:401,partialClassifications:[{id:fresh[0],category:display}]});
  await action('classify',{refIds:fresh.slice(0,4)},false);
  view = await reload();
  assert.equal(view.refs.find(ref=>ref.id===fresh[0]).category,display);
  assert.equal(view.refs.find(ref=>ref.id===fresh[1]).category,'');
  nextFailure=Error('模型连接失败');
  await action('classify',{},false);
  assert.deepEqual(await (await fetch(url+'/activity')).json(),{activity:null});
  assert.deepEqual((await reload()).refs,view.refs);
  while (view.refs.some(ref=>!ref.classified)) await action('classify');
  assert.ok(batches.every(ids=>ids.length<=4));
  assert.ok(view.refs.every(ref=>!ref.classifyError));
  assert.ok(view.refs.every(ref => ref.id===manual ? ref.category==='主图' : ref.category===display));
});

test('老项目已确认图可读回，缺失的主题记录仍以历史提示词和实际图片参与判重', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-studio-legacy-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProjectWithListing({projectsDir:root,name:'存量项目',market:'br',category:'MLB5412',price:120});
  const category = '产品对比';
  const name = 'old-confirmed.png', prompt = '左右比较安装底座的连接方式';
  const slots = Array.from({length:9},(_,i)=>({index:i+1,category:'产品对比图',refs:[],prompt:''}));
  Object.assign(slots[0],{confirmedFile:name,confirmedPrompt:prompt,previewFile:name,prompt});
  Object.assign(slots[2],{prompt:'Comparar cores',promptZh:'对比颜色',confirmedPrompt:'Comparar cores',
    confirmedPromptZh:'对比颜色',confirmedFile:name,previewFile:name});
  const listing = {id:'camera',batch:book.project.batch,站点:'br',商品ID:'MLB1234567890',平台:'美客多',标题:'Camera',
    链接:'https://produto.mercadolivre.com.br/MLB-1234567890-camera',主图及轮播图:['https://http2.mlstatic.com/cover.png','https://http2.mlstatic.com/bases.png']};
  await commitProject(book.file,{expectedRevision:book.revision,imageStudio:{counts:[3,3,3],finished:false,slots},studioImageData:{[name]:pixel.toString('base64')},
    append:{'官网竞品':[listing]}});
  const previous = [];
  let renders = 0;
  let duplicatePlan = true;
  const engine = {
    async derivePrompt() { return {prompt:'比较底座尺寸'}; },
    async planTopic({priorSlots}) {
      previous.push(...priorSlots);
      return duplicatePlan ? {topic:'固定方式',evidence:'安装资料',conflictIndex:3,reason:'与第3张的信息相同'} :
        {topic:'底座尺寸',evidence:'尺寸图',conflictIndex:0,reason:''};
    },
    async generateImage({directory}) {
      renders++;
      await writeFile(join(directory,'new-preview.png'),pixel);
      return 'new-preview.png';
    },
  };
  const server = createWorkbenchApp({root,imageEngine:engine,cases:async()=>({cases:[]})}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin = 'http://127.0.0.1:'+server.address().port;
  const url = origin+'/api/v2/projects/'+encodeURIComponent(book.id)+'/images';
  let view = await (await fetch(url)).json();
  assert.equal(view.slots[0].confirmed,true);
  assert.equal(view.slots[0].category,'主图');
  assert.equal(view.slots[2].category,category);
  assert.equal(view.slots[0].prompt,prompt);
  assert.equal(view.slots[2].prompt,'对比颜色');
  assert.equal(view.slots[2].confirmed,true);
  assert.deepEqual(Buffer.from(await (await fetch(origin+view.slots[0].confirmedPreview)).arrayBuffer()),pixel);
  async function action(action,data) {
    const response = await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action,revision:view.revision,...data})});
    const body = await response.json();
    if (response.ok) view = body;
    return {status:response.status,body};
  }
  const select = await action('setReferenceCategories',{choices:[{refId:view.refs[1].id,category}]});
  assert.equal(select.status,200,JSON.stringify(select.body));
  const pick = await action('setSlotRefs',{index:2,refIds:[view.refs[1].id]});
  assert.equal(pick.status,200,JSON.stringify(pick.body));
  assert.equal(view.slots[1].category,'产品对比');
  const duplicate = await action('prompt',{index:2,category,prompt:'不同角度展示底座的固定方法'});
  assert.ok([409,422].includes(duplicate.status),JSON.stringify(duplicate.body));
  assert.equal(renders,0);
  assert.ok(previous.some(slot=>slot.index===3 && slot.prompt==='对比颜色'));
  duplicatePlan = false;
  assert.equal((await action('prompt',{index:2,category,prompt:'比较底座尺寸'})).status,200);
  const preview = await action('generate',{index:2,prompt:view.slots[1].prompt});
  assert.equal(preview.status,200,JSON.stringify(preview.body));
  assert.equal(view.slots[1].review,undefined);
  assert.equal(renders,1);
  assert.equal((await readProject(book.file,{readOnly:true})).imageStudio.slots[0].confirmedFile,name);
});
