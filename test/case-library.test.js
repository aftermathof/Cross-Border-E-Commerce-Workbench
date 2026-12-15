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

const snapshotReader = [
  'import sys',
  'sys.path.insert(0, '+JSON.stringify(fileURLToPath(new URL('../skills/case-library/scripts/',import.meta.url)))+')',
  'from case_records import record_text',
  'def snapshot_text(sheet): return record_text(sheet,None)'
].join('\n');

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

test('本品与竞品支持图片先入库、单图替换和重试，文案归档及出库保留各图',async t=>{
  const {run} = await sandbox(t);
  const red = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
  const blue = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAAW4yFwAAAAEElEQVR4nGNgYPjPxMDAAAAFCwECGvPKwwAAAABJRU5ErkJggg==','base64');
  for (const kind of ['competitor','own']) {
    const product = kind === 'competitor' ? base : {...base,kind,platform:'mercadolibre',url:'',
      projectId:'image-project',projectRevision:7,ownVersion:{id:'text@7',confirmed:true,title:base.title}};
    const set = (key, present, data, location={}) => run('setCaseImage',{...product,imageKey:key,present,imageData:data,caption:key,prompt:'已确认的图稿',...location});
    assert.deepEqual((await run('caseImageStatus',product)).archivedImages,[]);
    const first = await set('a',true,red);
    assert.equal(first.sheet, null, '仅入库图片不创建空白商品工作表');
    const firstFile = await readFile(first.workbookPath);
    assert.ok((await set('a',true,red)).duplicate);
    assert.deepEqual(await readFile(first.workbookPath),firstFile);
    assert.deepEqual((await run('select',{...product,stage:'title'})).cases.filter(item=>item.id===first.id),[]);
    const location = {position:5,imageCategory:'产品对比',galleryPosition:3};
    await set('b',true,red,location);
    assert.ok((await set('b',true,red)).duplicate);
    await assert.rejects(set('b',true,red,{position:0}));
    await set('a',true,blue);
    await assert.rejects(set('a',true,Buffer.from('invalid image')));
    const archived = await run(kind === 'competitor'?'archiveCompetitor':'archiveOwn',{...product,stage:'title'});
    assert.ok(archived.sheet, '入库文案后才创建商品工作表');
    const inspect = () => {
      const zip = readFile(first.workbookPath).then(bytes=>JSZip.loadAsync(bytes));
      return zip.then(async workbook => Promise.all(workbook.file(/^xl\/media\/image/).map(file=>file.async('nodebuffer'))));
    };
    const images = await inspect();
    assert.ok(images.some(data=>data.equals(red)) && images.some(data=>data.equals(blue)));
    assert.deepEqual((await run('caseImageStatus',product)).archivedImages.map(img=>img.key),['a','b']);
    const archivedImages = (await run('list',product)).cases.find(item=>item.id===first.id).archivedImages;
    assert.equal(archivedImages[0].position,undefined);
    for (const [key,value] of Object.entries(location)) assert.equal(archivedImages[1][key],value);
    const read = imageKey => run('readCaseImage',{...product,caseId:first.id,imageKey});
    assert.deepEqual(await read('a'),{data:blue.toString('base64'),sha256:archivedImages[0].sha256});
    assert.deepEqual(await read('b'),{data:red.toString('base64'),sha256:archivedImages[1].sha256});
    await assert.rejects(read('missing'));
    await assert.rejects(run('readCaseImage',{...product,caseId:'missing',imageKey:'a'}));
    const excelTitle = (edit) => execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-X','utf8','-c',[
      'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1]); s=w[sys.argv[2]]',
      'cell=next(row[1] for row in s if row[0].value=="标题")',
      edit ? 'cell.value="手改可见标题"; w.save(sys.argv[1])' : 'assert cell.value=="手改可见标题"',
      'w.close()'
    ].join('\n'),first.workbookPath,archived.sheet]);
    if (kind === 'own') excelTitle(true);
    if (kind === 'competitor') {
      await run('removeCompetitorSection',{...product,id:first.id,stage:'title'});
      // 标题/五点/详情全部出库后，商品工作表必须立即删除，已入库图片继续留在「图片」表
      execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-X','utf8','-c',[
        'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1])',
        'assert sys.argv[2] not in w.sheetnames and len(w["图片"]._images)==2','w.close()'
      ].join('\n'),first.workbookPath,archived.sheet]);
    }
    await set('a',false);
    assert.ok((await set('a',false)).duplicate);
    assert.deepEqual((await run('caseImageStatus',product)).archivedImages.map(img=>img.key),['b']);
    await set('b',false);
    const item = (await run('list',product)).cases.find(item=>item.id===first.id);
    if (kind === 'own') {
      assert.equal(item.title,product.title);
      excelTitle(false);
      execFileSync(process.env.WORKBENCH_PYTHON || 'python', ['-B','-X','utf8','-c',
        'import sys;from openpyxl import load_workbook;w=load_workbook(sys.argv[1]);g=w["图片"];assert list(g.values)==[("图片序号","种类","图片","提示词")] and not g._images;w.close()',first.workbookPath]);
    }
    else assert.equal(item,undefined);
  }
});

