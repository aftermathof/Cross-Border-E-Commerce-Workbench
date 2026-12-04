import { test } from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { exampleTitle, examplePoints, exampleDescription } from './fixtures/listing-material.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { runCaseAction } from '../lib/case-library.js';

const point = { text: '按用途区分档位', scope: '可调速机型', stages: ['bullets'] };

test('不同本品复用文件名仍分别入库，补链接及跨角色重入库更新原页', async t => {
  const {run} = await sandbox(t);
  const own = (projectUid,revision,title,url='') => run('archiveOwn',{
    ...base,kind:'own',platform:'mercadolibre',projectId:'same-filename',projectUid,projectRevision:revision,
    productId:url?'MLB12345678':'',url,title,
    ownVersion:{id:projectUid+'-'+revision,confirmed:true,title,bullets:base.bullets,description:base.description}
  });
  const url = 'https://produto.mercadolivre.com.br/MLB-12345678-fan';
  const a = await own('a'.repeat(32),1,'First');
  const b = await own('b'.repeat(32),1,'Second');
  assert.notEqual(a.id,b.id);
  const linked = await own('a'.repeat(32),2,'Published',url);
  assert.equal(linked.id,a.id);
  const peer = {...base,platform:'mercadolibre',productId:'MLB12345678',url,title:'Latest on site'};
  const reclassified = await run('archiveCompetitor',peer);
  assert.equal(reclassified.id,a.id);
  assert.equal(reclassified.sheet,a.sheet);
  const updated = await run('archiveCompetitor',{...peer,title:'Revised on site'});
  assert.equal(updated.sheet,a.sheet);
  assert.deepEqual((await run('list',base)).cases.map(c=>c.title).sort(),['Revised on site','Second']);
  const sameProduct = await own('c'.repeat(32),1,'Latest approved',url);
  assert.equal(sameProduct.sheet,a.sheet);
  assert.equal(sameProduct.id,a.id);
  assert.equal((await run('list',base)).cases.length,2);
});

test('旧库同商品两页的已启用规则停用，补第二件同栏引文可恢复', async t => {
  const {run} = await sandbox(t);
  const peer = {...base,platform:'mercadolibre',productId:'MLB12345678',
    url:'https://produto.mercadolivre.com.br/MLB-12345678-fan'};
  const first = await run('archiveCompetitor',peer);
  const extraId = 'own:'+'c'.repeat(32);
  const rule = {id:'old-rule',stage:'title',text:'写明产品名',scope:'同类产品',
    support:[first.id,extraId].map(caseId=>({caseId,quote:'Portable fan'})),counterexamples:[],status:'approved'};
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'import json,sys','from openpyxl import load_workbook',
    'w=load_workbook(sys.argv[1]); s=w.copy_worksheet(w.active); data=json.loads(s["C1"].value)',
    'data.update(id=sys.argv[2],kind="own",versionId="v1",projectId="P"); s["C1"]=json.dumps(data)',
    'r=w.create_sheet("写作规则"); r["F1"]=json.dumps({"rules":[json.loads(sys.argv[3])],"fingerprint":"old"})',
    'w.save(sys.argv[1]); w.close()'
  ].join('\n'),first.workbookPath,extraId,JSON.stringify(rule)]);
  assert.equal((await run('ruleList',base)).rules[0].available,false);
  assert.deepEqual((await run('select',{...base,stage:'title'})).rules,[]);
  await assert.rejects(run('rulePropose',{...base,rules:[rule],fingerprint:'duplicate'}),/原文/);
  const second = await run('archiveCompetitor',base);
  const fixed = {...rule,support:[rule.support[0],{caseId:second.id,quote:'Portable fan'}]};
  await run('rulePropose',{...base,rules:[fixed],fingerprint:'new'});
  assert.deepEqual((await run('select',{...base,stage:'title'})).rules.map(r=>r.id),[rule.id]);
  await run('archiveCompetitor',{...peer,title:'Edited original'});
  assert.equal((await run('list',base)).cases.length,2);
  assert.deepEqual((await run('select',{...base,stage:'title'})).rules,[]);
});

