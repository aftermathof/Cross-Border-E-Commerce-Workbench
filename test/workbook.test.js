import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile, unlink, readdir, readFile, rename, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import * as book from '../lib/project-workbook.js';

function python(code, ...args) {
  return execFileSync(process.env.WORKBENCH_PYTHON || 'python', ['-X', 'utf8', '-c', code, ...args], { encoding: 'utf8' }).trim();
}

// Rebuild the previous published sheet contract from the stored typed snapshot.
function restorePublishedLayout(file, version = 'research-extraction-6') {
  python(`import sys
from pathlib import Path
from openpyxl import load_workbook
from openpyxl.utils import get_column_letter
sys.path.insert(0,str(Path.cwd()/'lib'))
from project_workbook import persisted_state
import project_views as views
w=load_workbook(sys.argv[1]); state=persisted_state(w)
for sheet in list(w):
 if sheet.title!='_Workbench': w.remove(sheet)
version=sys.argv[2]
for i,(name,layout) in enumerate(views.layout_views(version)[0].items()):
 s=w.create_sheet(name,i); labels=[col[0] for col in layout]
 internal=['__来源表','__定位','__分段']; s.append([*labels,*internal])
 for col in range(len(labels)+1,len(labels)+len(internal)+1):
  s.column_dimensions[get_column_letter(col)].hidden=True
 for record in views.records(state,name,version):
  s.append([*[record.values.get(k) for k in labels],record.group,record.key,0])
w['_Workbench']['B1']=version;w.save(sys.argv[1])`,file,version);
}

function assertBusinessColumns(file) {
  python(`import json,sys
from pathlib import Path
from openpyxl import load_workbook
from openpyxl.utils.cell import range_boundaries
layout=json.loads(Path('skills/excel-generation/templates/project-layout.json').read_text(encoding='utf-8'))
w=load_workbook(sys.argv[1])
assert w['_Workbench']['B1'].value=='chinese-studio-36'
assert [s.title for s in w if s.sheet_state=='visible']==list(layout)
for name,columns in layout.items():
 s=w[name]
 assert [c.value for c in s[1]]==[label for label,_ in columns],name
 assert not any(dimension.hidden for dimension in s.column_dimensions.values()),name
 assert range_boundaries(s.auto_filter.ref)[2]==len(columns),name
w.close()`,file);
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'wb-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalogPath = join(root, '品类.xlsx');
  python(`from openpyxl import Workbook
import sys
w=Workbook(); s=w.active; s.title='巴西'; m=w.create_sheet('墨西哥')
for sh,site,code in [(s,'巴西','MLB'),(m,'墨西哥','MLM')]:
 sh.append(['站点','站点代码','末级类目 ID','中文名称','当地名称','中文类目路径','当地类目路径'])
 for i in ['1','2']:
  sh.append([site,code,code+i,'支架','Suporte','配件'+i+' › 支架','Acessórios'+i+' › Suporte'])
w.save(sys.argv[1])`, catalogPath);
  const projectsDir = join(root, 'projects');
  await mkdir(projectsDir);
  return { name:'样品', market:'BR', price:100, category:'MLB1', projectsDir, catalogPath };
}

test('校验市场和完整类目，同名建档得到独立文件', async t => {
  const args = await setup(t);
  await assert.rejects(book.lookupCategory('BR','支架',args.catalogPath), {code:'CATEGORY_AMBIGUOUS'});
  await assert.rejects(book.lookupCategory('MX','MLB1',args.catalogPath), {code:'CATEGORY_NOT_FOUND'});
  assert.equal((await book.lookupCategory('BR','配件1 > 支架',args.catalogPath)).categoryId,'MLB1');
  const [a,b] = await Promise.all([book.createProject(args), book.createProject(args)]);
  assert.notEqual(a.id,b.id);
  for (const project of [a,b]) assert.equal(project.file,await realpath(join(args.projectsDir,project.id + '.xlsx')));
  assert.equal((await book.readProject(a.file)).revision,a.revision);
  const info = JSON.parse(python(`import json,sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1],read_only=True)
print(json.dumps(list(w['产品信息'].values)[1:9],ensure_ascii=False));w.close()`,a.file));
  assert.deepEqual(info.map(row=>row.slice(0,2)),[
    ['品名','样品'],['市场','巴西'],['末级类目','Suporte'],['末级类目中文','支架'],
    ['类目路径','Acessórios1 › Suporte'],['类目路径中文','配件1 › 支架'],['价格',100],['当地币种','BRL']
  ]);
  const byCategoryOnly = await book.createProject({ ...args, name: undefined });
  assert.equal(byCategoryOnly.project.name, '支架');
  assertBusinessColumns(byCategoryOnly.file);
  assert.equal(python("from openpyxl import load_workbook; import sys; w=load_workbook(sys.argv[1]); print(w['产品信息']['A2'].font.name)",a.file),'仓耳今楷01-27533 W04');
});

test('新建按市场及双语首级限定重名末级，同首级重名用路径或 ID 区分', async t => {
  const args = await setup(t);
  const { catalogPath } = args;
  python(`from openpyxl import load_workbook
import sys
w=load_workbook(sys.argv[1]); sheet=w['巴西']
for key,branch in [('MLB3','甲'),('MLB4','乙')]:
 sheet.append(['巴西','MLB',key,'支架','Suporte','电子/音频 › '+branch+' › 支架','Eletrônicos/Áudio › '+branch+' › Suporte'])
w.save(sys.argv[1])`, catalogPath);

  const catalog = await book.readCategoryCatalog('br', catalogPath);
  assert.deepEqual(catalog.map(row => [row.categoryId, row.rootName, row.rootLocalName]), [
    ['MLB1', '配件1', 'Acessórios1'], ['MLB2', '配件2', 'Acessórios2'],
    ['MLB3', '电子/音频', 'Eletrônicos/Áudio'], ['MLB4', '电子/音频', 'Eletrônicos/Áudio']
  ]);
  assert.deepEqual((await book.readCategoryCatalog('mx', catalogPath)).map(row => row.categoryId), ['MLM1', 'MLM2']);
  const saved = await book.createProject({ ...args, rootCategory:'  ACESSÓRIOS2 ', category:'支架' });
  assert.equal(saved.project.categoryId, 'MLB2');
  assert.equal((await book.readProject(saved.file)).project.categoryPath, '配件2 › 支架');
  await assert.rejects(book.createProject({ ...args, rootCategory:'配件1', category:'MLB2' }), {code:'CATEGORY_NOT_FOUND'});
  await assert.rejects(book.lookupCategory('BR', '配件2 > 支架', catalogPath, '配件1'), {code:'CATEGORY_NOT_FOUND'});
  await assert.rejects(book.lookupCategory('BR', '支架', catalogPath, '电子/音频'), error =>
    error.code === 'CATEGORY_AMBIGUOUS' && error.matches.map(row => row.categoryId).join() === 'MLB3,MLB4');
  assert.equal((await book.lookupCategory('BR', '电子/音频 > 甲 > 支架', catalogPath, '电子/音频')).categoryId, 'MLB3');
});

test('迁移旧项目保留字节、编号和序号；锁、额外资料和重名文件均保留', async t => {
  const args = await setup(t);
  const project = await book.createProject(args);
  const folder = join(dirname(project.file), project.id);
  const legacy = join(folder, basename(project.file));
  const before = await readFile(project.file);
  await mkdir(folder);
  await rename(project.file, legacy);
  await mkdir(join(folder,'生图',project.id),{recursive:true});
  await writeFile(join(folder,'生图',project.id,'reference.png'),'old asset');
  const next = await book.createProject(args);
  assert.match(next.id, /_02$/u);
  const lock = join(folder, '~$' + basename(project.file));
  await writeFile(lock, 'locked');
  await assert.rejects(book.migrateProject(legacy,args.projectsDir), {code:'WORKBOOK_LOCKED'});
  await unlink(lock);
  const extra = join(folder, 'notes.txt');
  await writeFile(extra, 'notes');
  await assert.rejects(book.migrateProject(legacy,args.projectsDir), /包含其他资料/u);
  await unlink(extra);
  await writeFile(project.file, 'existing');
  await assert.rejects(book.migrateProject(legacy,args.projectsDir), /已存在/u);
  assert.equal(await readFile(project.file,'utf8'),'existing');
  await unlink(project.file);
  const moved = await book.migrateProject(legacy,args.projectsDir);
  assert.equal(moved.file,project.file);
  assert.deepEqual(await readFile(moved.file),before);
  assert.equal(await readFile(join(folder,'生图',project.id,'reference.png'),'utf8'),'old asset');
  assert.equal((await book.readProject(moved.file,{readOnly:true})).id,project.id);
  assert.deepEqual((await readdir(args.projectsDir)).sort(),[basename(project.file),basename(next.file),project.id].sort());
});

test('同日移出项目再建档，两本工作簿的持久身份各自独立', async t => {
  const args = await setup(t);
  const first = await book.createProject(args);
  await rename(first.file, join(dirname(args.projectsDir), 'first.xlsx'));
  const second = await book.createProject(args);
  assert.ok(first.projectUid);
  assert.notEqual(first.projectUid, second.projectUid);
  assert.equal((await book.readProject(second.file)).projectUid, second.projectUid);
});

test('参考图取舍只更新底稿并通过工作簿版本校验', async t => {
  const project = await book.createProject(await setup(t));
  const parts = () => JSON.parse(python(`import json,sys
from zipfile import ZipFile
with ZipFile(sys.argv[1]) as z:
 print(json.dumps({part.filename:part.CRC for part in z.infolist()}))`,project.file));
  const before = parts();
  const choices = {r1:{category:'产品对比',selected:false}};
  const update = {expectedRevision:project.revision,imageStudio:{referenceChoices:choices}};
  const saved = await book.commitProject(project.file,update);
  const after = parts();
  assert.deepEqual(Object.keys(after).sort(),Object.keys(before).sort());
  const changed = Object.keys(after).filter(k=>after[k]!==before[k]);
  assert.equal(changed.length,1);
  assert.match(changed[0],/^xl\/worksheets\/sheet\d+\.xml$/);
  const reopened = await book.readProject(project.file,{readOnly:true});
  assert.equal(reopened.revision,saved.revision);
  assert.equal(reopened.externalDirty,false);
  assert.deepEqual(reopened.imageStudio.referenceChoices,choices);
  await assert.rejects(book.commitProject(project.file,update),{code:'REVISION_CONFLICT'});
});