test('重复出库、过期的出库请求和 Excel 删除只影响指定的图位', async t => {
  const {run} = await sandbox(t);
  const red = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
  const blue = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAAW4yFwAAAAEElEQVR4nGNgYPjPxMDAAAAFCwECGvPKwwAAAABJRU5ErkJggg==','base64');
  const peer = {...base,productId:'B000000124',url:'https://www.amazon.com/dp/B000000124',title:'Second fan'};
  const set = (product,imageKey,imageData) => run('setCaseImage',{...product,imageKey,present:true,imageData});
  const remove = (imageKey,sha256) => run('setCaseImage',{...base,imageKey,present:false,sha256});
  await run('archiveCompetitor',{...base,stage:'title'});
  await run('archiveCompetitor',{...peer,stage:'title'});
  const a = await set(base,'a',red);
  const redSha = a.archivedImages[0].sha256;
  await set(base,'b',red);
  await remove('a',redSha);
  assert.ok((await remove('a',redSha)).duplicate);
  assert.deepEqual((await run('caseImageStatus',base)).archivedImages.map(img=>img.key),['b']);
  await set(base,'b',blue);
  await remove('b',redSha);
  assert.deepEqual((await run('readCaseImage',{...base,caseId:a.id,imageKey:'b'})).data,blue.toString('base64'));
  await set(base,'a',red);
  await set(peer,'c',blue);
  // Remove b and c in Excel; both products retain their titles and a keeps its original.
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-X','utf8','-c',[
    'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1]); g=w["图片"]',
    'g._images=[g._images[1]]; w.save(sys.argv[1]); w.close()'
  ].join('\n'),a.workbookPath]);
  assert.deepEqual((await run('caseImageStatus',peer)).archivedImages,[]);
  const rows = (await run('list',base)).cases;
  assert.deepEqual(rows.flatMap(c=>c.archivedImages.map(i=>i.key)),['a']);
  // With identical bytes in two different products, an Excel deletion still has one owner.
  await set(peer,'c',red);
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-X','utf8','-c',[
    'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1]); g=w["图片"]',
    'g._images.pop(0); w.save(sys.argv[1]); w.close()'
  ].join('\n'),a.workbookPath]);
  assert.deepEqual((await run('list',base)).cases.flatMap(c=>c.archivedImages.map(i=>i.key)),['c']);
});