test('品类规则有两件商品同栏原文即可引用，重复提交不添行，依据缺失时停用', async t => {
  const {run} = await sandbox(t);
  const category = {market:'br',categoryId:'MLB123'};
  assert.deepEqual(await run('ruleList',category), {rules:[],fingerprint:''});
  const ids = await Promise.all(['B000000123','B000000124'].map(async productId => {
    return (await run('archiveCompetitor',{...base,productId,url:'https://www.amazon.com/dp/'+productId})).id;
  }));
  const rule = {stage:'bullets',text:'介绍调速后给出使用场景',scope:'可调速机型',
    support:ids.map(caseId => ({caseId,quote:'Adjustable speed'})),counterexamples:[]};
  const propose = (rules,fingerprint) => run('rulePropose',{...category,rules,fingerprint});
  await assert.rejects(propose([{...rule,support:rule.support.slice(0,1)}],'first'),/至少两件不同商品的同栏原文/);
  await assert.rejects(propose([{...rule,support:[rule.support[0],rule.support[0]]}],'first'),/至少两件不同商品的同栏原文/);
  await assert.rejects(propose([{...rule,stage:'title'}],'first'),/原文/);
  const saved = (await propose([rule],'second')).rules[0];
  assert.equal(Object.hasOwn(saved,'status'),false);
  assert.equal(saved.available,true);
  const {workbookPath} = await run('workbookPath',category);
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'from openpyxl import load_workbook','import sys,json',
    'w=load_workbook(sys.argv[1]); s=w["写作规则"]',
    'assert [c.value for c in s[1][:5]]==["适用环节","写法","适用范围","支持案例及原文","反例及原文"]',
    'assert s.max_column==6 and s.column_dimensions["F"].hidden and "status" not in json.loads(s["F1"].value)["rules"][0]',
    'w.close()'
  ].join('\n'),workbookPath]);
  const selected = stage => run('select',{...category,stage}).then(result=>result.rules);
  assert.deepEqual(await selected('bullets'),[saved]);
  await propose([{...rule,scope:'新建议范围'}],'third');
  assert.deepEqual(await selected('bullets'),[saved]);
  assert.deepEqual(await selected('title'),[]);
  assert.deepEqual((await run('ruleList',{...category,market:'mx'})).rules,[]);
  await run('remove',{...category,id:ids[1]});
  assert.deepEqual(await selected('bullets'),[]);
  assert.equal((await run('ruleList',category)).rules[0].available,false);
});
const base = {
  kind: 'competitor', platform: 'amazon-us', productId: 'B000000123', market: 'br',
  categoryId: 'MLB123', categoryName: '手持风扇', localName:'Ventilador portátil', url: 'https://www.amazon.com/dp/B000000123',
  title: 'Portable fan', bullets: ['Adjustable speed'], description: 'Desk or travel use',
  gaps: { images: '原页未显示图片' }, sourceEvidence: '详情页截图 A，第 1 页',
  salesEvidence: { value: 1000, raw: '1K+ bought in past month', source: '页面销售标记 A',
    period: '30d', comparison: { platform: 'amazon-us', market: 'us', categoryId: 'MLB123',
      period: '30d', basis: '同批美国站 12 款手持风扇中，近月购买下限最高，见清单 A' } },
  points: [point], functions: ['调速'], uses: ['桌面'], price: 90, priceType:'current', priceCurrency:'BRL',
  priceSource:'美国站页面已切换 BRL，当前规格显示的实际售价'
};

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-cases-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { casesDir: join(dir, 'cases'), previewDir: join(dir, 'previews') };
  return { dir, options, run: (action, payload) => runCaseAction(action, payload, options) };
}

// 24-bit uncompressed bitmap. A wide and a tall source distinguish the two image anchors.
function bmp(width, height) {
  const stride = (width * 3 + 3) & ~3;
  const bytes = Buffer.alloc(54 + height * stride, 0);
  bytes.write('BM'); bytes.writeUInt32LE(bytes.length, 2); bytes.writeUInt32LE(54, 10);
  bytes.writeUInt32LE(40, 14); bytes.writeInt32LE(width, 18); bytes.writeInt32LE(height, 22);
  bytes.writeUInt16LE(1, 26); bytes.writeUInt16LE(24, 28); return bytes;
}

