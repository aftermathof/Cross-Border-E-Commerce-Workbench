import test from 'node:test';
import assert from 'node:assert/strict';
import { access, copyFile, readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as generation from '../skills/image-generation/scripts/engine.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { createProject, commitProject, readProject, readStudioImage } from '../lib/project-workbook.js';
import { runCaseAction } from '../lib/case-library.js';
import { execute } from '../skills/wo-mercado-workbench/scripts/run.js';

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
const productPhoto = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNkYGhgYGBgYgADAAWqAITDD4JjAAAAAElFTkSuQmCC','base64');

test('手填提示词直接生成，点击前和出图期间的资料更新均保留',async t=>{
  const root=await mkdtemp(join(tmpdir(),'wb-direct-render-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book=await createProject({projectsDir:root,name:'样品',market:'br',category:'MLB5412',price:120});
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
  const book = await createProject({projectsDir:root,name:'支架',market:'br',category:'MLB5412',price:120});
  const pngs = execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-c',[
    'import base64, io',
    'from PIL import Image',
    'for i in range(7):',
    ' b=io.BytesIO(); Image.new("RGB",(2,2),(i*30,32,64)).save(b,"PNG"); print(base64.b64encode(b.getvalue()).decode())'
  ].join('\n')],{encoding:'utf8',windowsHide:true}).trim().split(/\s+/u);
  const digest = data=>createHash('sha256').update(Buffer.from(data,'base64')).digest('hex');
  const versions = [0,1,2,3,4,5];
  const labels = ['左侧柔光','俯拍','侧面','底部留白','末批黄铜标签','新增竖线','换版斜切窗'].map((v,i)=>v+'-fixture-'+i);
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
  const run = async (operation,{images,prompt,cwd})=>{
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
    for (const label of labels) assert.equal(prompt.includes(label),expected.includes(label),label);
    if (operation==='render') {
      assert.ok(prompt.includes(hand));
      compositions.push('出图');
      const file=join(cwd,'native.png');
      await writeFile(file,pixel);
      return {file,directory:cwd};
    }
    if (prompt.includes('conflictIndex=0')) {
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
  const choose=(i,selected)=>({refId:ids[i],category:'主图',selected});
  await act('setReferences',{choices:[choose(5,false)]});
  expected=labels.slice(0,5);
  await act('prompt',{});
  assert.ok(view.slots[0].prompt.endsWith(labels[4]));
  assert.deepEqual(batches,[labels.slice(0,4),[labels[4]]]);
  await act('setReferences',{choices:[choose(1,false),choose(5,true)]});
  expected=[labels[0],...labels.slice(2,6)];
  await act('optimize',{prompt:hand,suggestion:'拉远镜头'});
  assert.ok(view.slots[0].prompt.endsWith(labels[5]));
  assert.deepEqual(batches.at(-1),[labels[5]]);
  await act('setReferences',{choices:[choose(3,false),choose(1,true)]});
  versions[0]=6;
  expected=[labels[6],labels[1],labels[2],labels[4],labels[5]];
  await act('generate',{prompt:hand});
  assert.equal(view.slots[0].prompt,hand);
  assert.deepEqual(view.slots[0].refs,[ids[0],ids[1],ids[2],ids[4],ids[5]]);
  assert.deepEqual(batches,[labels.slice(0,4),[labels[4]],[labels[5]],[labels[6]]]);
  assert.deepEqual(compositions,['选题','反推','优化','出图']);
});

test('反推时本品资料更新，保留原稿和逐图分析并用新资料重组',async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-recompose-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const b = await createProject({projectsDir:root,name:'相机',market:'br',category:'MLB5412',price:120});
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
        await commitProject(b.file,{expectedRevision:before.revision,append:{'本品资料':[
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
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'prompt',index:1,revision:initial.revision})});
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

test('参考图批量变更一次写入，重试与旧版本冲突不覆盖新选择', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-reference-choices-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project = await createProject({projectsDir:root,name:'批量选图',market:'br',category:'MLB5412',price:120});
  const id = 'MLB1234567890', category = '产品对比';
  const listing = {id:'a',batch:project.project.batch,站点:'br',商品ID:id,平台:'美客多',标题:'Camera',
    链接:'https://produto.mercadolivre.com.br/MLB-1234567890-camera',主图及轮播图:['https://http2.mlstatic.com/camera.png']};
  const before = await commitProject(project.file,{expectedRevision:project.revision,append:{'官网竞品':[listing]}});
  let lists = 0;
  const cases = async action=>{
    assert.equal(action,'list');
    lists++;
    return {cases:[{id:'case1',platform:'mercadolibre',productId:id,archivedImages:[{key:'own:sample:1',sha256:'sha'}]}]};
  };
  const server = createWorkbenchApp({root,cases}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url = 'http://127.0.0.1:'+server.address().port+'/api/v2/projects/'+encodeURIComponent(project.id)+'/images';
  const initial = await (await fetch(url+'/workbook')).json();
  const local = initial.refs.find(ref=>!ref.libraryOnly).id;
  const library = initial.refs.find(ref=>ref.libraryOnly).id;
  const off = {refId:local,category,selected:false};
  const payload = {action:'setReferences',revision:initial.revision,choices:[{...off,selected:true},off,{...off,refId:library}]};
  function post(body) {
    return fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  }
  const listCount = lists;
  const result = await post(payload);
  assert.equal(result.status,200);
  const saved = await result.json();
  assert.equal(lists-listCount,1);
  assert.ok(saved.refs.every(ref=>!ref.selected && ref.category==='主图'));
  const firstSave = await readProject(project.file,{readOnly:true});
  assert.equal(firstSave.revision,before.revision+1);
  assert.equal((await post(payload)).status,200);
  assert.equal((await post({...payload,choices:[{...off,selected:true}]})).status,409);
  assert.equal((await post({...payload,revision:saved.revision,choices:[{...off,selected:true},{...off,refId:'missing'}]})).status,422);
  const reopened = await readProject(project.file,{readOnly:true});
  assert.equal(reopened.revision,firstSave.revision);
  assert.deepEqual(reopened.imageStudio.referenceChoices,firstSave.imageStudio.referenceChoices);
  assert.equal(reopened.imageStudio.referenceChoices[local].selected,false);
});

test('首图固定，旧合并类按像素复判；同类库图优先并保留已选竞品图',async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-priority-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProject({projectsDir:root,name:'图库优先',market:'br',category:'MLB5412',price:120});
  const cdn = 'https://http2.mlstatic.com/cover.png';
  const listing = {id:'a',batch:book.project.batch,站点:'br',商品ID:'MLB1234567890',平台:'美客多',标题:'Camera',
    链接:'https://produto.mercadolivre.com.br/MLB-1234567890-camera',主图及轮播图:[cdn]};
  const saved = await commitProject(book.file,{expectedRevision:book.revision,append:{'官网竞品':[listing]}});
  const reads = [], sources = [], inspected = [];
  const cases = async(action,data)=>{
    if(action==='list') return {cases:[{id:'example',platform:'amazon',kind:'competitor',archivedImages:[
      {key:'position:1',sha256:'file-a',imageCategory:'主图'},
      {key:'position:2',sha256:'file-a',imageCategory:'主图'}]}]};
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
  assert.deepEqual(view.slots.map(slot=>slot.category),['主图','产品展示','产品展示','产品对比','产品对比','产品对比','用户体验','用户体验','用户体验']);
  const current=view.refs.find(ref=>!ref.archived).id;
  await commitProject(book.file,{expectedRevision:saved.revision,imageStudio:{slots:view.slots.map(s=>({index:s.index,category:'主图与产品展示',refs:[],prompt:''})),
    referenceChoices:{[current]:{category:'主图与产品展示',selected:false}}}});
  view=await get();
  const action=async(action,data={})=>{
    const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,revision:view.revision,...data})});
    view=await res.json();
    assert.equal(res.status,200,JSON.stringify(view));
  };
  assert.equal(view.refs.find(r=>r.id===current).selected,false);
  await action('setReference',{refId:current,category:'',selected:true});
  await action('setReference',{refId:current,category:'',selected:false});
  await action('classify');
  assert.deepEqual(inspected,view.refs.filter(r=>r.galleryPosition===2).map(r=>r.id));
  assert.equal(view.refs.find(r=>r.id===current).selected,false);
  await action('setReference',{refId:current,category:'主图',selected:true});
  await action('prompt',{index:1});
  assert.deepEqual(sources.pop(),['品类库','当前竞品']);
  assert.equal(reads.length,2);
  await action('setReferences',{choices:view.refs.filter(r=>r.archived).map(r=>({refId:r.id,category:r.category,selected:false}))});
  await action('prompt',{index:1});
  assert.deepEqual(sources.pop(),['当前竞品']);
});