test('旧商品页嵌图迁到品类图片表，同名图位仍可按商品独立读取和出库', async t => {
  const {run} = await sandbox(t);
  const raw = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
  const first = {...base,imageKey:'position:1',imageCategory:'产品对比',present:true,imageData:raw,caption:'参考图'};
  const second = {...first,kind:'own',platform:'mercadolibre',url:'',productId:'',projectId:'other-image-only',
    projectRevision:1,ownVersion:{id:'v1',confirmed:true,title:'自有支架标题'},title:'自有支架标题',
    imageCategory:'主图',caption:'确认图',prompt:'突出支架'};
  await run('archiveCompetitor',{...base,stage:'title'});
  await run('archiveOwn',{...second,stage:'title'});
  const a = await run('setCaseImage',first);
  const b = await run('setCaseImage',second);
  assert.notEqual(a.id,b.id);
  const inspect = code => execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-X','utf8','-c',[
    'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1]); g=w["图片"]',
    'products=[w[n] for n in sys.argv[2:]]',...code,'w.close()'
  ].join('\n'),a.workbookPath,a.sheet,b.sheet]);
  inspect([
    'assert [c.value for c in g[1]]==["图片序号","种类","图片","提示词"] and g.max_column==4',
    'assert list(g.values)[1:]==[(1,"产品对比",None,None),(2,"主图",None,"突出支架")]',
    'assert len(g._images)==2 and not any(s._images for s in products)',
    'for sheet,picture,label in zip(products,g._images,["参考图","确认图"+chr(10)+"突出支架"]):',
    ' row=sheet.max_row+1; sheet.cell(row,1,label); sheet.add_image(picture,"B"+str(row))',
    'del w["图片"]; w.save(sys.argv[1])'
  ]);
  await run('workbookPath',base);
  inspect([
    'assert [c.value for c in g[1]]==["图片序号","种类","图片","提示词"]',
    'assert [(p.anchor._from.col,p.anchor._from.row) for p in g._images]==[(2,1),(2,2)]',
    'assert not any(s._images for s in products)',
    'assert all(label not in {row[0] for row in s.values} for s,label in zip(products,["参考图","确认图"+chr(10)+"突出支架"]))'
  ]);
  // 模拟 Excel/WPS 手动保存剥离 docProps/core.xml 的 dc:identifier 后，出库参考图仍能精准从 xlsx 删除
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-X','utf8','-c',[
    'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1])',
    'w.properties.identifier=None; w.save(sys.argv[1]); w.close()'
  ].join('\n'),a.workbookPath]);
  await run('setCaseImage',{...first,present:false});
  const remaining = (await run('list',base)).cases.filter(c=>c.archivedImages?.length);
  assert.deepEqual(remaining.map(item=>item.id),[b.id]);
  assert.equal((await run('readCaseImage',{...base,caseId:b.id,imageKey:second.imageKey})).data,raw.toString('base64'));
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-X','utf8','-c',[
    'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1])',
    'assert len(w["图片"]._images)==1','w.close()'
  ].join('\n'),a.workbookPath]);
  // 模拟用户在 Excel/WPS 中直接清空「图片」表并保存，list 应自动对账同步并清除已删图片状态
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-X','utf8','-c',[
    'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1])',
    'g=w["图片"]; g._images.clear(); g.delete_rows(2, g.max_row); w.properties.identifier=None; w.save(sys.argv[1]); w.close()'
  ].join('\n'),a.workbookPath]);
  const afterManualDelete = (await run('list',base)).cases.filter(c=>c.archivedImages?.length);
  assert.deepEqual(afterManualDelete, []);
});

test('分栏归档只写所选原文，同一商品补栏、重复提交及旧库单栏更新', async t => {
  const {run} = await sandbox(t);
  const archive = (stage, patch = {}) => run('archiveCompetitor',{...base,...patch,stage});
  const first = await archive('bullets');
  const category = {market:base.market,categoryId:base.categoryId};
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'import json,sys','from openpyxl import load_workbook',
    'w=load_workbook(sys.argv[1]); s=w[sys.argv[2]]',
    'labels=[r[0] for r in s.iter_rows(max_col=2,values_only=True)]',
    'assert "五点描述" in labels and "标题" not in labels and "详细描述" not in labels',
    snapshotReader,
    'c=json.loads(snapshot_text(s)); assert s.max_column==2',
    'assert c["bullets"]==["Adjustable speed"] and "title" not in c and "description" not in c',
    'w.close()'
  ].join('\n'),first.workbookPath,first.sheet]);
  assert.deepEqual((await run('select',{...category,stage:'title'})).cases,[]);
  await assert.rejects(archive('description'),/Amazon/);
  const before = await readFile(first.workbookPath);
  assert.equal((await archive('bullets',{title:'未入库标题'})).duplicate,true);
  assert.deepEqual(await readFile(first.workbookPath),before);
  await Promise.all([archive('title'),archive('bullets',{bullets:['New point']})]);
  const [item] = (await run('list',category)).cases;
  assert.deepEqual(item.archivedStages,['title','bullets']);
  assert.deepEqual([item.title,item.bullets,item.description],[base.title,['New point'],undefined]);
  const peer = {...base,platform:'mercadolibre',productId:'MLB9988',url:'https://produto.mercadolivre.com.br/MLB-9988'};
  const legacy = await run('archiveCompetitor',peer);
  const update = await archive('title',{...peer,title:'Novo título',bullets:['未提交'],description:'未提交'});
  assert.equal(update.sheet,legacy.sheet);
  const saved = (await run('list',category)).cases.find(c=>c.id===legacy.id);
  assert.deepEqual([saved.title,saved.bullets,saved.description],['Novo título',base.bullets,base.description]);
});