test('竞品逐条入库，按精简字段归档，重试只保留一个商品', async t => {
  const { dir, options, run } = await sandbox(t);
  const image1 = join(dir, 'wide.bmp'), image2 = join(dir, 'tall.bmp');
  await writeFile(image1, bmp(800, 400)); await writeFile(image2, bmp(400, 800));
  const input = { ...base, offerId:'offer-123', selectedVariants:['Blue'],
    salesEvidence:{...base.salesEvidence,unit:'下限',scope:'商品链接',capturedAt:'2026-12-04'},
    description:'Desk or travel use\nTwo settings.', gaps: {}, images: [
    { path: image1, role: 'gallery' }, { path: image2, role: 'detail' }] };
  const inspectLayout = file => execFileSync(process.env.WORKBENCH_PYTHON || 'python', ['-X','utf8','-c', [
    'from openpyxl import load_workbook',
    'import sys',
    'w=load_workbook(sys.argv[1]); s=w.active',
    'assert s.title=="Portable fan" and s.column_dimensions["C"].hidden',
    'cells=[c for row in s.iter_rows(max_col=2) for c in row if c.value is not None]',
    'assert all(c.font.name=="仓耳今楷01-27533 W04" and c.font.sz==12 for c in cells)',
    'assert all(c.alignment.horizontal=="left" and c.alignment.vertical=="center" and c.alignment.wrap_text for c in cells)',
    'assert [s[a].fill.fgColor.rgb[-6:] for a in ["A1","A2","A3"]] == ["153452","C0E6F5","FFFFFF"]',
    'fields={label:value for label,value in s.iter_rows(max_col=2,values_only=True) if label}',
    'assert fields["末级类目"]=="Ventilador portátil / 手持风扇" and fields["标题"]=="Portable fan" and "详细描述" not in fields',
    'assert list(fields)==["来源站点","适用市场","末级类目","在售链接","实际价格","标题","五点描述","所选规格"]',
    'assert fields["所选规格"]=="Blue"',
    'assert all(c.value not in ["P1","B000000123","MLB123"] for c in cells)',
    'assert [im.anchor._from.row for im in s._images] == sorted(im.anchor._from.row for im in s._images)',
    'assert all(s.row_dimensions[im.anchor._from.row+1].height >= im.height*.75 for im in s._images)',
    'w.close()'
  ].join('\n'),file]);
  await assert.rejects(run('preview', input), /操作无效/);
  await assert.rejects(access(options.casesDir));
  const saved = await run('archiveCompetitor', input);
  inspectLayout(saved.workbookPath);
  const archived = (await run('list',base)).cases[0];
  assert.equal(archived.offerId,input.offerId);
  assert.deepEqual(archived.salesEvidence,input.salesEvidence);
  assert.equal(saved.duplicate, false); assert.match(saved.workbookPath, /巴西[\\/]Ventilador portátil_手持风扇\.xlsx$/u);
  assert.equal((await run('archiveCompetitor', input)).duplicate, true);
  const zip = await JSZip.loadAsync(await readFile(saved.workbookPath));
  assert.equal(zip.file(/^xl\/worksheets\/sheet\d+.xml$/u).length, 2);
  const media = zip.file(/^xl\/media\/image\d+\.png$/u);
  assert.equal(media.length, 0);
  assert.match(await zip.file('xl/styles.xml').async('string'), /仓耳今楷01-27533 W04/);
  const selected = await run('select', { ...base, stage: 'bullets', functions: ['调速'], price: 95 });
  assert.equal(selected.cases[0].id, saved.id);
  assert.equal(selected.cases[0].points[0].id, 'source-bullets');
  for (const filters of [{stage:'description'}, {market:'mx'}, {categoryId:'MLB999'}, {selectedIds:[]}, {price:500}]) {
    assert.deepEqual((await run('select', { ...base, stage:'bullets', ...filters })).cases, []);
  }
});