test('旧本补生图表，确认原图与提示词可脱离图片目录读回并保留在普通保存中', async t => {
  const args = await setup(t);
  const p = await book.createProject(args);
  const directory = join(args.projectsDir,'生图',p.id);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
  await mkdir(directory,{recursive:true});
  await writeFile(join(directory,'first.png'),image);
  python(`from openpyxl import load_workbook
import sys
w=load_workbook(sys.argv[1]);del w['生图'];s=w['场景'];s.delete_cols(5);s['D1']='原帖链接'
w['卖点提取'].insert_cols(1);w['卖点提取']['A1']='排序'
w['_Workbench']['B1']='supplier-questions-31';w.save(sys.argv[1])`,p.file);
  const imageStudio = {ownPhoto:'original.jpg',slots:[{index:2,category:'用户体验',prompt:'Fundo claro',promptZh:'浅色背景',previewFile:'preview.png'},
    {index:1,category:'主图',confirmedPrompt:'=白底，正面',confirmedFile:'first.png'}]};
  const jpeg = python("import io,base64; from PIL import Image; b=io.BytesIO(); Image.new('RGB',(5,3),'blue').save(b,'JPEG'); print(base64.b64encode(b.getvalue()).decode())");
  const saved = await book.commitProject(p.file,{expectedRevision:p.revision,imageStudio,
    studioImageData:{'original.jpg':jpeg,'preview.png':image.toString('base64')}});
  assert.deepEqual(saved.imageStudio,imageStudio);
  assert.equal(saved.revision,p.revision + 1);
  await assert.rejects(book.commitProject(p.file,{expectedRevision:p.revision,imageStudio:{}}),{code:'REVISION_CONFLICT'});
  await unlink(join(directory,'first.png'));
  await book.commitProject(p.file,{expectedRevision:saved.revision,project:{paused:true}});
  assert.deepEqual(await book.readStudioImage(p.file,'first.png'),image);
  assert.deepEqual(await book.readStudioImage(p.file,'preview.png'),image);
  assert.deepEqual(await book.readStudioImage(p.file,'original.jpg'),Buffer.from(jpeg,'base64'));
  await assert.rejects(book.readStudioImage(p.file,'anything.png'),{code:'IMAGE_NOT_FOUND'});
  assert.deepEqual((await book.readProject(p.file,{readOnly:true})).imageStudio,imageStudio);
  python(`from openpyxl import load_workbook
import sys
w=load_workbook(sys.argv[1]);s=w['生图'];assert w.sheetnames.index('生成链接内容')+1==w.sheetnames.index('生图')
assert s.max_row==4 and len(s._images)==3 and [c.value for c in s[1]]==['图号','图片类别','图片','提示词','状态']
assert s['D2'].value=='=白底，正面' and s['D2'].data_type=='s'
assert s['D3'].value=='浅色背景'
assert [s.cell(i,5).value for i in (2,3,4)]==['已确认','预览','实拍']
assert [(i.anchor._from.col,i.anchor._from.row) for i in s._images]==[(2,1),(2,2),(2,3)]`,p.file);
});

test('Excel 删除中间实拍和单个版本只移除对应原件，保留图位另一版', async t => {
  const p = await book.createProject(await setup(t));
  const names = ['one.png','two.png','three.png'];
  const slot = index => ({index,category:'产品展示',selectedOwnPhotos:names,confirmedPrompt:'原稿',confirmedFile:'saved.png',prompt:'改稿',previewFile:'new.png'});
  const studio = {ownPhoto:names[0],ownPhotos:names,ownPhotoMeta:{'two.png':{role:'brand_logo'}},slots:[slot(3),slot(4)]};
  const pixels = JSON.parse(python(`import io,base64,json
from PIL import Image
data=[]
for i in range(5):
 b=io.BytesIO();Image.new("RGB",(2,2),(i,0,0)).save(b,"PNG");data.append(base64.b64encode(b.getvalue()).decode())
print(json.dumps(data))`));
  const originals = Object.fromEntries([...names,'saved.png','new.png'].map((name,i)=>[name,pixels[i]]));
  await book.commitProject(p.file,{expectedRevision:p.revision,imageStudio:studio,studioImageData:originals});
  python(`from openpyxl import load_workbook
import sys
w=load_workbook(sys.argv[1]); s=w['生图']
for n in (7,4,3):
 s._images=[p for p in s._images if p.anchor._from.row+1!=n]
 s.delete_rows(n)
w.save(sys.argv[1]); w.close()`,p.file);
  const {imageStudio} = await book.readProject(p.file,{readOnly:true});
  assert.deepEqual(imageStudio.ownPhotos,['one.png','three.png']);
  assert.deepEqual(imageStudio.ownPhotoMeta,{});
  const [accepted,preview] = imageStudio.slots;
  assert.deepEqual(accepted.selectedOwnPhotos,imageStudio.ownPhotos);
  assert.equal(accepted.confirmedFile,'saved.png');
  assert.equal(accepted.previewFile,'saved.png');
  assert.equal(accepted.prompt,'原稿');
  assert.equal(preview.confirmedFile,undefined);
  assert.equal(preview.previewFile,'new.png');
  assert.equal(preview.prompt,'改稿');
  assert.deepEqual((await book.readStudioImage(p.file,'three.png')).toString('base64'),originals['three.png']);
  await assert.rejects(book.readStudioImage(p.file,'two.png'),{code:'IMAGE_NOT_FOUND'});
});

test('升级已有内嵌图片的项目：各版图片和草稿保留其中文提示词，卖点排序读回底稿', async t => {
  const p = await book.createProject(await setup(t));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
  const slot = {index:1,category:'主图',confirmedPrompt:'白色背景',confirmedFile:'one.png',prompt:'白色背景',previewFile:'one.png'};
  await book.commitProject(p.file,{expectedRevision:p.revision,imageStudio:{slots:[slot]},
    studioImageData:{'one.png':png.toString('base64')},append:{卖点提取:[{id:'s1',rank:1,point:'可调节支撑角度'}]}});
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); w['_Workbench']['B1']='distinct-scenes-34'
s=w['生图']; s.delete_rows(1,s.max_row); s.append(['图号','图片类别','提示词','图片','状态']); s.append([1,'主图','白色背景',None,'已确认'])
s._images[0].anchor._from.col=3
s=w['卖点提取']; s.insert_cols(1); s['A1']='排序'; s['A2']=3
w.save(sys.argv[1])`,p.file);
  const upgraded = await book.readProject(p.file);
  assert.equal(upgraded.sheets.卖点提取[0].rank,3);
  assert.deepEqual(await book.readStudioImage(p.file,'one.png'),png);
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['生图']
assert s['D2'].value=='白色背景' and s._images[0].anchor._from.col==2
assert '排序' not in [c.value for c in w['卖点提取'][1]]`,p.file);
  await book.commitProject(p.file,{expectedRevision:upgraded.revision,imageStudio:{slots:[
    {...slot,confirmedPrompt:'Fundo branco',confirmedPromptZh:'白色背景',prompt:'Fundo cinza',promptZh:'灰色背景'}
  ]}});
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['生图']
s.insert_cols(4); s['D1']='提示词'; s['E1']='提示词中文'; s['D2']='Fundo branco'; s['D3']='Fundo cinza'
w['_Workbench']['B1']='bilingual-studio-35'; w.save(sys.argv[1])`,p.file);
  await book.readProject(p.file);
  assert.deepEqual(await book.readStudioImage(p.file,'one.png'),png);
  python(`import sys
from openpyxl import load_workbook
s=load_workbook(sys.argv[1])['生图']
assert [r[3:] for r in list(s.values)[1:]]==[('白色背景','已确认'),('灰色背景','提示词草稿')]
assert s.auto_filter.ref=='A1:E3'
assert len(s._images)==1`,p.file);
});

test('旧项目目录中的实拍与未确认预览随普通读取迁入，缺图时保留原工作簿', async t => {
  const args = await setup(t);
  const p = await book.createProject(args);
  const directory = join(args.projectsDir,'生图',p.id);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC','base64');
  await mkdir(directory,{recursive:true});
  await writeFile(join(directory,'product.png'),png);
  python(`import sys,base64,hashlib,json,zlib
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); m=w['_Workbench']; s=w['生图']
w['卖点提取'].insert_cols(1);w['卖点提取']['A1']='排序'
state=json.loads(zlib.decompress(base64.b64decode(''.join(r[0] for r in list(m.values)[2:]))))
state['imageStudio']={'ownPhoto':'product.png','slots':[{'index':1,'category':'主图与产品展示','prompt':'预览稿','previewFile':'preview.png'}]}
raw=json.dumps(state,ensure_ascii=False).encode(); blob=base64.b64encode(zlib.compress(raw)).decode()
m.delete_rows(3,m.max_row); m['A2']=hashlib.sha256(raw).hexdigest()
for i in range(0,len(blob),15000): m.cell(3+i//15000,1,blob[i:i+15000])
m['B1']='combined-scenes-33'; s.delete_cols(5,2); s['C1']='确认提示词'; s['D1']='确认图片'; w.save(sys.argv[1])`,p.file);
  const before=await readFile(p.file);
  await assert.rejects(book.readProject(p.file),/preview\.png/);
  assert.deepEqual(await readFile(p.file),before);
  await writeFile(join(directory,'preview.png'),png);
  assert.deepEqual(await book.readStudioImage(p.file,'product.png'),png);
  await book.readProject(p.file);
  await rm(join(args.projectsDir,'生图'),{recursive:true});
  const moved=join(dirname(args.projectsDir),'moved.xlsx');
  await rename(p.file,moved);
  for (const name of ['product.png','preview.png']) assert.deepEqual(await book.readStudioImage(moved,name),png);
  assert.deepEqual(await readdir(args.projectsDir),[]);
});

test('批次和断点原子提交，重试去重，锁和版本冲突保留成功结果', async t => {
  const p = await book.createProject(await setup(t));
  const change = {expectedRevision:p.revision,batchId:'br:page1',append:{蓝鲸候选:[{id:'MLB17',price:51}],采集进度:[{id:'lanjing',page:1}]}};
  const saved = await book.commitProject(p.file,change);
  const repeat = await book.commitProject(p.file,change);
  assert.equal(saved.revision,repeat.revision);
  assert.equal(repeat.sheets.蓝鲸候选.length,1);
  await assert.rejects(book.commitProject(p.file,{expectedRevision:p.revision,project:{flow:'wrong'}}),{code:'REVISION_CONFLICT'});
  const lock = join(dirname(p.file),'~$'+basename(p.file));
  await writeFile(lock,'owner');
  await assert.rejects(book.commitProject(p.file,{expectedRevision:saved.revision,project:{flow:'wrong'}}),{code:'WORKBOOK_LOCKED'});
  await unlink(lock);
  const read=await book.readProject(p.file);
  assert.equal(read.sheets.采集进度[0].page,1);
  const competing=await Promise.allSettled(['a','b'].map(source=>book.commitProject(p.file,{
    expectedRevision:read.revision,append:{蓝鲸候选:[{id:source}],采集进度:[{id:source,page:2}]}
  })));
  assert.equal(competing.filter(result=>result.status==='fulfilled').length,1);
  assert.ok(['REVISION_CONFLICT','WORKBOOK_LOCKED'].includes(competing.find(result=>result.status==='rejected').reason.code));
  const final=await book.readProject(p.file);
  assert.deepEqual(final.sheets.蓝鲸候选.slice(1).map(x=>x.id),final.sheets.采集进度.slice(1).map(x=>x.id));
  assert.deepEqual(await readdir(dirname(p.file)),[basename(p.file)]);
});

test('采齐后替代的对比行和评论主题不再显示，Excel 手改回读仍保留其原始版本',async t=>{
  const project=await book.createProject(await setup(t));
  const batch=project.project.batch;
  const data=await book.commitProject(project.file,{expectedRevision:project.revision,append:{
    竞品分析:[{id:'a',batch,kind:'comparison',dimension:'旧维度',finding:'旧判断',superseded:true},{id:'b',batch,kind:'comparison',dimension:'新维度',finding:'当前结论'}],
    关键词:[{id:'kw1',term:'retired-old',batch,superseded:true},{id:'kw2',term:'adopted-new',batch,active:true}],
    评论原文:[{id:'r',batch,kind:'reviewTheme',theme:'旧主题',finding:'旧评论结论',superseded:true}]
  }});
  assert.equal((await book.readProject(data.file)).revision,data.revision);
  const check=python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); texts=[str(c.value) for n in ('竞品分析','评论分析','关键词提取') for row in w[n] for c in row if c.column < 10]
assert '旧维度' not in texts and '旧主题' not in texts and 'retired-old' not in texts and 'adopted-new' in texts
w['产品信息'].append(['补测字段','测试值','已确认'])
w.save(sys.argv[1]); print('ok')`,data.file);
  assert.equal(check,'ok');
  const read=await book.readProject(data.file);
  assert.deepEqual(read.sheets.竞品分析,data.sheets.竞品分析);
  assert.deepEqual(read.sheets.关键词,data.sheets.关键词);
  assert.deepEqual(read.sheets.评论原文,data.sheets.评论原文);
  assert.ok(read.sheets.本品资料.some(r=>r.field==='补测字段'));
});

