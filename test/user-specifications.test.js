import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifySpecifications, verifyStoredSpecifications } from '../lib/listing-specifications.js';
import { evaluate as bullets } from '../skills/five-point-writing/scripts/validate.js';
import { confirmExternal, commitProject, lookupCategory, readProject } from '../lib/project-workbook.js';
import { execute } from '../skills/wo-mercado-workbench/scripts/run.js';
import { runCaseAction } from '../lib/case-library.js';
import { exampleTitle, examplePoints, exampleDescription } from './fixtures/listing-material.js';

const manual = {id:'typed',field:'本品资料',source:'用户输入',confirmed:true,value:'两档风速，额定功率 1200 W'};
const report = {id:'file',field:'上传报告',source:'report.txt',confirmed:true,value:'风速九档，三档温度，功率 1800 W'};
const facts = [manual, report];

test('手填参数逐项优先，风速和温档分开，葡西中数量均核对', () => {
  for (const [market,good,bad] of [
    ['br','Duas velocidades e três temperaturas','Nove velocidades'],
    ['mx','Dos niveles de velocidad y tres ajustes de temperatura','9 velocidades']
  ]) {
    const check = (text,zh='') => verifySpecifications({text,zh},{facts,market,checkTranslation:true});
    assert.doesNotThrow(()=>check(good,'二档风速，三档温度'));
    for (const [text,zh] of [[bad,''],[good,'九档风速'],['2 temperaturas',''],['1800 W','']])
      assert.throws(()=>check(text,zh),/复核规格/);
    assert.doesNotThrow(()=>check('1200 W','1200 瓦'));
    assert.doesNotThrow(()=>verifySpecifications({text:bad},{facts:[{...manual,value:'风速待测'},report],market}));
    assert.throws(()=>verifySpecifications({text:'4 velocidades'},{facts:[{field:'风速档数',value:'2'}],market}),/复核规格/);
    for (const value of ['风速档数：2','2种风速','风速不是九档，而是两档'])
      assert.throws(()=>verifySpecifications({text:bad},{facts:[{...manual,value},report],market}),/复核规格/);
  }
});

test('包装中每项配件分别核对，用户更正优先，双语须包含相同的随附数量', () => {
  const material = [
    {id:'user',source:'用户输入',field:'本品资料',value:'随附 1 个集风嘴'},
    {id:'report',source:'说明.txt',field:'上传报告',value:'随附 3 个集风嘴，2 个风罩'}
  ];
  for (const [market,good,bad] of [
    ['br','Inclui um bico concentrador e dois difusores','Inclui três bicos concentradores'],
    ['mx','Incluye una boquilla concentradora y dos difusores','Incluye tres boquillas concentradoras']
  ]) {
    const check = (text,zh) => verifySpecifications({text,zh},{market,facts:material,checkTranslation:true});
    check(good,'随附一个集风嘴与两个风罩');
    assert.throws(()=>check(bad,'随附三个集风嘴'),/复核规格/);
    assert.throws(()=>check(good,'随附一个集风嘴'),/当地语言与中文/);
    assert.throws(()=>check(good,'随附三个集风嘴与两个风罩'),/复核规格/);
  }
});

test('五点只引用上传报告也不能越过用户参数', () => {
  const points = ['Nove velocidades','Ajuste','Use','Limpe','Guarde'].map(text=>({
    text:text+' durante o uso diário para obter o resultado desejado de acordo com a tarefa escolhida.',zh:'使用说明',type:'使用方式',factIds:['file']
  }));
  assert.throws(()=>bullets({points},{facts,market:'br'}),/复核规格/);
});

test('更正中的否定值和买家提问不作本品证据，不确定值要求复核', () => {
  for (const value of ['不是9档风速，是2档风速','9档风速改为2档风速',
    '用户问题：能否调到9档风速？\n本品两档风速','本品两档风速，竞品九档风速']) {
    const check = text=>verifySpecifications({text},{facts:[{...manual,value},report],market:'br'});
    assert.doesNotThrow(()=>check('2 velocidades'));
    assert.throws(()=>check('9 velocidades'),/复核规格/);
  }
  const uncertain=text=>verifySpecifications({text},{facts:[{...manual,value:'2档风速或9档风速'},report]});
  assert.throws(()=>uncertain('9 velocidades'),/复核规格/);
  assert.throws(()=>uncertain('2 velocidades'),/复核规格/);
  const conditions=[{field:'低档工作噪声',value:'35 dB',source:'用户输入'},
    {field:'高档工作噪声',value:'70 dB',source:'报告'}];
  assert.doesNotThrow(()=>verifySpecifications({zh:'高档工作噪声70分贝'},{facts:conditions}));
  assert.throws(()=>verifySpecifications({zh:'低档工作噪声70分贝'},{facts:conditions}),/复核规格/);
});