test('逐图确认、改稿和归档可独立于文字流程，已确认的原图随 XLSX 恢复', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-image-suite-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project = await createProject({projectsDir:root,name:'相机',market:'br',category:'MLB5412',price:120,facts:[{field:'颜色',value:'黑色'}]});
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
  await action('generate',{index:3,prompt:'第二张'},422);
  const beforeClassify = view.revision;
  await action('classify');
  const refId = view.refs[1].id;
  assert.equal(view.refs[1].category,display);
  assert.equal(view.refs[1].selected,true);
  await action('setReference',{refId,category:display,selected:true,revision:beforeClassify},409);
  // A selection saved during a copy workflow must survive its independent workbook commit.
  const translated = await execute({action:'translate',file:project.file,root},null,{ask:async()=>{
    await action('setReference',{refId,category:comparison,selected:true});
    return {translations:[{id:1,text:'相机'},{id:2,text:'相机'}]};
  }});
  assert.equal(translated.sheets.官网竞品[0].中文译文.标题.text,'相机');
  view = await (await fetch(url)).json();
  assert.equal(view.refs[1].category,comparison);
  assert.equal(view.refs[1].selected,true);
  await action('slotCategory',{index:2,category:comparison});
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
  assert.equal(view.refs[1].archived,true);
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
  // Rewording the same topic, a model-reported synonym, and exhaustion must all stop before rendering.
  await action('prompt',{index:3,category:comparison,prompt:'改一下配色图的背景'},'blocked');
  assert.equal((await (await fetch(url)).json()).slots[2].category,display);
  proposed = '黑色与银色外观';
  conflict = 2;
  await action('prompt',{index:3,category:comparison,prompt:'换种说法对比外观配色'},'blocked');
  assert.ok(plans.at(-1).priorSlots.some(prior => prior.index===2 && prior.topic==='机身配色'));
  conflict = 0;
  proposed = '';
  await action('prompt',{index:3,category:comparison,prompt:'没有独立维度'},'blocked');
  assert.equal(version,beforeDuplicates);

  proposed = '机身尺寸';
  await action('prompt',{index:3,category:comparison});
  assert.equal(view.slots[2].category,comparison);
  assert.deepEqual(view.slots[2].refs,[refId]);
  await action('slotCategory',{index:3,category:display});
  assert.ok(!view.slots[2].prompt && !view.slots[2].preview);
  await action('slotCategory',{index:3,category:comparison});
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
  assert.ok(!view.refs[1].archived && !view.slots[1].archived);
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
  await action('setReference',{refId:manual,category:experience,selected:false});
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
  assert.equal(saved.refs.find(ref=>ref.id===unreadable).readError,'图库连接已关闭');
  assert.equal(saved.refs.find(ref=>ref.id===uncertain).classificationError,'逐张复核仍未给出有效类别');
  const fresh = saved.refs.filter(ref=>!ref.category && !ref.readError && !ref.classificationError).map(ref=>ref.id);
  nextFailure=Object.assign(Error('模型未登录'),{status:401,partialClassifications:[{id:fresh[0],category:display}]});
  await action('classify',{refIds:fresh.slice(0,4)},false);
  view = await reload();
  assert.equal(view.refs.find(ref=>ref.id===fresh[0]).category,display);
  assert.equal(view.refs.find(ref=>ref.id===fresh[1]).category,'');
  assert.equal(view.refs.find(ref=>ref.id===fresh[1]).classificationError,undefined);
  nextFailure=Error('模型连接失败');
  await action('classify',{},false);
  assert.deepEqual(await (await fetch(url+'/activity')).json(),{activity:null});
  assert.deepEqual((await reload()).refs,view.refs);
  while (view.refs.some(ref=>!ref.category)) await action('classify');
  assert.ok(batches.every(ids=>ids.length<=4));
  assert.ok(view.refs.every(ref=>!ref.readError && !ref.classificationError));
  assert.ok(view.refs.every(ref => ref.id===manual ? ref.category==='主图' && !ref.selected : ref.category===display && ref.selected));
});

test('老项目已确认图可读回，缺失的主题记录仍以历史提示词和实际图片参与判重', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-studio-legacy-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book = await createProject({projectsDir:root,name:'存量项目',market:'br',category:'MLB5412',price:120});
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
  const select = await action('setReference',{refId:view.refs[1].id,category,selected:true});
  assert.equal(select.status,200,JSON.stringify(select.body));
  assert.equal(view.slots[1].category,'产品展示');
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