test('输入当地语言可逐词匹配单复数，精确优先，相同归一结果需要类目 ID', async t => {
  const {catalogPath}=await setup(t);
  python(`from openpyxl import load_workbook
import sys
w=load_workbook(sys.argv[1])
for sh,code,entries in [('巴西','MLB',[('3','Secadores de Cabelo'),('4','Suportes de Pés'),('5','Suportes de Pé')]),('墨西哥','MLM',[('3','Secadores de Cabello')])]:
 for i,term in entries:
  w[sh].append([sh,code,code+i,term,term,'个护 › '+term,'Cuidado › '+term])
w.save(sys.argv[1])`,catalogPath);
  assert.equal((await book.lookupCategory('BR','SECADOR de cabelos',catalogPath)).categoryId,'MLB3');
  assert.equal((await book.lookupCategory('MX','cuidado > secador de cabello',catalogPath)).categoryId,'MLM3');
  assert.equal((await book.lookupCategory('BR','suportes de pé',catalogPath)).categoryId,'MLB5');
  await assert.rejects(book.lookupCategory('BR','suporte de pé',catalogPath),{code:'CATEGORY_AMBIGUOUS'});
});

test('直接在 Excel 编辑关键词，保留原稿，只标记实际引用的标题', async t => {
  const p=await book.createProject(await setup(t));
  const keywords=await book.commitProject(p.file,{expectedRevision:p.revision,append:{关键词:[{id:'k',term:'antes'},{id:'unused',term:'extra'}]},stages:{keywords:{status:'confirmed'}}});
  const draft=await book.commitProject(p.file,{expectedRevision:keywords.revision,append:{标题:[{id:'title1',text:'Título'}]},stages:{title:{status:'confirmed',inputs:['关键词:k']}}});
  const edit=(from,to)=>python(`from openpyxl import load_workbook
import sys
w=load_workbook(sys.argv[1]); c=next(c for row in w['关键词提取'] for c in row if c.value==sys.argv[2]); c.value=sys.argv[3]; w.save(sys.argv[1])`,p.file,from,to);
  edit('extra','fora');
  assert.equal((await book.readProject(p.file)).stages.title.status,'confirmed');
  edit('antes','depois');
  const read=await book.readProject(p.file);
  assert.equal(read.stages.title.status,'review');
  assert.equal(read.sheets.标题[0].text,'Título');
  assert.ok(JSON.stringify(read.sheets.版本记录).includes('antes'));
  assert.ok(read.revision>draft.revision);
  assert.equal((await book.readProject(p.file)).revision,read.revision);
});

test('确认价格才沿用项目并保留证据，确认跨市场才带入已确认资料另建', async t => {
  const args=await setup(t);
  const p=await book.createProject({...args,facts:[{id:'yes',field:'材质',value:'钢',confirmed:true},{id:'no',field:'尺寸',value:'7'}]});
  await book.commitProject(p.file,{expectedRevision:p.revision,append:{蓝鲸候选:[
    {id:'within',价格:75,价格依据:'活动价专列',币种:'BRL'},{id:'outside',折后价:74,价格依据:'活动价专列'},
    {id:'plain',售价:111},{id:'noEvidence',折后价:90},{id:'wrongCurrency',折后价:90,价格依据:'活动价专列',币种:'USD'},
    {id:'historical',售价:300,原始字段:{'折后价（BRL）':'R$ 110,00'}},
    {id:'dollar',原始字段:{折后价:100,货币:'USD'}}
  ]}});
  const edit=(updates)=>python(`import sys,json
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['产品信息']
for key,value in json.loads(sys.argv[2]).items():
 row=next(r for r in s.iter_rows(min_row=2) if r[0].value==key); row[1].value=value
w.save(sys.argv[1])`,p.file,JSON.stringify(updates));
  edit({'价格':150});
  const pending=await book.readProject(p.file);
  assert.ok(pending.pendingChanges);
  assert.equal(pending.project.price,100);
  await assert.rejects(book.commitProject(p.file,{expectedRevision:pending.revision,project:{flow:'next'}}),{code:'PENDING_CHANGES'});
  const newPrice=await book.confirmExternal(p.file,{expectedRevision:pending.revision,accept:true,...args});
  assert.equal(newPrice.file,p.file);
  assert.equal(newPrice.project.price,150);
  assert.deepEqual(newPrice.project.priceReview.reusableIds,['within','historical']);
  edit({'市场':'MX','类目路径':'Acessórios2 › Suporte'});
  const moved=await book.readProject(p.file);
  const fork=await book.confirmExternal(p.file,{expectedRevision:moved.revision,accept:true,catalogPath:args.catalogPath});
  assert.equal(dirname(fork.file),await realpath(args.projectsDir));
  assert.notEqual(fork.file,p.file);
  assert.equal(fork.project.market,'MX');
  assert.equal(fork.project.categoryId,'MLM2');
  assert.deepEqual(fork.sheets.本品资料.map(r=>r.id),['yes']);
  assert.equal((await book.readProject(p.file)).project.market,'BR');
});

test('只读查看不动盘，同次外部合并与批次提交保留嵌图和长文本',async t=>{
  const p=await book.createProject(await setup(t));
  const long='图😀='.repeat(14000);
  const initial=await book.commitProject(p.file,{expectedRevision:p.revision,append:{本品资料:[
    {id:'f',value:'原值',detail:long},{id:'report',field:'报告全文',value:long}
  ]}});
  python(`from io import BytesIO
from PIL import Image
from openpyxl import load_workbook
from openpyxl.drawing.image import Image as SheetImage
import sys
w=load_workbook(sys.argv[1]); s=w['产品信息']; next(c for row in s for c in row if c.value=='原值').value='修改值'
report=next(row for row in s if row[0].value=='报告全文')
tail=s.cell(report[0].row+1,2); assert tail.value.endswith('图😀=')
tail.value+='补正'; tail.data_type='s'
b=BytesIO(); Image.new('RGB',(20,20),'red').save(b,format='PNG'); b.seek(0); s.add_image(SheetImage(b),'H5'); w.save(sys.argv[1])`,p.file);
  const {readFile}=await import('node:fs/promises');
  const before=await readFile(p.file);
  const preview=await book.readProject(p.file,{readOnly:true});
  assert.equal(preview.revision,initial.revision+1);
  assert.deepEqual(await readFile(p.file),before);
  const saved=await book.commitProject(p.file,{expectedRevision:preview.revision,append:{蓝鲸候选:[{id:'p'}]}});
  assert.equal(saved.sheets.本品资料[0].detail,long);
  assert.equal(saved.sheets.本品资料[0].value,'修改值');
  assert.equal(saved.sheets.本品资料.find(row=>row.id==='report').value,long+'补正');
  assert.equal(python("import sys; from openpyxl import load_workbook; print(len(load_workbook(sys.argv[1])['产品信息']._images))",p.file),'1');
});

test('外部修改标题生成可独立引用的版本，表内展示复核状态',async t=>{
  const p=await book.createProject(await setup(t));
  const title=await book.commitProject(p.file,{expectedRevision:p.revision,append:{标题:[{id:'current',text:'Antes',version:'initial'}]},stages:{keywords:{status:'confirmed'},title:{status:'confirmed'}}});
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['生成链接内容']; next(c for row in s for c in row if c.value=='Antes').value='Depois'; w.save(sys.argv[1])`,title.file);
  const updated=await book.readProject(p.file);
  assert.notEqual(updated.sheets.标题[0].version,'initial');
  assert.equal(updated.stages.title.status,'review');
  assert.equal(python("import sys; from openpyxl import load_workbook; print(any(c.value=='待复核' for row in load_workbook(sys.argv[1])['生成链接内容'] for c in row))",p.file),'True');
  assert.equal((await book.readProject(p.file)).revision,updated.revision);
});

test('同时读回三栏时分别保留手改稿，确认标题后继续复核五点及详情',async t=>{
  const p=await book.createProject(await setup(t));
  const stages=Object.fromEntries(['keywords','title','selling','points','description'].map(key=>[key,{status:'confirmed'}]));
  const sheets=['标题','五点','详细描述'];
  await book.commitProject(p.file,{expectedRevision:p.revision,stages,
    append:Object.fromEntries(sheets.map(sheet=>[sheet,[{id:'current',text:'Original',zh:'原稿'}]]))});
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1])
for row in w['生成链接内容']:
    if row[2].value == 'Original':
        row[2].value = 'Editado'
w.save(sys.argv[1])`,p.file);
  const merged=await book.readProject(p.file);
  assert.equal(merged.stages.selling.status,'confirmed');
  for (const stage of ['title','points','description']) assert.equal(merged.stages[stage].excelEdited,true);
  const confirmed=await book.commitProject(p.file,{expectedRevision:merged.revision,stages:{title:{status:'confirmed'}}});
  assert.equal(confirmed.stages.title.excelEdited,undefined);
  assert.equal(confirmed.stages.points.excelEdited,true);
  assert.equal(confirmed.stages.description.excelEdited,true);
  for (const sheet of sheets)
    assert.ok(confirmed.sheets.版本记录.some(r=>r.source==='外部 Excel' && r.reference===sheet+':current' && r.after.text==='Editado'));
});