test('同一项目版本的不同栏目可交错提交，原请求重试保持本栏的回执', async t => {
  const {run} = await sandbox(t);
  const own = { ...base,kind:'own',platform:'mercadolibre',projectId:'fixture',projectRevision:8,url:'',productId:'' };
  const submit = (stage,version) => run('archiveOwn',{...own,stage,
    ownVersion:{id:version,confirmed:true,[stage]:own[stage]}});
  const first = await submit('bullets','p@8/points');
  await submit('title','t@8/title');
  const before = await readFile(first.workbookPath);
  const replay = await submit('bullets','p@8/points');
  assert.equal(replay.duplicate,true);
  assert.deepEqual(await readFile(first.workbookPath),before);
  assert.equal(replay.case.versionId,'p@8/points');
  assert.deepEqual(replay.case.bullets,base.bullets);
  assert.equal(replay.case.title,undefined);
  assert.equal(replay.case.description,undefined);
  await assert.rejects(submit('bullets','p@8/other'),/刷新/);
});

test('竞品栏目出库支持旧快照和重复操作，保留同款本品栏目', async t => {
  const {run} = await sandbox(t);
  const input = {...base,platform:'mercadolibre',productId:'MLB341',url:'https://produto.mercadolivre.com.br/MLB-341'};
  const before = await run('archiveCompetitor',input);
  const remove = stage => run('removeCompetitorSection',{...input,id:before.id,stage});
  const first = await remove('title');
  assert.deepEqual(first.archivedStages,['bullets','description']);
  assert.equal((await remove('title')).removed,false);
  const pending = await run('select',{...input,stage:'title'});
  assert.deepEqual(pending.cases,[]);
  const own = {...input,kind:'own',stage:'title',title:'本品确认标题',projectId:'owner',projectRevision:4,
    ownVersion:{id:'approved',confirmed:true,title:'本品确认标题'}};
  await run('archiveOwn',own);
  const concurrent = await run('archiveCompetitor',{...input,stage:'title',onlyIfAbsent:true,title:'旧窗口竞品原文'});
  assert.equal(concurrent.duplicate,true);
  await assert.rejects(remove('title'),/本品/);
  await remove('bullets');
  await remove('description');
  const {cases:[remaining]} = await run('list',input);
  assert.equal(remaining.kind,'own');
  assert.deepEqual(remaining.archivedStages,['title']);
  assert.equal(remaining.title,'本品确认标题');
  assert.equal(remaining.bullets,undefined);
  assert.equal(remaining.description,undefined);
  await run('archiveCompetitor',{...input,stage:'description',price:200,onlyIfAbsent:true});
  assert.equal((await run('list',input)).cases[0].price,own.price);
  await remove('description');
  assert.equal((await run('list',input)).cases[0].kind,'own');
});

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
    'assert s.title=="Portable fan" and s.max_column==2 and "C" not in s.column_dimensions',
    'cells=[c for row in s.iter_rows(max_col=2) for c in row if c.value is not None]',
    'assert all(c.font.name=="仓耳今楷01-27533 W04" and c.font.sz==12 for c in cells)',
    'assert all(c.alignment.horizontal=="left" and c.alignment.vertical=="center" and c.alignment.wrap_text for c in cells)',
    'assert [s[a].fill.fgColor.rgb[-6:] for a in ["A1","A2","A3"]] == ["153452","C0E6F5","FFFFFF"]',
    'fields={label:value for label,value in s.iter_rows(max_col=2,values_only=True) if label}',
    'assert fields["末级类目"]=="Ventilador portátil / 手持风扇" and fields["标题"]=="Portable fan" and "详细描述" not in fields',
    'assert list(fields)==["来源站点","适用市场","末级类目","在售链接","价格","标题","五点描述","所选规格"]',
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
  assert.equal(zip.file(/^xl\/worksheets\/sheet\d+.xml$/u).length, 3);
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
  const {runCaseWorkflow} = await import('../skills/wo-mercado-workbench/scripts/case-actions.js');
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