test('竞品可在出库后再次入库，移除最后一项时不创建排除记录',async t=>{
  const {run,dir}=await sandbox(t);
  const img=join(dir,'auto.bmp'); await writeFile(img,bmp(100,200));
  const input={...base,parameters:['三档调速'],images:[{path:img,role:'gallery'}],gaps:{},salesEvidence:{...base.salesEvidence,
    comparison:{...base.salesEvidence.comparison,peers:[{productId:base.productId,raw:'1K+',value:1000,source:base.url},
      {productId:'B000000122',raw:'100+',value:100,source:'https://www.amazon.com/dp/B000000122'}]}}};
  const [one,two]=await Promise.all([run('archiveCompetitor',input),run('archiveCompetitor',input)]);
  assert.notEqual(one.duplicate,two.duplicate);
  const id=one.id;
  const peer={...input,productId:'B000000124',url:'https://www.amazon.com/dp/B000000124',salesEvidence:{...input.salesEvidence,
    comparison:{...input.salesEvidence.comparison,peers:input.salesEvidence.comparison.peers.map(r=>r.productId===base.productId?{...r,productId:'B000000124'}:r)}}};
  const saved=await run('archiveCompetitor',{...peer,description:'',gaps:{description:'官网没有描述区正文'},
    points:[{...point,stages:['bullets','description']}]});
  const selectPeer={...base,selectedIds:[saved.id]};
  assert.deepEqual((await run('select',{...selectPeer,stage:'description'})).cases,[]);
  assert.deepEqual((await run('select',{...selectPeer,stage:'bullets'})).cases[0].points[0].stages,['bullets']);
  await assert.rejects(run('archiveCompetitor',{...input,kind:'own'}),/竞品/);
  const locked=join((await import('node:path')).dirname(saved.workbookPath),'~$'+(await import('node:path')).basename(saved.workbookPath));
  await writeFile(locked,'excel');
  await assert.rejects(run('remove',{...base,id}),{code:'WORKBOOK_LOCKED'});
  await rm(locked);
  assert.equal((await run('remove',{...base,id})).removed,true);
  const list=await run('list',base);
  assert.deepEqual(list.cases[0].parameters,['三档调速']);
  assert.deepEqual(list.cases.map(c=>c.id),[saved.id]);
  assert.equal((await run('remove',{...base,id})).removed,false);
  const again=await run('archiveCompetitor',input);
  assert.equal(again.duplicate,false);
  assert.equal(again.id,id);
  assert.equal((await run('remove',{...base,id})).removed,true);
  const last=await run('remove',{...base,id:saved.id});
  assert.equal(last.removed,true);await assert.rejects(access(saved.workbookPath));
  assert.deepEqual(await run('list',base),{cases:[],methods:[]});
  assert.deepEqual(await run('list',{market:'br',categoryId:'MLB999'}),{cases:[],methods:[]});
  assert.equal((await run('remove',{...base,id:'amazon-us:B000000777'})).removed,false);
  await assert.rejects(access(join(dir,'cases','.removed')), {code:'ENOENT'});
});

test('Windows 短暂阻止替换工作簿时原位重试，不丢失已有商品', {skip:process.platform!=='win32'}, async t => {
  const {run}=await sandbox(t);
  const first=await run('archiveCompetitor',base);
  const holder=spawn(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-u','-c',[
    'import ctypes,sys,time','from pathlib import Path','from ctypes import wintypes',
    'p=Path(sys.argv[1]); k=ctypes.windll.kernel32',
    'k.CreateFileW.restype=wintypes.HANDLE;k.CloseHandle.argtypes=[wintypes.HANDLE]',
    'handle=k.CreateFileW(str(p),0x80000000,1,None,3,0,None)',
    'assert handle not in (None,wintypes.HANDLE(-1).value);print("ready",flush=True)',
    'deadline=time.monotonic()+8',
    'while not any(p.parent.glob(".case-*.xlsx")) and time.monotonic()<deadline: time.sleep(.005)',
    'time.sleep(.25);k.CloseHandle(handle)'
  ].join('\n'),first.workbookPath],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  t.after(()=>holder.kill());
  const [ready]=await once(holder.stdout,'data');
  assert.match(ready.toString(),/ready/);
  const second=await run('archiveCompetitor',{...base,productId:'B000000124',url:'https://www.amazon.com/dp/B000000124'});
  assert.equal(second.workbookPath,first.workbookPath);
  assert.equal((await run('list',base)).cases.length,2);
});

test('双市场独立类目表：同时提交两个商品、重复入库及相同中文类目名', async t => {
  const {run} = await sandbox(t);
  const saveOne = p => run('archiveCompetitor',p);
  const mx = {...base, market:'mx', categoryId:'MLM17', salesEvidence:{...base.salesEvidence,
    comparison:{...base.salesEvidence.comparison,categoryId:'MLM17'}}};
  const [a,b,repeat] = await Promise.all([saveOne(mx),saveOne({...mx,productId:'B000000124',
    url:'https://www.amazon.com/dp/B000000124'}),saveOne(mx)]);
  assert.equal(a.workbookPath,b.workbookPath); assert.equal(a.workbookPath,repeat.workbookPath);
  assert.notEqual(a.duplicate,repeat.duplicate); assert.notEqual(a.sheet,b.sheet);
  assert.match(a.workbookPath,/墨西哥[\\/]Ventilador portátil_手持风扇\.xlsx$/u);
  assert.equal((await run('list',mx)).cases.length,2);
  const other = await saveOne({...mx, categoryId:'MLM18', salesEvidence:{...mx.salesEvidence,
    comparison:{...mx.salesEvidence.comparison,categoryId:'MLM18'}}});
  assert.match(other.workbookPath,/墨西哥[\\/]Ventilador portátil_手持风扇（MLM18）\.xlsx$/u);
});