test('旧工作簿迁移时将本批社媒原话和可点击的原帖链接写在竞品选取后',async t=>{
  const p=await book.createProject(await setup(t));
  const scene={scene:'用户需要在固定支架前先找平。',quote:'Marquei a posição antes de prender o suporte.',
    platform:'Reddit',url:'https://www.reddit.com/r/tools/comments/example/comment/source/'};
  const research={batch:p.project.batch,scenes:[scene],coverage:[{platform:'X',verifiedScenes:0}]};
  const saved=await book.commitProject(p.file,{expectedRevision:p.revision,project:{socialSceneResearch:research}});
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); w.remove(w['场景']); w['_Workbench']['B1']='business-columns-28'
w['卖点提取'].insert_cols(1);w['卖点提取']['A1']='排序'
w.save(sys.argv[1])`,p.file);
  const migrated=await book.readProject(p.file);
  assert.deepEqual(migrated.project.socialSceneResearch,saved.project.socialSceneResearch);
  assert.deepEqual(JSON.parse(python(`import json,sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['场景']
assert w.sheetnames[:4]==['产品信息','竞品选取','场景','竞品分析']
assert s.max_row==2 and s.max_column==5
assert s['D2'].hyperlink.target==s['D2'].value
print(json.dumps(list(s.values),ensure_ascii=False))
s['A2']='修订后的中文场景。'; w.save(sys.argv[1])`,p.file)),
    [['场景中文','外文','平台','来源链接','来源类型'],[scene.scene,scene.quote,scene.platform,scene.url,'社媒']]);
  const edited=await book.readProject(p.file);
  assert.deepEqual(edited.project.socialSceneResearch,{...research,scenes:[{...scene,scene:'修订后的中文场景。'}]});
  await book.commitProject(p.file,{expectedRevision:edited.revision,project:{batch:'next-batch'}});
  assert.equal(python("from openpyxl import load_workbook; import sys; print(load_workbook(sys.argv[1])['场景'].max_row)",p.file),'1');
});

test('场景合表先跨来源去重再分别填足十五条，保留不同条件及完整底稿',async t=>{
  const p=await book.createProject(await setup(t));
  const batch=p.project.batch;
  const scenes=Array.from({length:18},(_,i)=>({scene:'社媒场景'+i,platform:'Reddit',quote:'User quote '+i,url:'https://example.org/post/'+i}));
  scenes[0].scene='用户在户外使用Ａ型工具定位，间距 1.5 米。';
  scenes[1].scene='买家在室外用a型工具定位，间距1.5米';
  scenes[2].scene='买家在室外用a型工具定位，间距15米';
  const rows=Array.from({length:18},(_,i)=>({id:'peer'+i,batch,kind:'comparison',dimension:i===17?'安装':'使用时间',
    scene:'竞品场景'+i,platform:'Amazon',productIdentity:'amazon:'+i,competitor:'产品'+i,
    sceneEvidence:[{quote:'Buyer quote '+i,source:'https://example.org/review/'+i}],链接:'https://example.org/product/'+i}));
  const comparison=[{...rows[0],id:'retired',superseded:true,scene:'失效场景'},{...rows[0],id:'old',batch:'other',scene:'旧场景'},
    {...rows[0],id:'cross-source',scene:'在室外利用 A 型工具定位。间距 1.5 米！'},
    {...rows[0],id:'same-task',scene:'近距离在露天标记，使用的是 A 型工具，两点相隔一米半'},
    {...rows[0],id:'compound',scene:'竞品场景0；竞品场景2'},
    ...rows,{...rows[17],id:'duplicate',scene:'竞品场景17。'}];
  const sceneTaskGroups={batch,groups:[[scenes[0].scene,comparison.find(r=>r.id==='same-task').scene]]};
  await book.commitProject(p.file,{expectedRevision:p.revision,project:{socialSceneResearch:{batch,scenes},sceneTaskGroups},append:{竞品分析:comparison}});
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['场景']; rows=list(s.values)[1:]
assert len(rows)==30 and [r[4] for r in rows]==['社媒']*15+['竞品']*15
assert len({r[0] for r in rows})==30 and '竞品场景17' in [r[0] for r in rows]
assert '社媒场景15' in [r[0] for r in rows]
assert not any('露天' in r[0] or '；' in r[0] for r in rows)
assert [r[0] for r in rows if '定位' in r[0]]==['用户在户外使用Ａ型工具定位，间距 1.5 米。','买家在室外用a型工具定位，间距15米']
for i,(scene,quote,platform,url,source) in enumerate(rows,2):
    assert s.cell(i,4).hyperlink.target==url
    if source=='竞品':
        n=scene.removeprefix('竞品场景'); assert quote=='Buyer quote '+n and url.endswith('/review/'+n)
s['A3']='修改社媒'; w.save(sys.argv[1])`,p.file);
  const updated=await book.readProject(p.file);
  assert.equal(updated.project.socialSceneResearch.scenes.length,18);
  assert.equal(updated.project.socialSceneResearch.scenes[2].scene,'修改社媒');
  assert.deepEqual(updated.project.sceneTaskGroups,sceneTaskGroups);
  assert.equal(updated.sheets.竞品分析.filter(row=>row.batch===batch && !row.superseded).length,22);
});

test('十张可见表保留隐含证据；直接增删资料、新增关键词均可用',async t=>{
  const p=await book.createProject({...await setup(t),facts:[{id:'old',field:'将删除',value:'旧值'},{id:'keep',field:'材质',value:'钢',内部证据:{原始:'保留'}}]});
  const cursor=JSON.stringify({runId:'opaque-run',page:2,offset:4,signature:'opaque-signature'});
  const coverage=JSON.stringify({page:2,rowStart:1,rowEnd:4,total:63,覆盖口径:'商品页核价'});
  await book.commitProject(p.file,{expectedRevision:p.revision,project:{paused:true,pauseSource:'bluewhale'},append:{采集进度:[
    {id:'cp',source:'bluewhale',page:2,cursor,coverage,status:'running',batch:p.project.batch},
    {id:'pg',kind:'page',source:'bluewhale',page:2,cursor,coverage,status:'running',batch:p.project.batch}
  ]}});
  const inspected=JSON.parse(python(`import sys,json
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); visible=[s.title for s in w if s.sheet_state=="visible"]
for name,expected in {'产品信息':['资料项','内容','确认状态'],'关键词提取':['关键词','中文对照','词层','搜索意图'],'评论原文':['评论原文'],'评论分析':['主题','评价倾向','分析结论','评论原文']}.items():
 assert [c.value for c in w[name][1]]==expected
data=[c.value for name in visible for row in w[name] for c in row if c.value is not None]
s=w['产品信息']; s.delete_rows(next(c.row for r in s for c in r if c.value=='将删除'))
s.append(['长度','19 cm','已确认'])
k=w['关键词提取']; new={'关键词':'secador','中文对照':'吹风机'}
k.append([new.get(c.value) for c in k[1]])
w.save(sys.argv[1]);print(json.dumps([visible,data],ensure_ascii=False,default=str))`,p.file));
  assert.deepEqual(inspected[0],['产品信息','竞品选取','场景','竞品分析','评论原文','评论分析','关键词提取','卖点提取','生成链接内容','生图']);
  const copyHeaders = JSON.parse(python(`import sys,json
from openpyxl import load_workbook
s=load_workbook(sys.argv[1])['生成链接内容']
print(json.dumps([c.value for c in s[1]],ensure_ascii=False))`,p.file));
  assert.deepEqual(copyHeaders,['位置','版本','当地语言内容','中文对照','确认状态','用户优化提示词']);
  assert.doesNotMatch(JSON.stringify(inspected[1]),/opaque-signature|opaque-run|__定位|记录 ID/u);
  assert.ok(!inspected[1].includes('已存批次'));
  const read=await book.readProject(p.file);
  assert.deepEqual(read.sheets.本品资料.map(f=>f.field),['材质','长度']);
  assert.deepEqual(read.sheets.本品资料[0].内部证据,{原始:'保留'});
  assert.equal(read.sheets.本品资料[0].id,'keep');
  assert.ok(read.sheets.本品资料[1].id && !['keep','old'].includes(read.sheets.本品资料[1].id));
  assert.equal(read.sheets.本品资料[1].confirmed,true);
  assert.equal(read.sheets.关键词[0].batch,p.project.batch);
  assert.equal(read.sheets.关键词[0].active,true);
  assert.equal(read.sheets.采集进度[0].cursor,cursor);
});

test('二十七版读回手改后移除隐藏列，同文评论整行排序后仍保留各自的来源', async t => {
  const project=await book.createProject(await setup(t));
  const reviews=[
    {id:'r1',评论原文:'同一条评价',页码:1},
    {id:'r2',评论原文:'另一条评价',页码:2},
    {id:'r3',评论原文:'同一条评价',页码:3}
  ];
  const saved=await book.commitProject(project.file,{expectedRevision:project.revision,append:{评论原文:reviews}});
  restorePublishedLayout(saved.file,'copy-version-rows-27');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['评论原文']
assert [c.value for c in s[1]]==['评论原文','__来源表','__定位','__分段']
assert all(s.column_dimensions[c.column_letter].hidden for c in s[1][1:])
s['A3']='旧表手改'; w.save(sys.argv[1]); w.close()`,saved.file);
  const before=await readFile(saved.file);
  const preview=await book.readProject(saved.file,{readOnly:true});
  assert.equal(preview.sheets.评论原文.find(row=>row.id==='r2').评论原文,'旧表手改');
  assert.deepEqual(await readFile(saved.file),before);
  const migrated=await book.readProject(saved.file);
  assertBusinessColumns(saved.file);
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['评论原文']
assert [c.value for c in s['A'][1:]]==['同一条评价','旧表手改','同一条评价']
s.move_range('A4:A4',rows=1)
s.move_range('A2:A3',rows=1)
s.move_range('A5:A5',rows=-3)
s['A2']='第三页评论更正'
w.save(sys.argv[1]); w.close()`,saved.file);
  const edited=await book.readProject(saved.file);
  assert.deepEqual(edited.sheets.评论原文,migrated.sheets.评论原文.map(row=>
    row.id==='r3'?{...row,评论原文:'第三页评论更正'}:row));
  assert.equal((await book.readProject(saved.file)).revision,edited.revision);
});

test('Excel 插行继承上一行格式时，新增关键词与原记录分别读回', async t => {
  const project = await book.createProject(await setup(t));
  await book.commitProject(project.file,{expectedRevision:project.revision,append:{关键词:[
    {id:'original',term:'laser',reason:'原始依据'},{id:'second',term:'verde'}
  ]}});
  python(`import sys
from copy import copy
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['关键词提取']; s.insert_rows(3)
for before,added in zip(s[2],s[3]): added._style=copy(before._style)
s['A3']='tripé'; w.save(sys.argv[1]); w.close()`,project.file);
  const rows = (await book.readProject(project.file)).sheets.关键词;
  assert.deepEqual(rows.map(row=>row.term),['laser','tripé','verde']);
  assert.deepEqual([rows[0].id,rows[0].reason,rows[2].id],['original','原始依据','second']);
  assert.ok(!['original','second'].includes(rows[1].id));
});