test('仅经来源核实且币种相同的价格参与默认选择，缺项和划线价可逐案手选',async t=>{
  const {run}=await sandbox(t);
  for(const [i,extra] of [{priceType:'original'},{priceSource:''},{priceCurrency:'USD'}].entries()){
    const productId='B00000022'+i;
    const saved=await run('archiveCompetitor',{...base,...extra,productId,url:'https://www.amazon.com/dp/'+productId});
    const entry=(await run('list',base)).cases.find(item => item.id === saved.id);
    if(i<2){assert.equal(entry.price,null);assert.equal(entry.priceStatus,'价格待核实');}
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
  await upsert({...method,suggestions:['先写主体','场景明确时放在规格之后']});
  await upsert({...method,id:'review-3',version:'v3'});
  await upsert({...method,id:'review-4',version:'v3',stage:'bullets'});
  assert.equal((await run('methodList',{...base,stage:'title'})).methods.length,2);
  const inventory = await run('list',base);
  assert.equal(inventory.cases.length,1);
  assert.equal(inventory.cases[0].versionId,'v3');
  assert.equal(inventory.cases[0].validation,undefined);
  assert.equal(inventory.methods.length,3);
  assert.deepEqual(inventory.methods.find(row=>row.id==='review-1').suggestions,['先写主体','场景明确时放在规格之后']);
  assert.deepEqual((await run('methodList',{...base,market:'mx'})).methods,[]);
  assert.deepEqual((await run('methodList',{...base,categoryId:'MLB999'})).methods,[]);
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'from openpyxl import load_workbook','import sys',
    'w=load_workbook(sys.argv[1]); assert [sheet.title for sheet in w if sheet.sheet_state=="visible"]==[sys.argv[2],"迭代方法论","图片"]',
    's=w.active; labels=[row[0] for row in s.iter_rows(max_col=1,values_only=True)]',
    'assert labels==["适用市场","末级类目","价格","标题","五点描述","详细描述","在售链接"]',
    'assert s["B1"].value=="巴西" and s["B2"].value=="Ventilador portátil / 手持风扇" and s["B3"].value=="90 BRL" and s["B4"].value=="最终标题 v3" and s["B7"].hyperlink.target.endswith("MLB-12345678-fan")',
    'assert s["B5"].value=="要点 v3" and s["B6"].value=="详细描述 v3"',
    'm=w["迭代方法论"]; assert [c.value for c in m[1][:5]]==["项目","版本","栏目","优化原因与改动","可复用做法与适用条件"] and m.max_column==5 and "F" not in m.column_dimensions',
    'assert [(r[1],r[2],r[4]) for r in list(m.values)[1:]]==[("V2（最新版）","标题","• 按场景排序"),("V1","标题","• 先写主体\\n• 场景明确时放在规格之后"),("V1（最新版）","五点描述","• 按场景排序")]',
    'assert m["E3"].alignment.wrap_text',
    'assert all(c.fill.fgColor.rgb[-6:]==("C0E6F5" if "最新版" in row[1].value else "FFFFFF") for row in list(m.rows)[1:] for c in row[:5])',
    'assert m.sheet_state=="visible"; w.close()'
  ].join('\n'), updated.workbookPath, updated.sheet]);
  await upsert({...method,id:'review-2',version:'v2'});
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1]); m=w["迭代方法论"]',
    'for row,expected in zip(list(m.rows)[1:],["C0E6F5","FFFFFF","FFFFFF","C0E6F5"],strict=True):',
    ' assert all(c.fill.fgColor.rgb[-6:]==expected for c in row[:5])','w.close()'
  ].join('\n'),updated.workbookPath]);
  await run('remove',{...base,id:updated.id});
  assert.equal((await run('list',base)).methods.length,4);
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
    snapshotReader,
    'w=load_workbook(sys.argv[1]);s=w.active;c=json.loads(snapshot_text(s));del s.defined_names["_CaseSnapshot"]',
    'c.update(images=[{"role":"gallery","source":name} for name in ("original.bmp","angle.bmp")],price=None,priceStatus="折后价待核实");s["C1"]=json.dumps(c,ensure_ascii=False)',
    's.add_image(Image(sys.argv[2]),"B7");s.add_image(Image(sys.argv[2]),"B8");w.save(sys.argv[1]);w.close()'
  ].join('\n'),first.workbookPath,image]);
  assert.deepEqual((await run('select',{...base,stage:'title',price:90})).cases.map(c=>c.id),[first.id]);
  const updated=await run('archiveOwn',{...own,title:'Novo',projectRevision:8,ownVersion:{...own.ownVersion,id:'v8',title:'Novo'}});
  assert.equal(updated.sheet,first.sheet);
  assert.deepEqual(updated.case.images,[{role:'gallery',source:'original.bmp'},{role:'gallery',source:'angle.bmp'}]);
  const zip=await JSZip.loadAsync(await readFile(updated.workbookPath));
  assert.equal(zip.file(/^xl\/media\/image/).length,2);
  const library = (await run('list',base)).cases.find(c=>c.id===updated.id);
  const legacy = library.archivedImages.find(img=>img.key==='legacy-photo:1');
  const loaded = await run('readCaseImage',{...base,caseId:library.id,imageKey:legacy.key});
  assert.equal(loaded.sha256,legacy.sha256);
  const removal = {...own,present:false,imageKey:legacy.key,sha256:legacy.sha256};
  await run('setCaseImage',removal);
  assert.equal((await run('setCaseImage',removal)).duplicate,true);
  assert.deepEqual((await run('caseImageStatus',own)).archivedImages.map(img=>img.key),['legacy-photo:2']);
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