test('一键入库拒绝未完成、缺少确认、过期请求与错误链接；正式写库后可重试同步项目',async t => {
  const {run,options} = await sandbox(t);
  const {runCaseWorkflow} = await import('../skills/workflow/case-actions.js');
  const book = {id:'draft-project',revision:24,project:{market:'BR',categoryId:'MLB123',categoryName:'手持风扇',
    localName:'Ventilador portátil',price:88,currency:'BRL',flow:'description'},stages:{},
    sheets:{本品资料:[{field:'电压',value:'220 V'}],版本记录:[],案例引用:[],本品复盘:[]}};
  for(const [key,sheet,value] of [['title','标题',exampleTitle],['points','五点',examplePoints],['description','详细描述',exampleDescription]]){
    book.stages[key]={status:'confirmed',revision:24};
    book.sheets[sheet]=[{id:'current',...value,version:'latest-'+key}];
  }
  let syncFails=true;
  const ctx = {book,cases:run,ask:async()=>({observations:[],changes:[],suggestions:[],gaps:[]}),save:async ({append})=>{
    if(syncFails) throw Error('项目写入暂时失败');
    for(const [sheet,rows] of Object.entries(append)) for (const row of rows) {
      book.sheets[sheet]=[...book.sheets[sheet].filter(item=>item.id!==row.id),row];
    }
    return book;
  }};
  const input={confirmed:true,expectedRevision:24,url:''};
  const archive=(data=input)=>runCaseWorkflow('caseArchiveOwn',data,ctx);
  await assert.rejects(archive(),/第六步|定稿/);
  book.project.flow='complete';
  for(const stage of ['title','points','description']){
    book.stages[stage].status='draft';
    await assert.rejects(archive(),/确认/);
    book.stages[stage].status='confirmed';
  }
  await assert.rejects(archive({...input,confirmed:false}),/确认/);
  await assert.rejects(archive({...input,expectedRevision:23}),/刷新|更新/);
  await assert.rejects(archive({confirmed:true}),/刷新|版本/);
  for(const key of ['externalDirty','pendingChanges']) {
    book[key]=true;
    await assert.rejects(archive(),/刷新|更新|修改/);
    book[key]=false;
  }
  await assert.rejects(archive({...input,url:'https://articulo.mercadolibre.com.mx/MLM-123-demo'}),/链接|市场/);
  await assert.rejects(archive({...input,url:'https://www.mercadolivre.com.br/'}),/链接|标识/);
  await assert.rejects(runCaseWorkflow('caseConfirm',{previewId:'old',confirmed:true},ctx),/操作无效/);
  await assert.rejects(runCaseWorkflow('casePreview',input,ctx),/操作无效/);
  await assert.rejects(access(options.casesDir),{code:'ENOENT'});
  await assert.rejects(archive(),/项目写入暂时失败/);
  assert.equal((await run('list',base)).cases.length,1);
  assert.equal(book.sheets.案例引用.length,0);
  syncFails=false;
  const synced=await archive();
  assert.equal(synced.duplicate,true);
  assert.equal(book.sheets.案例引用[0].status,'已入库');
  assert.equal(book.sheets.案例引用[0].caseId,synced.id);
  await assert.rejects(access(options.previewDir),{code:'ENOENT'});
});