test('旧七表迁移保留手改并支持新词层和卖点映射的 Excel 往返',async t=>{
  const p=await book.createProject(await setup(t));
  await book.commitProject(p.file,{expectedRevision:p.revision,append:{
    关键词:[{id:'kw',term:'secador',zh:'吹风机',active:true,batch:p.project.batch}],
    卖点提取:[{id:'sell',point:'调速',feature:'三档',active:true,batch:p.project.batch}]
  }});
  restorePublishedLayout(p.file);
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); k=w['关键词提取']; s=w['卖点提取']
for sheet,labels in [(k,{'词层','搜索意图','建议位置','必须前台','进入 ST'}),(s,{'决策环节','需求类型','痛点或痒点','用户问题','问题来源','证据类型','本品证据原文','关联关键词','图片模块'})]:
    for c in reversed(sheet[1]):
        if c.value in labels: sheet.delete_cols(c.column)
next(c for c in s[1] if c.value=='解决方案').value='本品参数或功能'
s.cell(2,next(c.column for c in s[1] if c.value=='本品参数或功能')).value='三档可选'
w['_Workbench']['B1']='research-extraction-5';w.save(sys.argv[1])`,p.file);
  const migrated=await book.readProject(p.file);
  assert.equal(migrated.sheets.卖点提取[0].feature,'三档可选');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1])
assert not {'建议位置','必须前台','进入 ST'}.intersection(c.value for c in w['关键词提取'][1])
for name,edits in [('关键词提取',{'词层':'核心','搜索意图':'寻找吹风机'}),('卖点提取',{'适用场景':'夜间使用','图片模块':'展示三档开关','用户问题':'有几档？'})]:
    sheet=w[name]
    for label,value in edits.items(): sheet.cell(2,next(c.column for c in sheet[1] if c.value==label)).value=value
w.save(sys.argv[1])`,p.file);
  const updated=await book.readProject(p.file);
  assert.equal(updated.sheets.关键词[0].searchIntent,'寻找吹风机');
  assert.equal(updated.sheets.卖点提取[0].scenario,'夜间使用');
  assert.equal(updated.sheets.卖点提取[0].imageModule,'展示三档开关');
  assert.equal(updated.sheets.卖点提取[0].questionSource,'用户编辑');
});

test('卖点可见表按勾选分组，旧表述省去泛称且原始证据可回读',async t=>{
  const p=await book.createProject(await setup(t));
  const saved=await book.commitProject(p.file,{expectedRevision:p.revision,append:{卖点提取:[
    {id:'pending',batch:p.project.batch,rank:1,point:'本品配备三脚架',active:false,userSelected:false},
    {id:'chosen',batch:p.project.batch,rank:2,point:'本品的后滤网可拆',proof:'本品的后滤网可拆',active:true,userSelected:true}
  ]}});
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['卖点提取']; cols={c.value:c.column for c in s[1]}
assert [s.cell(i,cols['候选卖点']).value for i in (2,3)]==['后滤网可拆','配备三脚架']
assert s.cell(2,cols['本品证据原文']).value=='本品的后滤网可拆'
s.cell(2,cols['候选卖点']).value='本品的后滤网可拆'
s.cell(3,cols['候选卖点']).value='三脚架随箱附带'
w.save(sys.argv[1]); w.close()`,saved.file);
  const updated=await book.readProject(saved.file);
  const rows=updated.sheets.卖点提取;
  assert.deepEqual(rows.map(r=>[r.id,r.point,r.active]),[['pending','三脚架随箱附带',false],['chosen','本品的后滤网可拆',true]]);
});

test('卖点工作表升级时保留旧版手改、问题来源和证据类型，预览不改文件', async t => {
  const p=await book.createProject(await setup(t));
  const row={id:'s1',batch:p.project.batch,point:'后滤网可拆卸',userQuestion:'滤网怎么清理？',
    questionSource:'买家评论原文',evidenceType:'工艺',proof:'旋下后盖可取出滤网',feature:'可拆滤网'};
  await book.commitProject(p.file,{expectedRevision:p.revision,append:{卖点提取:[row]}});
  const inspect = () => JSON.parse(python(`import json,sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1],read_only=True); s=w['卖点提取']
print(json.dumps(dict(zip(*list(s.values)[:2])),ensure_ascii=False)); w.close()`,p.file));
  function checkCurrent() {
    const cells=inspect();
    for (const hidden of ['问题来源','证据类型']) assert.ok(!Object.hasOwn(cells,hidden));
    assert.equal(cells['用户问题'],row.userQuestion);
    assert.equal(cells['本品证据原文'],row.proof);
  }
  checkCurrent();
  restorePublishedLayout(p.file,'bilingual-product-category-21');
  const old=inspect();
  assert.equal(old['问题来源'],row.questionSource);
  assert.equal(old['证据类型'],row.evidenceType);
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['卖点提取']
s.cell(2,next(c.column for c in s[1] if c.value=='解决方案')).value='旋下后盖取出滤网'
w.save(sys.argv[1]); w.close()`,p.file);
  const bytes=await readFile(p.file);
  const expected={...row,feature:'旋下后盖取出滤网'};
  assert.deepEqual((await book.readProject(p.file,{readOnly:true})).sheets.卖点提取,[expected]);
  assert.deepEqual(await readFile(p.file),bytes);
  const migrated=await book.readProject(p.file);
  assert.deepEqual(migrated.sheets.卖点提取,[expected]);
  checkCurrent();
  assert.equal((await book.readProject(p.file)).revision,migrated.revision);
});

test('旧版工作簿先合并手改再迁移；只读预览保留源文件，反复打开版本稳定',async t=>{
  const p=await book.createProject({...await setup(t),facts:[{id:'f1',field:'规格',value:'before'}]});
  // Reconstruct the published v1 wire format independently of the current writer.
  python(`from openpyxl import load_workbook,Workbook
import base64,hashlib,json,sys,zlib
path=sys.argv[1]; source=load_workbook(path); rows=list(source['_Workbench'].values)
d=json.loads(zlib.decompress(base64.b64decode(''.join(r[0] for r in rows[2:]))))
w=Workbook(); info=w.active;info.title='项目信息';info.append(['字段','值']); d['labels']={'项目信息':{}}
def val(v):return json.dumps(v,ensure_ascii=False) if isinstance(v,(list,dict)) else v
for key,v in d['project'].items():
 d['labels']['项目信息'][key]=key; info.append([key,val(v)])
for name,records in d['sheets'].items():
 s=w.create_sheet(name);keys=list(dict.fromkeys(['id']+[k for r in records for k in r]))
 d['labels'][name]={k:k for k in keys};s.append(keys)
 for r in records:s.append([val(r.get(k)) for k in keys])
raw=json.dumps(d,ensure_ascii=False).encode();m=w.create_sheet('_Workbench');m.sheet_state='veryHidden'
for value in ['workbench/1',hashlib.sha256(raw).hexdigest(),base64.b64encode(zlib.compress(raw)).decode()]:m.append([value])
next(c for row in w['本品资料'] for c in row if c.value=='before').value='after'
w.save(path)`,p.file);
  const readOnly=await book.readProject(p.file,{readOnly:true});
  assert.equal(readOnly.sheets.本品资料[0].value,'after');
  assert.equal(python("import sys;from openpyxl import load_workbook;print(load_workbook(sys.argv[1])['_Workbench']['A1'].value)",p.file),'workbench/1');
  const migrated=await book.readProject(p.file);
  assert.equal(migrated.revision,p.revision+1);
  assert.equal(migrated.sheets.版本记录.at(-1).source,'外部 Excel');
  assert.equal((await book.readProject(p.file)).revision,migrated.revision);
  assert.equal(python("import sys;from openpyxl import load_workbook;print(load_workbook(sys.argv[1])['_Workbench']['A1'].value)",p.file),'workbench/2');
});

test('四表项目先读入旧评论手改，再分表并紧凑展示对照和价格证据', async t => {
  const p = await book.createProject(await setup(t));
  const priceText = 'R$\n204\n,\n90\nR$\n136\n,\n53\n33% OFF\n\n12x\nR$\n13\n,\n49\nVer os meios de pagamento';
  const after = await book.commitProject(p.file,{expectedRevision:p.revision,append:{
    评论原文:[{id:'r',标题:'Produto',评论原文:'original',链接:'https://example.org/item'}],
    官网竞品:[{id:'c',标题:'Produto',折后价:136.53,币种:'BRL',价格依据:priceText,价格核对状态:'已核实'}]
  }});
  restorePublishedLayout(p.file);
  python(`from openpyxl import load_workbook
import sys
p=sys.argv[1]; w=load_workbook(p); s=w['竞品分析']; s.delete_rows(1,s.max_row)
del w['评论分析']; del w['关键词提取']; del w['卖点提取']; w['_Workbench']['B1']='wrapped-2'
s.append(['类型','商品或主题','平台','折后价','蓝鲸同步售价','币种','销量与周期','要点、评论或分析','详细描述','依据与差异','来源链接','批次','__来源表','__定位','__分段'])
s.append(['官网竞品','Produto',None,136.53,None,'BRL',None,None,None,'价格依据：'+sys.argv[2]+'\\n价格核对状态：已核实',None,None,'官网竞品','c',0])
s.append(['评论原文','Produto',None,None,None,None,None,'manualmente editado',None,None,'https://example.org/item',None,'评论原文','r',0])
w.save(p)`,p.file,priceText);
  const preview = await book.readProject(p.file,{readOnly:true});
  assert.equal(preview.sheets.评论原文[0].评论原文,'manualmente editado');
  const updated = await book.readProject(p.file);
  assert.equal(updated.revision,after.revision+1);
  assert.equal(updated.sheets.官网竞品[0].价格依据,priceText);
  const snapshot=await book.commitProject(p.file,{expectedRevision:updated.revision,append:{
    竞品分析:[{id:'cmp',kind:'comparison',dimension:'风温',ownValue:'未提供',competitorValue:'两档',priceBand:'高价',
      competitor:'Produto',price:136.53,currency:'BRL',impact:'热敏头发的可用场景',finding:'本品尚无温档资料',
      evidence:'说明书第 3 页',question:'本品是否可以切换风温？'}],
    评论原文:[{id:'theme',kind:'reviewTheme',theme:'温档',sentiment:'负面',finding:'顾客提到切换困难',evidence:'第 1 页评论',标题:'Produto'}]
  }});
  const view=JSON.parse(python(`import sys,json
from openpyxl import load_workbook
w=load_workbook(sys.argv[1])
def view(name):
 s=w[name]; labels=[c.value for c in s[1]]; return [dict(zip(labels,row)) for row in list(s.values)[1:]]
print(json.dumps([view('竞品分析'),view('评论分析'),view('竞品选取'),view('评论原文')],ensure_ascii=False))`,p.file));
  const [matrix,observations,listings,reviews]=view;
  assert.equal(matrix.length,1);
  assert.ok(!('蓝鲸同步售价' in matrix[0]));
  assert.equal(matrix[0].对比维度,'风温');
  assert.equal(matrix[0].本品,'未提供');
  assert.equal(matrix[0].价格层级,'高价');
  assert.equal(matrix[0].价格,'136.53 BRL');
  assert.equal(matrix[0].待补问题,'本品是否可以切换风温？');
  assert.ok(!('价格依据' in listings[0]) && !('批次' in listings[0]));
  for (const label of ['类型','批次','币种']) assert.ok(!(label in matrix[0]),label);
  for (const label of ['页码','批次','判断依据']) assert.ok(!(label in reviews[0]),label);
  assert.equal(observations.length,1);
  assert.ok(!('批次' in observations[0]));
  assert.equal(reviews[0].评论原文,'manualmente editado');
  assert.equal(observations[0].分析结论,'顾客提到切换困难');
  assert.equal((await book.readProject(p.file)).revision,snapshot.revision);
});

