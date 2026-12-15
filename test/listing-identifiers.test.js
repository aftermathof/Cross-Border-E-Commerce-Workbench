import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {identifierTerms,keywordHasIdentifier,assertNoListingIdentifiers} from '../public/js/listing-identifiers.js';
import {discoverTitleIdentifiers} from '../skills/keyword-research/scripts/identifiers.js';
import {keywordExtractionChanges} from '../skills/keyword-research/scripts/terms.js';
import {evaluate as evaluatePoints} from '../skills/five-point-writing/scripts/validate.js';
import {createProject,commitProject,readProject} from '../lib/project-workbook.js';
import {execute} from '../skills/wo-mercado-workbench/scripts/run.js';
import {createWorkbenchApp} from '../lib/workbench-app.js';
import {launchEgoTestBrowser} from './fixtures/ego-browser.js';

const facts=[{field:'本品资料',value:'Marca: Tiangong\nModelo: Nivel Laser-Azul',confirmed:true}];
const candidates=[
  {标题:'Alloyman Laser Level',搜索词:'laser level'},
  {标题:'WEIDDW Laser Level',搜索词:'laser level'},
  {标题:'Self Leveling Laser Level',搜索词:'laser level'},
  {标题:'Compact Laser Level',搜索词:'laser level'},
  {商品参数:['Marca\nWar Shark','Modelo\n16 Linhas','Modelo alfanumérico\nRL01','Modelo\nNível a laser','Modelo\nBluetooth','Modelo\nUSB-C','Modelo\nCompact']}
];
const book={project:{localName:'Níveis Laser'},sheets:{本品资料:facts,官网竞品:candidates}};
const terms=identifierTerms(book);

test('双语候选和发布文案识别本品及竞品标识，保留通用名称和技术规格',()=>{
  for (const term of ['nível Tiangong','Nível laser azul','War-Shark','rl01','Alloyman','weiddw','XR-501A'])
    assert.equal(keywordHasIdentifier({term},terms),true,term);
  assert.equal(keywordHasIdentifier({term:'campo',zh:'支持 Tiangong 系列'},terms),true);
  for (const term of ['Nível a Laser','16 Linhas','Compact','Self Leveling','Bluetooth 5.3','USB-C','IP54','3x360°',
    '4D','2 mm','20 V','2.000 mAh','A4','E27','M8','CR2032','H13','CO2','ISO 9001'])
    assert.equal(keywordHasIdentifier({term},terms),false,term);
  const prior=[{id:'old',term:'TIANGONG',active:true},{id:'generic',term:'IP54'}];
  assert.deepEqual(keywordExtractionChanges(prior,[],{identifiers:terms,market:'BR'},'b',true),
    [{id:'old',superseded:true,active:false,userSelected:false}]);
});

test('模型标注的未知品牌需回指未更改标题原文，不把所有首词视作品牌',async()=>{
  const rows=[{标题:'Nuvemax Hair Dryer'},{标题:'Compact Hair Dryer'}];
  const discovery=await discoverTitleIdentifiers({},rows,async()=>({identified:[
    {index:0,terms:['Nuvemax','其他品牌']},{index:1,terms:[]}
  ]}));
  assert.deepEqual(discovery.sources[0],{title:rows[0].标题,terms:['Nuvemax']});
  const ids=identifierTerms({project:{listingIdentifiers:discovery},sheets:{官网竞品:rows}});
  assert.equal(keywordHasIdentifier({term:'Nuvemax'},ids),true);
  assert.equal(keywordHasIdentifier({term:'Compact'},ids),false);
  const changed=identifierTerms({project:{listingIdentifiers:discovery},sheets:{官网竞品:[{标题:'Outro secador'}]}});
  assert.equal(keywordHasIdentifier({term:'Nuvemax'},changed),false);
  assert.deepEqual(await discoverTitleIdentifiers({listingIdentifiers:discovery},rows,()=>assert.fail()),discovery);
});