test('独立 Node CLI 通过 stdin 列出指定市场类目',async t => {
  const {options} = await sandbox(t);
  const {execFileSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const data = execFileSync(process.execPath,[fileURLToPath(new URL('../lib/case-library.js',import.meta.url)),'list'],{
    input:JSON.stringify({market:'br',categoryId:'MLB123'}),encoding:'utf8',
    env:{...process.env,WORKBENCH_CASES_DIR:options.casesDir,WORKBENCH_CASE_PREVIEW_DIR:options.previewDir}});
  assert.deepEqual(JSON.parse(data),{cases:[],methods:[]});
});

test('仅经来源核实且币种相同的折后价参与默认选择，缺项和划线价可逐案手选',async t=>{
  const {run}=await sandbox(t);
  for(const [i,extra] of [{priceType:'original'},{priceSource:''},{priceCurrency:'USD'}].entries()){
    const productId='B00000022'+i;
    const saved=await run('archiveCompetitor',{...base,...extra,productId,url:'https://www.amazon.com/dp/'+productId});
    const entry=(await run('list',base)).cases.find(item => item.id === saved.id);
    if(i<2){assert.equal(entry.price,null);assert.equal(entry.priceStatus,'折后价待核实');}
  }
  assert.deepEqual((await run('select',{...base,stage:'bullets',price:89})).cases,[]);
  const all=(await run('list',base)).cases;
  assert.equal(all.length,3);assert.equal((await run('select',{...base,selectedIds:all.map(c=>c.id)})).cases.length,3);
});

test('本品直接入库匹配确认稿且无需销量验证，保留无链接价格；竞品允许原始销量证据', async t => {
  const { run } = await sandbox(t);
  const own = { ...base, kind:'own', platform:'mercadolibre', projectId:'unpublished-project',projectRevision:3,
    url:'',productId:'',ownVersion:{id:'v3', confirmed:true, title:base.title, bullets:base.bullets, description:base.description} };
  await assert.rejects(run('archiveOwn',{ ...own, title:'Draft' }), /匹配/);
  const archive = await run('archiveOwn',own);
  const snapshot=(await run('list',own)).cases[0];
  assert.equal(snapshot.id,archive.id);
  assert.equal(snapshot.price,90);
  assert.equal((await run('select',{...base,stage:'bullets',price:90})).cases[0].id, archive.id);
  assert.deepEqual((await run('select',{...base,stage:'bullets',price:500})).cases,[]);
  const competitor = await run('archiveCompetitor',{...base,salesEvidence:{raw:'销量未知周期',source:base.url}});
  const saved = (await run('list',base)).cases.find(item => item.id === competitor.id);
  assert.equal(saved.salesEvidence.raw,'销量未知周期');
  assert.equal((await run('remove',{...own,id:archive.id})).removed,true);
});

test('本品新版只更新该商品页，迟到的旧请求不能回滚，逐版本栏目复盘保存在同一本品类簿', async t => {
  const {run} = await sandbox(t);
  const archive = async revision => {
    const version='v'+revision;
    const listing = {title:'最终标题 ' + version, bullets:['要点 '+version], description:'详细描述 '+version};
    return run('archiveOwn',{...base,...listing,kind:'own',platform:'mercadolibre',productId:'MLB12345678',
      projectId:'P',projectRevision:revision,url:'https://produto.mercadolivre.com.br/MLB-12345678-fan',
      ownVersion:{id:version,confirmed:true,...listing}});
  };
  const archived=await archive(1), updated=await archive(3);
  assert.equal(updated.sheet,archived.sheet);
  assert.equal(updated.workbookPath,archived.workbookPath);
  assert.equal(archived.updated,false);
  assert.equal(updated.updated,true);
  assert.equal(updated.duplicate,false);
  const repeated = await archive(3);
  assert.equal(repeated.duplicate,true);
  assert.equal(repeated.updated,false);
  await assert.rejects(archive(2),/更新|过期/);

  const method = {id:'review-1',caseId:updated.id,projectId:'P',version:'v1',stage:'title',
    changes:['调整顺序'],suggestions:['按场景排序'],gaps:[],historyStatus:'已关联改稿',url:base.url};
  const upsert = entry => run('methodUpsert',{...base,method:entry});
  // A late review of an older archive must stay below the newer version.
  await upsert({...method,id:'review-3',version:'v3'});
  await upsert(method);
  await upsert({...method,suggestions:['保留先主体后场景']});
  await upsert({...method,id:'review-3',version:'v3'});
  await upsert({...method,id:'review-4',version:'v3',stage:'bullets'});
  assert.equal((await run('methodList',{...base,stage:'title'})).methods.length,2);
  const inventory = await run('list',base);
  assert.equal(inventory.cases.length,1);
  assert.equal(inventory.cases[0].versionId,'v3');
  assert.equal(inventory.cases[0].validation,undefined);
  assert.equal(inventory.methods.length,3);
  assert.deepEqual(inventory.methods.find(row=>row.id==='review-1').suggestions,['保留先主体后场景']);
  assert.deepEqual((await run('methodList',{...base,market:'mx'})).methods,[]);
  assert.deepEqual((await run('methodList',{...base,categoryId:'MLB999'})).methods,[]);
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'from openpyxl import load_workbook','import sys',
    'w=load_workbook(sys.argv[1]); assert w.sheetnames==[sys.argv[2],"迭代方法论"]',
    's=w.active; labels=[row[0] for row in s.iter_rows(max_col=1,values_only=True)]',
    'assert labels==["适用市场","末级类目","价格","标题","五点描述","详细描述","在售链接"]',
    'assert s["B1"].value=="巴西" and s["B2"].value=="Ventilador portátil / 手持风扇" and s["B3"].value=="90 BRL" and s["B4"].value=="最终标题 v3" and s["B7"].hyperlink.target.endswith("MLB-12345678-fan")',
    'assert s["B5"].value=="要点 v3" and s["B6"].value=="详细描述 v3"',
    'm=w["迭代方法论"]; assert [c.value for c in m[1][:6]]==["项目","版本","商品","栏目","优化原因与改动","可复用做法与适用条件"] and m.column_dimensions["G"].hidden',
    'assert [(r[1],r[3],r[5]) for r in list(m.values)[1:]]==[("V2（最新版）","标题","按场景排序"),("V1","标题","保留先主体后场景"),("V1（最新版）","五点描述","按场景排序")]',
    'assert m.sheet_state=="visible"; w.close()'
  ].join('\n'), updated.workbookPath, updated.sheet]);
  await run('remove',{...base,id:updated.id});
  assert.equal((await run('list',base)).methods.length,3);
});