test('同商品主图嵌在对照首列并复用，缺图有说明，清除来源文件后仍可续存', async t => {
  const p=await book.createProject(await setup(t));
  const img=join(dirname(p.file),'reference.png');
  python("from PIL import Image;import sys; Image.new('RGB',(500,250),'#337766').save(sys.argv[1])",img);
  const official={id:'c',商品ID:'MLB12345',平台:'美客多',标题:'Produto',主图缓存路径:'reference.png',imageSourceLabel:'目录图，报价封面待核实',imageSourcePage:'https://example.org/catalog',batch:p.project.batch};
  const comparison={id:'cmp',kind:'comparison',productId:'MLB12345',dimension:'风速',competitor:'Produto',batch:p.project.batch};
  const saved=await book.commitProject(p.file,{expectedRevision:p.revision,append:{
    官网竞品:[official,{...official,id:'other',商品ID:'MLB67890',主图缓存路径:null,标题:'另一个商品'}],竞品分析:[comparison]
  }});
  await unlink(img);
  const check=()=>JSON.parse(python(`import sys,json,zipfile
from openpyxl import load_workbook
p=sys.argv[1]; w=load_workbook(p); s=w['竞品分析']; selected=w['竞品选取']
assert '报价封面待核实' in s['A2'].comment.text and 'https://example.org/catalog' in selected['A2'].comment.text
print(json.dumps([s['A1'].value,selected['A3'].value,[(i.anchor._from.row+1,i.anchor._from.col,i.width,i.height,i.anchor.ext.cx//9525,i.anchor.ext.cy//9525) for ws in (s,selected) for i in ws._images],len([n for n in zipfile.ZipFile(p).namelist() if n.startswith('xl/media/')])],ensure_ascii=False))`,p.file));
  const expected=['主图','未采到主图',[[2,0,500,250,136,68],[2,0,500,250,136,68]],1];
  assert.deepEqual(check(),expected);
  const next=await book.commitProject(p.file,{expectedRevision:saved.revision,project:{imageTestRevision:1}});
  assert.deepEqual(check(),expected);
  assert.equal((await book.readProject(p.file)).revision,next.revision);
});

test('竞品跨来源合并保留完整底稿，评论原文和主题分表编辑并按本批主题计图',async t=>{
  const p=await book.createProject(await setup(t));
  const batch=p.project.batch;
  const saved=await book.commitProject(p.file,{expectedRevision:p.revision,append:{
    蓝鲸候选:[{id:'blue',商品ID:'MLB1234',batch,标题:'蓝鲸同期标题',蓝鲸同步售价:80}],
    官网竞品:[{id:'web',链接:'https://www.mercadolivre.com.br/p/MLB8000?pdp_filters=item_id%3AMLB1234',
      batch,平台:'美客多',标题:'官网标题',折后价:65,币种:'BRL',价格核对状态:'已核实',价格依据:'已核价',页面要点:['一','二'],详细描述:'详情原文',
      中文译文:{标题:{source:'官网标题',text:'中文标题'},页面要点:{source:['一','二'],text:['第一条','第二条']},
        详细描述:{source:'详情原文',text:'详情译文'}}},
      {id:'amazon',平台:'Amazon',ASIN:'B000000001',标题:'Reference',页面要点:['About this item'],详细描述:'Historical description',
        中文译文:{详细描述:{source:'Historical description',text:'历史详情'}}}],
    评论原文:[
      {id:'r1',batch,页码:3,评论原文:'原文 1'},{id:'a',batch,kind:'reviewTheme',theme:'使用场景',sentiment:'正向'},
      {id:'r2',batch,评论原文:'原文 2'},{id:'b',batch,kind:'reviewTheme',theme:'附件',sentiment:'负向'},
      {id:'old',batch:'previous',kind:'reviewTheme',theme:'上一批',sentiment:'负向'},
      {id:'retired',batch,kind:'reviewTheme',superseded:true,sentiment:'负向'}
    ]
  }});
  python(`from openpyxl import load_workbook
import sys
w=load_workbook(sys.argv[1]);s=w['竞品选取'];h={c.value:c.column for c in s[1]}
assert s.max_row==3 and [s.cell(2,h[k]).value for k in ('价格','币种','标题','五点描述','详细描述')]==[65,'BRL','官网标题','一\\n二','详情原文']
assert [s.cell(2,h[k]).value for k in ('标题（中文）','五点描述（中文）','详细描述（中文）')]==['中文标题','第一条\\n第二条','详情译文']
amazon_detail='不适用（Amazon 不采集详细描述）'
assert [s.cell(3,h[k]).value for k in ('平台','标题','五点描述','详细描述','详细描述（中文）')]==['Amazon','Reference','About this item',amazon_detail,amazon_detail]
assert w['竞品分析'].max_row==1
assert '批次' not in [c.value for c in w['关键词提取'][1]]
themes=w['评论分析'];raw=w['评论原文']
assert raw.max_row==3 and themes.max_row==4
chart=themes._charts[0];values=chart.series[0].val.numLit.pt
assert [float(p.v) for p in values]==[1,1] and chart.anchor._from.col>=themes.max_column
s.cell(2,h['详细描述']).value='核对后的详情'
themes.delete_rows(3);raw.cell(3,1).value='补正的原文';w.save(sys.argv[1])`,p.file);
  const edited=await book.readProject(p.file);
  assert.equal(edited.sheets.官网竞品[0].详细描述,'核对后的详情');
  assert.equal(edited.sheets.官网竞品[0].价格依据,'已核价');
  assert.deepEqual(edited.sheets.官网竞品.find(row=>row.id==='amazon'),saved.sheets.官网竞品.find(row=>row.id==='amazon'));
  assert.equal(edited.sheets.评论原文.find(row=>row.id==='r1').页码,3);
  python(`from openpyxl import load_workbook
import sys
s=load_workbook(sys.argv[1])['竞品选取'];h={c.value:c.column for c in s[1]}
assert s.cell(2,h['详细描述（中文）']).value=='待翻译'`,p.file);
  assert.deepEqual(edited.sheets.蓝鲸候选,saved.sheets.蓝鲸候选);
  assert.deepEqual(edited.sheets.评论原文.map(r=>r.id),['r1','a','r2','old','retired']);
  assert.equal(edited.sheets.评论原文[2].评论原文,'补正的原文');
  assert.equal(python(`from openpyxl import load_workbook
import sys
charts=load_workbook(sys.argv[1])['评论分析']._charts
assert len(charts)==1;print([float(v.v) for v in charts[0].series[0].val.numLit.pt])`,p.file),'[1.0]');
  assert.equal((await book.readProject(p.file)).revision,edited.revision);
});

test('旧五表的关键词与十五版卖点手改先合并，隐藏的状态、选择及批次保留',async t=>{
  const p=await book.createProject(await setup(t));
  const current=await book.commitProject(p.file,{expectedRevision:p.revision,
    append:{关键词:[{id:'k',term:'secador',active:true},{id:'raw',关键词:'secador portátil',输入词:'secador',来源:'官网联想'}]},
    stages:{keywords:{status:'confirmed'}}});
  restorePublishedLayout(p.file);
  python(`from openpyxl import load_workbook
import sys
path=sys.argv[1];w=load_workbook(path); c=w['生成链接内容'];s=w['竞品分析']
s.delete_cols(next(c.column for c in s[1] if c.value=='场景与评论印证'));s.delete_cols(1)
r=w['评论分析'];r.delete_cols(next(c.column for c in r[1] if c.value=='样本与适用范围'))
del w['关键词提取'];del w['卖点提取'];w['_Workbench']['B1']='comparison-reviews-3'
c.append(['关键词','secador viagem',None,None,'已确认','采用',None,'关键词','k',0])
c.append(['关键词','secador portátil',None,'官网联想','已确认',None,None,'关键词','raw',0])
w.save(path)`,p.file);
  const b=await book.readProject(p.file);
  assert.equal(b.revision,current.revision+1);assert.equal(b.sheets.关键词[0].term,'secador viagem');
  const data=await book.commitProject(p.file,{expectedRevision:b.revision,
    append:{卖点提取:[{id:'s2',point:'未采用',rank:2,active:false,batch:'history'},
      {id:'s1',point:'收纳方便',rank:1,benefit:'方便携带',active:true,status:'待补证据',batch:p.project.batch},
      {id:'hidden-only',active:false,status:'待补证据',batch:'history'}]},
    stages:{keywords:{status:'confirmed'},title:{status:'confirmed'},selling:{status:'confirmed'},points:{status:'confirmed',inputs:['卖点提取:s1']}}});
  assert.deepEqual((await book.readProject(p.file)).sheets.卖点提取,data.sheets.卖点提取);
  restorePublishedLayout(p.file,'copy-optimization-15');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]);s=w['关键词提取'];p=w['卖点提取']
def field(s,label):return next(c.column for c in s[1] if c.value==label)
assert s.cell(3,field(s,'记录类型')).value=='原始联想'
assert s.cell(3,field(s,'确认状态')).value is None
s.cell(2,field(s,'主意图')).value='场景';s.cell(2,field(s,'次要意图')).value='便携'
assert p.cell(2,field(p,'候选卖点')).value=='收纳方便'
assert [c.value for c in p[1]][-6:-3]==['状态','是否采用','批次']
assert p.cell(2,field(p,'批次')).value=='当前批次'
p.cell(2,field(p,'是否采用')).value='不采用'
p.cell(2,field(p,'状态')).value='已补证据'
w.save(sys.argv[1])`,p.file);
  const merged=await book.readProject(p.file);
  assert.ok(merged.revision>data.revision);
  assert.equal(merged.sheets.关键词[0].intent,'场景');
  assert.equal(merged.sheets.关键词[0].intentSecondary,'便携');
  const expected=data.sheets.卖点提取.map(row=>row.id==='s1'?{...row,active:false,status:'已补证据'}:row);
  assert.deepEqual(merged.sheets.卖点提取,expected);
  assert.equal(merged.stages.points.status,'review');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1],read_only=True); s=w['卖点提取']
labels=[c.value for c in s[1]]
assert labels[-1]=='取舍理由'
assert not {'状态','是否采用','批次'}.intersection(labels)
assert w['_Workbench']['B1'].value=='chinese-studio-36'
w.close()`,p.file);
  const bytes=await readFile(p.file);
  const reopened=await book.readProject(p.file);
  assert.equal(reopened.revision,merged.revision);
  assert.deepEqual(reopened.sheets.卖点提取,expected);
  assert.deepEqual(await readFile(p.file),bytes);
});