test('Excel 更正用于新稿校验，已由用户确认的规格可以入库', async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-user-spec-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let book = await execute({action:'create',root,data:{market:'br',category:'MLB5412',name:'样品',price:99,
    facts:manual.value,upload:{name:'report.txt',bytes:Buffer.from(report.value).toString('base64')}}},null,{
    cases:async()=>({cases:[]}),ask:async()=>({query:'secador',englishQuery:'hair dryer'}),
    collect:async()=>({error:'离线样本',rows:{}})
  });
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['产品信息']
c=next(c for row in s for c in row if c.value==sys.argv[2])
c.value=c.value.replace('风速九档','风速四档');w.save(sys.argv[1])`,book.file,report.value]);
  book = await readProject(book.file);
  assert.doesNotThrow(()=>verifyStoredSpecifications(book,{text:'4 velocidades, 3 temperaturas e 1.200 W',zh:'四档风速，三档温度，1200 瓦'}));
  assert.throws(()=>verifyStoredSpecifications(book,{text:'2 velocidades'}),/复核规格/);
  assert.throws(()=>verifyStoredSpecifications(book,{text:'1.800 W'}),/复核规格/);
  book=await commitProject(book.file,{expectedRevision:book.revision,project:{flow:'missing'},append:{本品资料:[
    {id:'answer',field:'温档',confirmed:false},{id:'pending',field:'包装材质',confirmed:false}
  ]}});
  const typed=book.sheets.本品资料.find(row=>row.source==='用户输入');
  book=await execute({action:'supply',root,file:book.file,data:{answers:{answer:'五档'},
    factCorrections:{[typed.id]:'六档风速，额定功率 1200 W'}}},null);
  assert.doesNotThrow(()=>verifyStoredSpecifications(book,{text:'6 velocidades, 5 temperaturas e 1.200 W',zh:'六档风速，五档温度，1200 瓦'}));
  assert.throws(()=>verifyStoredSpecifications(book,{text:'4 velocidades'}),/复核规格/);
  const draft = count=>({id:'current',text:count+' velocidades. '+exampleDescription.text,zh:count+' 档风速。'+exampleDescription.zh});
  book = await commitProject(book.file,{expectedRevision:book.revision,project:{flow:'description'},
    append:{标题:[{id:'current',text:exampleTitle.text.replace('220 V para','para poder'),zh:exampleTitle.zh.replace('220 V ','')}],五点:[{id:'current',...examplePoints}],
      详细描述:[draft(9)]},
    stages:Object.fromEntries(['keywords','title','selling','points','description'].map(s=>[s,{status:s==='description'?'draft':'confirmed'}]))});
  const run = (action,data,ask=async()=>draft(9))=>execute({action,file:book.file,root,data},null,{ask,
    cases:async(action)=>{assert.equal(action,'select');return {cases:[]};}});
  await assert.rejects(run('write',{stage:'description'}),/详细描述暂未生成/);
  book=await run('confirm',{stage:'description'});
  assert.equal(book.stages.description.status,'confirmed');
  const cases=(action,payload)=>runCaseAction(action,payload,{casesDir:join(root,'cases')});
  await execute({action:'caseArchiveOwn',file:book.file,root,data:{stage:'description',confirmed:true,expectedRevision:book.revision}},
    null,{cases,ask:async()=>({})});
  const inventory=await cases('list',{market:'br',categoryId:book.project.categoryId});
  assert.equal(inventory.cases[0].description,draft(9).text);
  const saved=await run('write',{stage:'description'},async()=>draft(6));
  assert.equal(saved.sheets.详细描述.find(r=>r.id==='current').text,draft(6).text);

  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',`import sys
from openpyxl import load_workbook
w=load_workbook(sys.argv[1]); s=w['产品信息']
for label,value in [('市场','MX'),('类目路径',sys.argv[2])]:
 next(row for row in s if row[0].value==label)[1].value=value
w.save(sys.argv[1])`,book.file,(await lookupCategory('MX','MLM4597')).localPath]);
  const pending=await readProject(book.file);
  const fork=await confirmExternal(book.file,{expectedRevision:pending.revision,accept:true});
  assert.doesNotThrow(()=>verifyStoredSpecifications(fork,{text:'6 velocidades y cinco temperaturas',zh:'六档风速，五档温度'}));
  assert.throws(()=>verifyStoredSpecifications(fork,{text:'4 velocidades'}),/复核规格/);
  assert.throws(()=>verifyStoredSpecifications(fork,{text:'2 velocidades'}),/复核规格/);
});