test('更新历史本品保留嵌图，旧无价本品仍可在写作时选用', async t => {
  const {run,dir}=await sandbox(t);
  const own={...base,kind:'own',market:'br',platform:'mercadolibre',url:'',productId:'',projectId:'old-project',projectRevision:7,
    ownVersion:{id:'v7',confirmed:true,title:base.title,bullets:base.bullets,description:base.description}};
  const first=await run('archiveOwn',own);
  const image=join(dir,'original.bmp');
  await writeFile(image,bmp(160,80));
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'import sys,json','from openpyxl import load_workbook','from openpyxl.drawing.image import Image',
    'w=load_workbook(sys.argv[1]);s=w.active;c=json.loads(s["C1"].value)',
    'c.update(images=[{"role":"gallery","source":"original.bmp"}],price=None,priceStatus="折后价待核实");s["C1"]=json.dumps(c,ensure_ascii=False)',
    's.add_image(Image(sys.argv[2]),"B7");w.save(sys.argv[1]);w.close()'
  ].join('\n'),first.workbookPath,image]);
  assert.deepEqual((await run('select',{...base,stage:'title',price:90})).cases.map(c=>c.id),[first.id]);
  const updated=await run('archiveOwn',{...own,title:'Novo',projectRevision:8,ownVersion:{...own.ownVersion,id:'v8',title:'Novo'}});
  assert.equal(updated.sheet,first.sheet);
  assert.deepEqual(updated.case.images,[{role:'gallery',source:'original.bmp'}]);
  const zip=await JSZip.loadAsync(await readFile(updated.workbookPath));
  assert.equal(zip.file(/^xl\/media\/image/).length,1);
});

test('旧品类子目录迁到国家目录，原工作簿字节一致', async t => {
  const {run, options} = await sandbox(t);
  const saved = await run('archiveCompetitor',base);
  const oldDir = join(options.casesDir,'巴西','手持风扇');
  const oldPath = join(oldDir,'手持风扇.xlsx');
  const before = await readFile(saved.workbookPath);
  await mkdir(oldDir);
  await rename(saved.workbookPath,oldPath);
  const marker = join(oldDir,'~$手持风扇.xlsx');
  await writeFile(marker,'excel');
  await assert.rejects(run('workbookPath',base),{code:'WORKBOOK_LOCKED'});
  await rm(marker);
  assert.equal((await run('workbookPath',base)).workbookPath,saved.workbookPath);
  assert.deepEqual(await readFile(saved.workbookPath),before);
  await assert.rejects(access(oldDir),{code:'ENOENT'});
  assert.equal((await run('list',base)).cases[0].id,saved.id);
});