test('产品信息只列本批补充问题，连续编号，题干和答复按原 ID 回读', async t => {
  const p=await book.createProject(await setup(t));
  const batch=p.project.batch;
  const facts=[
    {id:'retired',batch,field:'旧问题',superseded:true,confirmed:false},
    {id:'q1',batch,field:'配件',supplierQuestion:'随箱配几件？',supplementQuestion:true,confirmed:false},
    {id:'past',batch:'history',field:'上批问题',confirmed:false},
    {id:'q2',batch,field:'可以水洗吗？',confirmed:false}
  ];
  const saved=await book.commitProject(p.file,{expectedRevision:p.revision,append:{本品资料:facts}});
  const reopened=await book.readProject(p.file,{readOnly:true});
  assert.deepEqual(reopened.sheets.本品资料,saved.sheets.本品资料);
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); rows=[r for r in w['产品信息'].iter_rows() if r[2].value=='待确认']
assert [r[0].value for r in rows]==['1. 随箱配几件？','2. 可以水洗吗？']
rows[0][0].value='1. 随箱配几块电池？'; rows[0][1].value='2 块'; rows[0][2].value='已确认'
w.save(sys.argv[1]); w.close()`,p.file);
  const edited=(await book.readProject(p.file)).sheets.本品资料;
  assert.deepEqual(edited,saved.sheets.本品资料.map(row=>row.id==='q1'
    ? {...row,supplierQuestion:'随箱配几块电池？',value:'2 块',confirmed:true} : row));
});

test('待核实关键词排在可用词后，编辑仍对应原记录', async t => {
  const p=await book.createProject(await setup(t));
  const rows=[{id:'pending',term:'360°',fit:'待核实'},{id:'old',term:'modelo',superseded:true},
    {id:'first',term:'verde',active:false,fit:'可采用'},{id:'second',term:'com tripé',fit:'可采用'}];
  await book.commitProject(p.file,{expectedRevision:p.revision,append:{关键词:rows}});
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['关键词提取']
assert [c.value for c in s['A'][1:]] == ['verde','com tripé','360°']
s['B4']='全周投线'; w.save(sys.argv[1]); w.close()`,p.file);
  const edited=await book.readProject(p.file,{readOnly:true});
  assert.deepEqual(edited.sheets.关键词.map(r=>r.id),rows.map(r=>r.id));
  assert.equal(edited.sheets.关键词[0].zh,'全周投线');
});

test('移除关键词适用依据列前先读回旧表编辑，依据保存在底稿', async t => {
  const p=await book.createProject(await setup(t));
  await book.commitProject(p.file,{expectedRevision:p.revision,append:{关键词:[{id:'term',term:'laser',reason:'初始依据'}]}});
  restorePublishedLayout(p.file,'research-columns-25');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['关键词提取']
s['E2']='已核对参数'
w['_Workbench']['B1']='research-columns-25'; w.save(sys.argv[1]); w.close()`,p.file);
  await book.readProject(p.file);
  assert.equal((await book.readProject(p.file,{readOnly:true})).sheets.关键词[0].reason,'已核对参数');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); assert '适用依据' not in [c.value for c in w['关键词提取'][1]]; w.close()`,p.file);
});

test('精简工作表迁移前先读入旧列的手改，底稿可继续回读', async t => {
  const p=await book.createProject({...await setup(t),facts:[{id:'f',field:'尺寸',value:'12 cm',source:'报告'}]});
  const batch=p.project.batch;
  await book.commitProject(p.file,{expectedRevision:p.revision,append:{
    关键词:[{id:'k',batch,term:'suporte',active:true}],
    评论原文:[{id:'r',batch,评论原文:'折后价 95，机身轻',平台:'美客多'},{id:'t',batch,kind:'reviewTheme',theme:'重量',sampleCount:1,sampleTotal:1}]
  }});
  restorePublishedLayout(p.file,'price-label-24');
  python(`from openpyxl import load_workbook
import sys
w=load_workbook(sys.argv[1])
for name,key,label,value in [('产品信息','f','依据或补充说明','新版报告'),('关键词提取','k','是否采用','不采用'),('评论原文','r','来源链接','https://example.org/r'),('评论分析','t','商品','suporte')]:
 s=w[name]; fields={c.value:c.column for c in s[1]}
 row=next(row[0].row for row in s.iter_rows(min_row=2) if row[fields['__定位']-1].value==key)
 s.cell(row,fields[label]).value=value
w.save(sys.argv[1])`,p.file);
  const updated=await book.readProject(p.file);
  assert.equal(updated.sheets.本品资料.find(r=>r.id==='f').evidence,'新版报告');
  assert.equal(updated.sheets.关键词[0].active,false);
  assert.equal(updated.sheets.评论原文[0].链接,'https://example.org/r');
  assert.equal(updated.sheets.评论原文[1].标题,'suporte');
  assert.equal(updated.sheets.评论原文[1].sampleCount,1);
  assert.equal(python("from openpyxl import load_workbook; import sys; print(load_workbook(sys.argv[1])['评论原文']['A2'].value)",p.file),'折后价 95，机身轻');
  assert.deepEqual((await book.readProject(p.file)).sheets,updated.sheets);
});

test('旧价格表头下的手改金额迁入新表，原比较记录编号和币种保留', async t => {
  const project = await book.createProject(await setup(t));
  const old = {id:'old-price',batch:project.project.batch,kind:'comparison',dimension:'折后价',price:90,currency:'BRL'};
  await book.commitProject(project.file,{expectedRevision:project.revision,append:{竞品分析:[old]}});
  restorePublishedLayout(project.file,'scene-decisions-23');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); sheet=w['竞品分析']
sheet.cell(2,next(c.column for c in sheet[1] if c.value=='折后价')).value='89.50 BRL'
w.save(sys.argv[1])`,project.file);
  const migrated=await book.readProject(project.file);
  assert.equal(migrated.sheets.竞品分析[0].id,old.id);
  assert.equal(migrated.sheets.竞品分析[0].price,89.5);
  python(`import sys
from openpyxl import load_workbook
sheet=load_workbook(sys.argv[1])['竞品分析']; cols={c.value:c.column for c in sheet[1]}
assert '折后价' not in cols and '价格' in cols and sheet.max_row==1`,project.file);
  assert.equal((await book.readProject(project.file,{readOnly:true})).externalDirty,false);
});

test('十二版手改先读入，再合并分析价格并保留原始证据和批次', async t => {
  const project = await book.createProject(await setup(t));
  const batch = project.project.batch;
  const saved = await book.commitProject(project.file, {expectedRevision:project.revision, append:{
    官网竞品:[{id:'listing',平台:'美客多',标题:'Produto',详细描述:'Descrição'}],
    竞品分析:[{id:'cmp',batch,kind:'comparison',dimension:'重量',price:120,currency:'BRL'}],
    评论原文:[{id:'review',batch,评论原文:'Leve',证据位置:'Página 1'}],
    关键词:[{id:'kw',batch,term:'suporte'}]
  }});
  restorePublishedLayout(saved.file,'copy-history-12');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['竞品分析']; cols={c.value:c.column for c in s[1]}
assert s.cell(2,cols['类型']).value=='商品快照' and s.cell(3,cols['类型']).value=='参数对照'
s.cell(3,cols['折后价']).value=127.5; s.cell(3,cols['币种']).value='USD'
for name,label,value in [('竞品选取','详细描述','Descrição editada'),('评论原文','判断依据','Página 2'),('关键词提取','关键词','suporte portátil')]:
    sheet=w[name]; sheet.cell(2,next(c.column for c in sheet[1] if c.value==label)).value=value
w.save(sys.argv[1])`,saved.file);
  const original = await readFile(saved.file);
  const preview = await book.readProject(saved.file,{readOnly:true});
  assert.equal(preview.sheets.评论原文[0].证据位置,'Página 2');
  assert.deepEqual(await readFile(saved.file),original);
  const migrated = await book.readProject(saved.file);
  assert.deepEqual(migrated.sheets.竞品分析,[{...saved.sheets.竞品分析[0],price:127.5,currency:'USD'}]);
  assert.deepEqual(migrated.sheets.评论原文,[{...saved.sheets.评论原文[0],证据位置:'Página 2'}]);
  assert.deepEqual(migrated.sheets.关键词,[{...saved.sheets.关键词[0],term:'suporte portátil'}]);
  assert.equal(migrated.sheets.官网竞品[0].详细描述,'Descrição editada');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['竞品分析']; cols={c.value:c.column for c in s[1]}
assert s.max_row==2 and s.cell(2,cols['价格']).value=='127.5 USD'
assert '判断依据' not in [c.value for c in w['评论原文'][1]]
s.cell(2,cols['价格']).value='139.25 BRL'; w.save(sys.argv[1])`,saved.file);
  const edited = await book.readProject(saved.file);
  assert.deepEqual(edited.sheets.竞品分析,[{...migrated.sheets.竞品分析[0],price:139.25,currency:'BRL'}]);
  assert.equal((await book.readProject(saved.file)).revision,edited.revision);
});

test('十九版同款库快照与官网页并存时保留旧行手改，迁移后展示独立采集页',async t=>{
  const project = await book.createProject(await setup(t));
  const reused = {id:'from-case',batch:project.project.batch,collector:'library',平台:'美客多',商品ID:'MLB123',
    标题:'历史标题',链接:'https://produto.mercadolivre.com.br/MLB-123'};
  const fresh = {...reused,id:'from-site',collector:'mercado',标题:'官网新标题'};
  await book.commitProject(project.file,{expectedRevision:project.revision,append:{官网竞品:[reused,fresh]}});
  restorePublishedLayout(project.file,'current-copy-status-19');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['竞品选取']; title=next(c.column for c in s[1] if c.value=='标题')
assert s.cell(2,title).value=='历史标题'
s.cell(2,title).value='历史手改'; w.save(sys.argv[1]); w.close()`,project.file);
  const merged = await book.readProject(project.file);
  assert.deepEqual(merged.sheets.官网竞品.map(row=>row.标题),['历史手改','官网新标题']);
  const values = python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['竞品选取']; cols={c.value:c.column for c in s[1]}