test('迁移移除旧规则和隐藏底稿，逐页保存商品与复盘记录', async t => {
  const {run,options} = await sandbox(t);
  const saved = await run('archiveCompetitor',base);
  const before = await run('list',base);
  const python=process.env.WORKBENCH_PYTHON || 'python';
  execFileSync(python,['-B','-X','utf8','-c',[
    'from openpyxl import load_workbook','from openpyxl.workbook.defined_name import DefinedName',snapshotReader,
    'w=load_workbook(sys.argv[1]); del w["图片"]; pages=list(w); store=w.create_sheet("_CaseRecords"); store.sheet_state="veryHidden"',
    'store.append(["Workbench/category-records/v1"]); w.create_sheet("写作规则")',
    'for i,s in enumerate(pages,2):',
    ' raw=snapshot_text(s); store.cell(i,1,raw); s.defined_names.clear()',
    ' s.defined_names.add(DefinedName("_CaseSnapshot",attr_text=f"_CaseRecords!$A${i}:$A${i}"))',
    'w.save(sys.argv[1]); w.close()'
  ].join('\n'),saved.workbookPath]);
  const script=fileURLToPath(new URL('../skills/case-library/scripts/workbook.py',import.meta.url));
  const migrate=()=>JSON.parse(execFileSync(python,['-B','-X','utf8',script,'migrate'],{input:JSON.stringify({casesDir:options.casesDir})}));
  assert.deepEqual(migrate().updatedWorkbooks,[saved.workbookPath]);
  assert.deepEqual(await run('list',base),before);
  assert.deepEqual(migrate().updatedWorkbooks,[]);
  execFileSync(python,['-c','import sys;from openpyxl import load_workbook;w=load_workbook(sys.argv[1]);assert w.sheetnames==[sys.argv[2],"迭代方法论","图片"] and list(w["图片"].values)==[("图片序号","种类","图片","提示词")]',saved.workbookPath,saved.sheet]);
});