test('旧规则原位删除决定列，保留可见修改、机器数据及其他工作表，重复迁移不写文件', async t => {
  const {run,options} = await sandbox(t);
  const first = await run('archiveCompetitor',base);
  const second = await run('archiveCompetitor',{...base,productId:'B000000124',url:'https://www.amazon.com/dp/B000000124'});
  const support = [first,second].map(({id}) => ({caseId:id,quote:base.title}));
  const rule = {stage:'title',text:'标题先写主体',scope:'手持风扇',support,counterexamples:[]};
  const rules = ['pending','approved','disabled','rejected'].map(status => ({...rule,id:status,status,text:rule.text+status}));
  rules.push({...rule,id:'过期',status:'approved',counterexamples:[{caseId:first.id,quote:'旧标题已删除'}]});
  const records = {rules,fingerprint:'source-v3',metadata:'长'.repeat(14000)};
  const python = process.env.WORKBENCH_PYTHON || 'python';
  const inspect = (script,input) => execFileSync(python,['-X','utf8','-c',script.join('\n'),first.workbookPath],
    {input,encoding:'utf8'});
  inspect([
    'import sys,json','from openpyxl import load_workbook','from openpyxl.styles import Font',
    'w=load_workbook(sys.argv[1]); s=w.create_sheet("写作规则"); raw=sys.stdin.read()',
    's.append(["适用环节","写法","适用范围","支持案例及原文","反例及原文","人工决定"])',
    'for rule in json.loads(raw)["rules"]: s.append(["标题",rule["text"],rule["scope"],"证据","","历史决定"])',
    's["C2"]="用户补充的适用范围"; s["C2"].font=Font(bold=True,italic=True); s.auto_filter.ref=s.dimensions',
    's.column_dimensions["G"].hidden=True; s.column_dimensions["G"].width=18',
    'for i in range(0,len(raw),12000): s.cell(i//12000+1,7,raw[i:i+12000])',
    'w.save(sys.argv[1]); w.close()'
  ],JSON.stringify(records));

  async function checkSelection() {
    const listed = await run('ruleList',base);
    assert.equal(listed.fingerprint,records.fingerprint);
    assert.deepEqual(listed.rules.map(r=>r.available),[true,true,false,false,false]);
    assert.deepEqual((await run('select',{...base,stage:'title'})).rules.map(r=>r.id),['pending','approved']);
  }
  function migrate() {
    const script = fileURLToPath(new URL('../skills/case-library/workbook.py',import.meta.url));
    return JSON.parse(execFileSync(python,['-X','utf8',script,'migrate'],
      {input:JSON.stringify({casesDir:options.casesDir}),encoding:'utf8'}));
  }
  await checkSelection();
  const before = await JSZip.loadAsync(await readFile(first.workbookPath));
  assert.deepEqual(migrate().updatedRuleSheets,[first.workbookPath]);
  const migrated = await readFile(first.workbookPath);
  const after = await JSZip.loadAsync(migrated);
  for (const filename of ['sheet1.xml','sheet2.xml','sheet3.xml']) {
    const entry = 'xl/worksheets/'+filename;
    assert.deepEqual(await after.file(entry).async('nodebuffer'),await before.file(entry).async('nodebuffer'));
  }
  const raw = inspect([
    'import sys','from openpyxl import load_workbook',
    'w=load_workbook(sys.argv[1]); s=w["写作规则"]',
    'assert s.max_column==6 and s.column_dimensions["F"].hidden and s.column_dimensions["F"].width==18',
    'assert [c.value for c in s[1][:5]]==["适用环节","写法","适用范围","支持案例及原文","反例及原文"]',
    'assert s["C2"].value=="用户补充的适用范围" and s["C2"].font.bold and s["C2"].font.italic',
    'assert s.auto_filter.ref=="A1:E6"',
    'print("".join(c.value for c in s["F"] if c.value)); w.close()'
  ]);
  assert.equal(raw.trim(),JSON.stringify(records));
  await checkSelection();
  assert.deepEqual(migrate().updatedRuleSheets,[]);
  assert.deepEqual(await readFile(first.workbookPath),migrated);
});

test('旧平铺案例与写作规则迁入同一品类簿，保留原文、规则决定及来源指纹', async t => {
  const {run, options} = await sandbox(t);
  const saved = await run('archiveCompetitor',base);
  const before = (await run('list',base)).cases;
  const legacy = join(options.casesDir,'巴西','MLB123_手持风扇.xlsx');
  const rules = join(options.casesDir,'巴西','写作规则','MLB123.xlsx');
  const records = {fingerprint:'previous',rules:[{id:'legacy',stage:'title',text:'保留主体',scope:'风扇',
    support:[],counterexamples:[],status:'disabled'}]};
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'from openpyxl import Workbook,load_workbook','import sys','from pathlib import Path',
    'new,old,rules,data=sys.argv[1:]; w=load_workbook(new); del w["迭代方法论"]; w.properties.identifier=None',
    'w.save(old); w.close(); Path(new).unlink()',
    'w=Workbook(); w.active.title="写作规则"; hidden=w.create_sheet("记录"); hidden.sheet_state="veryHidden"; hidden["A1"]=data',
    'Path(rules).parent.mkdir(); w.save(rules); w.close()'
  ].join('\n'),saved.workbookPath,legacy,rules,JSON.stringify(records)]);
  assert.deepEqual((await run('list',base)).cases,before);
  const now = await run('ruleList',base);
  assert.equal(now.fingerprint,records.fingerprint);
  assert.deepEqual(now.rules,[{...records.rules[0],available:false}]);
  assert.equal((await run('workbookPath',base)).workbookPath,saved.workbookPath);
  await assert.rejects(access(legacy));
  await assert.rejects(access(rules));
  const zip = await JSZip.loadAsync(await readFile(saved.workbookPath));
  const xml = await zip.file('xl/workbook.xml').async('string');
  assert.match(xml,/迭代方法论/u); assert.match(xml,/写作规则/u);
});