print(s.cell(2,cols['标题']).value,s.cell(2,cols['入库状态']).value); w.close()`,project.file);
  assert.equal(values,'官网新标题 已入库');
});

test('十三版手改迁移后保留同款双语快照，精简比较表，选取表末列显示各款实际入库状态',async t=>{
  const project=await book.createProject(await setup(t));
  const batch=project.project.batch;
  const sameTitle='Travel Pro';
  const mercado={id:'market',batch,平台:'美客多',商品ID:'MLB12345',标题:sameTitle,
    页面要点:['Com alça','Cabo longo'],详细描述:'Cabo de 2 metros.',
    中文译文:{标题:{source:sameTitle,text:'旅行便携款'},页面要点:{source:['Com alça','Cabo longo'],text:['带挂环','长电线']},
      详细描述:{source:'Cabo de 2 metros.',text:'电线长两米。'}}};
  const amazon={id:'us',batch,平台:'Amazon',ASIN:'B000000002',标题:sameTitle,页面要点:['Folding handle'],
    详细描述:'Legacy full description',中文译文:{标题:{source:sameTitle,text:'旅行折叠款'},
      页面要点:{source:['Folding handle'],text:['手柄可折叠']},详细描述:{source:'Legacy full description',text:'旧版完整详情'}}};
  const comparison=(id,dimension,identity,productId,platform)=>({id,batch,kind:'comparison',dimension,competitor:sameTitle,
    productIdentity:identity,productId,platform,price:80,currency:platform==='Amazon'?'USD':'BRL'});
  const archived={kind:'competitor',caseId:'own:'+'e'.repeat(32),platform:'mercadolibre',productId:'MLB12345',
    status:'已入库',time:'2026-12-01T10:00:00Z'};
  const removed={...archived,caseId:'mercadolibre:MLB67890',productId:'MLB67890'};
  const saved=await book.commitProject(project.file,{expectedRevision:project.revision,append:{
    官网竞品:[mercado,amazon,{id:'removed',batch,平台:'美客多',商品ID:'MLB67890',标题:'Modelo retirado'}],
    竞品分析:[comparison('ml-cable','电线','mercado:offer:mlb12345','MLB12345','美客多'),
      comparison('amazon-fold','手柄','amazon:asin:b000000002','B000000002','Amazon'),
      comparison('ml-loop','挂环','mercado:offer:mlb12345','MLB12345','美客多')],
    案例引用:[{...archived,id:'accepted'},{...removed,id:'former'},
      {...removed,id:'removed-ref',status:'已从品类库移除',time:'2026-12-02T11:00:00Z'}]
  }});
  restorePublishedLayout(saved.file,'research-dimensions-13');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['竞品分析']; cols={c.value:c.column for c in s[1]}
assert '入库状态' in cols and '入库状态' not in [c.value for c in w['竞品选取'][1]]
s.cell(2,cols['折后价']).value='91.25 BRL'
s.cell(2,cols['竞品规格或表现']).value='手动核对长电线'
w.save(sys.argv[1])`,saved.file);
  const before=await readFile(saved.file);
  assert.equal((await book.readProject(saved.file,{readOnly:true})).sheets.竞品分析[0].price,91.25);
  assert.deepEqual(await readFile(saved.file),before);
  const migrated=await book.readProject(saved.file);
  assert.deepEqual(migrated.sheets.竞品分析[0],{...saved.sheets.竞品分析[0],price:91.25,competitorValue:'手动核对长电线'});
  const view=JSON.parse(python(`import sys,json
from openpyxl import load_workbook
w=load_workbook(sys.argv[1])
def table(name):
    s=w[name]; shown=s[1]
    return [[c.value for c in shown],*[dict((c.value,s.cell(i,c.column).value) for c in shown) for i in range(2,s.max_row+1)]]
print(json.dumps([table('竞品选取'),table('竞品分析')],ensure_ascii=False))`,saved.file));
  const [[selectionHeaders,...selected],[analysisHeaders,...matrix]]=view;
  assert.equal(selectionHeaders.at(-1),'入库状态');
  assert.ok(!analysisHeaders.includes('入库状态'));
  assert.deepEqual(selected.map(row=>[row.标题,row.入库状态]),[[sameTitle,'已入库'],['Modelo retirado','待入库'],[sameTitle,'待入库']]);
  const notApplicable='不适用（Amazon 不采集详细描述）';
  const local=['旅行便携款','Com alça\nCabo longo','带挂环\n长电线','Cabo de 2 metros.','电线长两米。'];
  const us=['旅行折叠款','Folding handle','手柄可折叠',notApplicable,notApplicable];
  const details=['详细描述','详细描述（中文）'];
  const readColumns=(row,fields)=>fields.map(key=>row[key]);
  const analysisFields=['原标题（中文）','页面要点','页面要点（中文）',...details];
  const selectionFields=['标题（中文）','五点描述','五点描述（中文）',...details];
  assert.deepEqual(selected.filter(row=>row.标题===sameTitle).map(row=>readColumns(row,selectionFields)),[local,us]);
  assert.deepEqual(matrix.map(row=>row.对比维度),['电线','手柄','挂环']);
  assert.ok(analysisFields.every(field=>!analysisHeaders.includes(field)));
  assert.ok(['使用场景','具体需求','本品','竞品规格或表现'].every(field=>analysisHeaders.includes(field)));
  const reopened=await book.readProject(saved.file);
  assert.deepEqual(reopened.sheets.官网竞品,saved.sheets.官网竞品);
  assert.equal(reopened.revision,migrated.revision);
});

test('旧十版生成链接内容含七列时，先合并手改再迁移为版本视图', async t => {
  const p = await book.createProject(await setup(t));
  const saved = await book.commitProject(p.file, {
    expectedRevision: p.revision,
    append: { 标题: [{ id: 'current', text: 'Antes', zh: '原中文', version: 'v1' }] },
    stages: { keywords: { status: 'confirmed' }, title: { status: 'confirmed' } }
  });
  restorePublishedLayout(p.file,'competitor-snapshots-10');
  python(`import sys
from openpyxl import load_workbook
w = load_workbook(sys.argv[1])
w['生成链接内容'].cell(2, 2).value = 'Depois'
w.save(sys.argv[1])`, p.file);
  const migrated = await book.readProject(p.file);
  assert.equal(migrated.sheets.标题[0].text, 'Depois');
  assert.ok(migrated.revision > saved.revision);
  const headers = JSON.parse(python(`import sys, json
from openpyxl import load_workbook
s = load_workbook(sys.argv[1])['生成链接内容']
print(json.dumps([c.value for c in s[1]], ensure_ascii=False))`, p.file));
  assert.deepEqual(headers, ['位置', '版本', '当地语言内容', '中文对照', '确认状态', '用户优化提示词']);
});

test('按位置保留每次优化，确认、重试、迁移和手改各保留正确的版本', async t => {
  const p = await book.createProject(await setup(t));
  let b = await book.commitProject(p.file, {expectedRevision:p.revision,
    append:{标题:[{id:'current',text:'Primeiro',zh:'初稿',version:'a'}],
            五点:[{id:'current',text:'Um\nDois',zh:'一\n二',version:'p'}],
            详细描述:[{id:'current',text:'Detalhes',zh:'详情',version:'d'}]},
    stages:{keywords:{status:'confirmed'},title:{status:'confirmed'}}});
  const feedback = '  保留用途与额定功率。\n\n把收纳场景移至末尾。  ';
  const change = {expectedRevision:b.revision,batchId:'revision-b',source:'Codex CLI · 文案优化',feedback,
    append:{标题:[{id:'current',text:'Segundo',zh:'二稿',version:'b'}]},stages:{title:{status:'draft'}}};
  b = await book.commitProject(p.file,change);
  await book.commitProject(p.file,change);
  const titleStatuses = () => JSON.parse(python(`import json,sys
from openpyxl import load_workbook
s=load_workbook(sys.argv[1],read_only=True)['生成链接内容']
print(json.dumps([r[4] for r in s.values if r[0]=='商品标题区']))`,p.file));
  assert.deepEqual(titleStatuses(),['待确认',null]);
  b = await book.commitProject(p.file,{expectedRevision:b.revision,stages:{title:{status:'confirmed'}}});
  assert.deepEqual(titleStatuses(),['已确认',null]);
  // Optimization can independently produce identical text. Its own version remains visible.
  b = await book.commitProject(p.file,{expectedRevision:b.revision,
    source:'Codex CLI · 文案优化',feedback:'\n保持原文  ',
    append:{标题:[{id:'current',text:'Segundo',zh:'二稿',version:'c'}]},stages:{title:{status:'draft'}}});
  restorePublishedLayout(p.file,'copy-columns-11');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]);w['生成链接内容']['B2']='Terceiro';w.save(sys.argv[1])`,p.file);
  const before = await readFile(p.file);
  assert.equal((await book.readProject(p.file,{readOnly:true})).sheets.标题[0].text,'Terceiro');
  assert.deepEqual(await readFile(p.file),before);
  const migrated = await book.readProject(p.file);
  assert.equal(migrated.sheets.标题.length,1);
  assert.equal(migrated.sheets.标题[0].text,'Terceiro');
  for (const layout of ['listing-content-14','selling-columns-16','copy-feedback-source-18','keyword-columns-26']) {
    restorePublishedLayout(p.file,layout);
    assert.equal((await book.readProject(p.file)).revision,migrated.revision);
  }
  const table = () => JSON.parse(python(`import json,sys
from openpyxl import load_workbook
s=load_workbook(sys.argv[1])['生成链接内容']
for row in list(s.rows)[1:]:
 if row[1].value: assert all(c.fill.fgColor.rgb[-6:] == ('C0E6F5' if '最新版' in row[1].value else 'FFFFFF') for c in row[:6])
print(json.dumps([list(r[:6]) for r in s.values],ensure_ascii=False))`,p.file)).slice(1);
  assert.deepEqual(table().map(row=>row[0]),['商品标题区','商品标题区','商品标题区','商品标题区',null,'五点描述区',null,'商品详情区']);
  const titles = table().filter(row=>row[0]==='商品标题区');
  assert.deepEqual(titles.map(row=>row.slice(1,5)),[
    ['V4（最新版）','Terceiro','二稿','待复核'],['V3','Segundo','二稿',null],
    ['V2','Segundo','二稿',null],['V1','Primeiro','初稿',null]]);
  assert.deepEqual(titles.map(row=>row[5]),[null,'\n保持原文  ',feedback,null]);
  const bullet = table().find(row=>row[0]==='五点描述区');
  assert.equal(bullet[5],null);
  assert.deepEqual(bullet.slice(0,4),['五点描述区','V1（最新版）','Um\nDois','一\n二']);
  assert.equal((await book.readProject(p.file)).revision,migrated.revision);
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]);s=w['生成链接内容'];s.cell(2,4,'用户改稿');w.save(sys.argv[1])`,p.file);
  const edited = await book.readProject(p.file);
  assert.equal(edited.sheets.标题[0].zh,'用户改稿');
  assert.equal(table()[0][1],'V5（最新版）');
  assert.equal(table()[0][5],null);
  assert.equal(table()[1][3],'二稿');
  python(`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]);s=w['生成链接内容'];s.cell(3,3,'改历史');w.save(sys.argv[1])`,p.file);
  await assert.rejects(book.readProject(p.file),{code:'INVALID_WORKBOOK'});
});

test('保留既有工作簿已显示的提示词，新增普通事务仅记录文案变化', async t => {
  const project = await book.createProject(await setup(t));
  const draft = (version,text) => ({标题:[{id:'current',version,text,zh:text}]});
  let state = await book.commitProject(project.file,{expectedRevision:project.revision,append:draft('a','第一稿')});
  state = await book.commitProject(project.file,{expectedRevision:state.revision,source:'Codex CLI',
    feedback:'已保存原话',append:draft('b','第二稿')});
  restorePublishedLayout(project.file,'copy-section-spacing-17');
  const prompts = () => JSON.parse(python(`import json,sys
from openpyxl import load_workbook
rows=list(load_workbook(sys.argv[1],read_only=True)['生成链接内容'].values)
columns={v:i for i,v in enumerate(rows[0])}
print(json.dumps([row[columns['用户优化提示词']] for row in rows[1:] if row[columns['位置']]=='商品标题区']))`,project.file));
  assert.deepEqual(prompts(),['已保存原话',null]);
  const previous = await book.readProject(project.file);
  assert.equal(previous.revision,state.revision);
  assert.deepEqual(prompts(),['已保存原话',null]);
  await book.commitProject(project.file,{expectedRevision:previous.revision,source:'Codex CLI',
    feedback:'普通事务备注',append:draft('c','第三稿')});
  assert.deepEqual(prompts(),[null,'已保存原话',null]);
  await book.readProject(project.file);
});