test('旧平铺案例迁入品类簿，保留商品原文并清理旧规则文件', async t => {
  const {run, options} = await sandbox(t);
  const saved = await run('archiveCompetitor',base);
  const before = (await run('list',base)).cases;
  const legacy = join(options.casesDir,'巴西','MLB123_手持风扇.xlsx');
  const rules = join(options.casesDir,'巴西','写作规则','MLB123.xlsx');
  const records = {fingerprint:'previous',rules:[{id:'legacy',stage:'title',text:'保留主体',scope:'风扇',
    support:[],counterexamples:[],status:'disabled'}]};
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'from openpyxl import Workbook,load_workbook','import sys','from pathlib import Path',
    'new,old,rules,data=sys.argv[1:]; w=load_workbook(new); del w["迭代方法论"]; del w["图片"]; w.properties.identifier=None',
    snapshotReader,
    's=w.active; s["C1"]=snapshot_text(s); del s.defined_names["_CaseSnapshot"]',
    'w.save(old); w.close(); Path(new).unlink()',
    'w=Workbook(); w.active.title="写作规则"; hidden=w.create_sheet("记录"); hidden.sheet_state="veryHidden"; hidden["A1"]=data',
    'Path(rules).parent.mkdir(); w.save(rules); w.close()'
  ].join('\n'),saved.workbookPath,legacy,rules,JSON.stringify(records)]);
  assert.deepEqual((await run('list',base)).cases,before);
  assert.equal((await run('workbookPath',base)).workbookPath,saved.workbookPath);
  await assert.rejects(access(legacy));
  await assert.rejects(access(rules));
  const zip = await JSZip.loadAsync(await readFile(saved.workbookPath));
  const xml = await zip.file('xl/workbook.xml').async('string');
  assert.match(xml,/迭代方法论/u); assert.doesNotMatch(xml,/写作规则/u);
});

test('旧商品和方法论移出快照并删除折叠列，手改及改名后仍能回读', async t => {
  const {run,options} = await sandbox(t);
  const saved = await run('archiveCompetitor',base);
  const inventory = await run('list',base);
  const python = process.env.WORKBENCH_PYTHON || 'python';
  const inspect = lines => execFileSync(python,['-X','utf8','-c',[
    'import sys','from openpyxl import load_workbook','w=load_workbook(sys.argv[1])',snapshotReader,...lines
  ].join('\n'),saved.workbookPath]);
  inspect([
    's=w.active; m=w["迭代方法论"]',
    'for sheet,col in [(s,3),(m,6)]:',
    ' raw=snapshot_text(sheet)',
    ' for i in range(0,len(raw),12000): sheet.cell(1+i//12000,col,raw[i:i+12000])',
    ' del sheet.defined_names["_CaseSnapshot"]',
    's["D2"]="旧折叠值"; s["E2"]="旧折叠值"; s["F2"]="我的备注"',
    's.column_dimensions.group("C","E",hidden=True); s.column_dimensions["C"].collapsed=True',
    's.column_dimensions["F"].width=22; m.column_dimensions["F"].hidden=True',
    's["B2"]="手改市场"; w.save(sys.argv[1]); w.close()'
  ]);
  const script = fileURLToPath(new URL('../skills/case-library/scripts/workbook.py',import.meta.url));
  const migrate = () => JSON.parse(execFileSync(python,['-X','utf8','-B',script,'migrate'],
    {input:JSON.stringify({casesDir:options.casesDir}),encoding:'utf8'}));
  assert.deepEqual(migrate().updatedWorkbooks,[saved.workbookPath]);
  const migrated = await readFile(saved.workbookPath);
  assert.deepEqual(migrate().updatedWorkbooks,[]);
  assert.deepEqual(await readFile(saved.workbookPath),migrated);
  inspect([
    's=w.active; assert s.max_column==3 and s["C2"].value=="我的备注" and s.column_dimensions["C"].width==22',
    'assert s["B2"].value=="手改市场" and w["迭代方法论"].max_column==5',
    'assert not any(d.hidden or d.collapsed or d.outlineLevel for sheet in w for d in sheet.column_dimensions.values())',
    's.title="用户自订页名"; w.save(sys.argv[1]); w.close()'
  ]);
  assert.deepEqual(await run('list',base),inventory);
  assert.equal((await run('archiveCompetitor',base)).sheet,'用户自订页名');
});