const points=Array.from({length:5},(_,i)=>({text:'Aplicação '+(i+1)+' durante o uso diário para obter o resultado desejado de acordo com a tarefa escolhida.',zh:'使用方法'+(i+1),type:'卖点'}));
test('五点写作校验拒绝品牌只出现在译文中，同一条的规格可保留',()=>{
  assert.throws(()=>evaluatePoints({points:points.map((p,i)=>i===2?{...p,zh:'适用于 Tiangong'}:p)},
    {identifiers:terms}),/五点描述不得使用品牌或型号/);
  assert.doesNotThrow(()=>assertNoListingIdentifiers(['16 Linhas IP54','16 线，IP54 防护'],terms));
});

test('手填关键词仍拒绝品牌，确认与沿用已保存的双语文案只更新状态',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workbench-id-check-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let b=await createProject({market:'br',category:'MLB5412',name:'样品',price:99,projectsDir:root,facts});
  const title={id:'current',version:'edited-title',text:'Nível de precisão '.padEnd(196,'a'),zh:'激光水平仪 Tiangong'};
  const copy={id:'current',version:'edited-points',text:points.map(p=>p.text).join('\n'),zh:points.map(p=>p.zh+' Tiangong').join('\n')};
  b=await commitProject(b.file,{expectedRevision:b.revision,project:{flow:'points'},
    stages:{keywords:{status:'confirmed'},title:{status:'confirmed',titleOnlyRevision:true},selling:{status:'confirmed'},points:{status:'draft'}},
    append:{关键词:[{id:'k',term:'niveis',zh:'水平仪',layer:'核心',searchIntent:'找水平仪',active:true,batch:b.project.batch}],
      标题:[title],五点:[copy]}});
  const confirm=data=>execute({action:'confirm',root,file:b.file,data},null,{ask:()=>assert.fail('确认旧稿无需模型')});
  await assert.rejects(confirm({stage:'keywords',terms:['TIANGONG']}),/品牌或型号/);
  await confirm({stage:'keywords',terms:['niveis']});
  await confirm({stage:'title'});
  await confirm({stage:'points'});
  const saved=await readProject(b.file,{readOnly:true});
  for (const [stage,sheet,original] of [['title','标题',title],['points','五点',copy]]) {
    assert.equal(saved.stages[stage].status,'confirmed');
    const row = saved.sheets[sheet].find(r=>r.id==='current');
    for (const key of ['text','zh','version']) assert.equal(row[key],original[key]);
  }
});

test('Ego Lite 历史项目关键词面板隐藏品牌词，拒绝手填型号并保留规格', {skip:process.env.WORKBENCH_EGO_TEST!=='1'},async t=>{
  const server=createWorkbenchApp().listen(0,'127.0.0.1');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await new Promise(resolve=>server.once('listening',resolve));
  const browser=await launchEgoTestBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const id='id-check';
  const snapshot={id,revision:1,project:{...book.project,market:'BR',batch:1,supplementConfirmedBatch:1,flow:'keywords'},stages:{keywords:{status:'draft'}},
    sheets:{...book.sheets,关键词:['16 Linhas','Tiangong','Nivel Laser-Azul'].map(term=>({term,batch:1,active:true}))}};
  await page.route('**/api/v2/projects',route=>route.fulfill({json:[{id}]}));
  await page.route('**/api/v2/projects/'+id,route=>route.fulfill({json:snapshot}));
  await page.route('**/api/v2/projects/'+id+'/competitors',route=>route.fulfill({json:{entries:[]}}));
  await page.goto('http://127.0.0.1:'+server.address().port+'/#project/'+id);
  await page.getByRole('button',{name:'16 Linhas',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:/Tiangong|Nivel Laser-Azul/}).count(),0);
  const input=page.getByLabel('另外添加关键词');
  await input.fill('RL01');
  await input.press('Enter');
  assert.equal(await input.evaluate(node=>node.validity.valid),false);
  await input.fill('USB-C');
  await input.press('Enter');
  assert.equal(await page.getByRole('button',{name:'USB-C',exact:true}).getAttribute('aria-pressed'),'true');
});
