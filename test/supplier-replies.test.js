import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, commitProject, readProject } from '../lib/project-workbook.js';
import { execute } from '../skills/wo-mercado-workbench/scripts/run.js';
import { numberedSupplierQuestions, pendingSupplierReplies, supplierQuestionText, supplierReplies } from '../public/js/supplement-questions.js';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { importSupplierReplies } from '../skills/input-document/scripts/supplier-replies.js';

test('历史问题沿用原来的缺项和草稿，按实际需要询问数值、配件、材料、操作与测试条件',async()=>{
  for (const [field,question] of [
    ['本品电压','额定电压是多少伏（V）？'],['本品电池数量','电池有多少？'],
    ['本品外壳材质','外壳用的是什么材料？'],['本品模式切换方式','模式切换时要怎么操作？'],
    ['本品是否随箱附支架','是否随箱附支架？']
  ]) assert.equal(supplierQuestionText({field,supplierQuestion:'请问这个型号的'+field+'具体是什么？'}),question);
  const question='30 m 是机身到墙面的距离，还是工作区直径？';
  const field='本品 30 m 工作条件';
  const row={id:'q1',field,confirmed:false,evidence:'Peer model · 本品标称 30 m。这个值是机身到墙面的距离，还是工作区直径？用于判断是否需要接收器。'};
  const old={file:'旧回复.txt',base:'',question:'请问这个型号的'+field+'具体是什么？',value:'机身到墙面的距离'};
  const book={project:{batch:'B'},sheets:{本品资料:[row],采集进度:[{kind:'supplierReplies',batch:'B',drafts:{q1:old}}]}};
  assert.equal(supplierQuestionText(row),question);
  assert.equal(pendingSupplierReplies(book).q1,old);
  const document='机身到墙面的距离';
  const result=await importSupplierReplies(book,{name:'更新.txt',bytes:Buffer.from(document).toString('base64')},async prompt=>{
    const packet=JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1));
    assert.deepEqual(packet.questions,[{number:1,field,question}]);
    return {matches:[{number:1,quote:document,answer:document}]};
  });
  assert.equal(result.drafts.q1.question,question);
  assert.deepEqual(result.drafts.q1.value,old.value);
});

test('供应商乱序回复逐题匹配，留空无原文与冲突项，确认前后都保存在临时项目', async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-supplier-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let book = await createProject({projectsDir:root,market:'br',category:'MLB5412',price:99,name:'样品'});
  book = await commitProject(book.file,{expectedRevision:book.revision,project:{flow:'title'},append:{
    本品资料:['电压','插头','重量','材质'].map((field,i)=>({id:'q'+(i+1),field,confirmed:false,batch:book.project.batch}))
  }});
  const text = '插头：两脚\n机身材质：塑料或铝合金\n电压：220 V';
  const upload = {name:'答复.txt',bytes:Buffer.from(text).toString('base64')};
  const ask = async prompt=>{
    const data = JSON.parse(prompt.split('\n').find(line=>line.startsWith('{"product"')));
    assert.equal(data.document,text);
    assert.equal(data.questions[0].number,1);
    return {matches:[
      {number:2,quote:'插头：两脚',answer:'两脚'},{number:1,quote:'电压：220 V',answer:'220 V'},
      {number:3,quote:'重量：500 g',answer:'500 g'},{number:3,quote:'电压：220 V',answer:'500 g'},
      {number:4,quote:'机身材质：塑料或铝合金',answer:'塑料'},{number:4,quote:'机身材质：塑料或铝合金',answer:'铝合金'}
    ]};
  };
  const run = (action,data)=>execute({action,root,file:book.file,data:{expectedRevision:book.revision,...data}},null,{ask});
  book = await run('importSupplierReplies',{upload});
  assert.equal(supplierReplies(book).matched,2);
  book = await readProject(book.file);
  assert.equal(pendingSupplierReplies(book).q1.value,'220 V');
  assert.ok(book.sheets.本品资料.every(row=>row.confirmed===false));
  book = await run('discardSupplierReply',{questionId:'q2'});
  assert.deepEqual(Object.keys(pendingSupplierReplies(book)),['q1']);
  book = await run('supply',{});
  book = await readProject(book.file);
  assert.deepEqual(pendingSupplierReplies(book),{});
  const answered = book.sheets.本品资料.filter(row=>row.confirmed);
  assert.equal(answered.length,1);
  assert.equal(answered[0].value,'220 V');
  assert.deepEqual(answered[0].supplierSource,{file:'答复.txt',quote:'电压：220 V',value:'220 V'});
});

test('长文件和长行分批，跨块带上型号、表头和题号，尾部答复可用，矛盾答复留空',async ()=>{
  const project = {batch:'sample',name:'吹风机'};
  const rows = Array.from({length:42},(_,i)=>({id:'q'+(i+1),field:'参数'+(i+1),confirmed:false,
    supplierQuestion:'请提供参数'+(i+1)+'的数值？'}));
  const drafts = {q1:{file:'旧.txt',base:'',question:rows[0].supplierQuestion,quote:'220 V',value:'220 V'}};
  const book = {project,sheets:{本品资料:[...rows,{id:'original',field:'本品资料',value:'本次出货型号：M50；另有其他型号：M30',confirmed:true}],
    采集进度:[{kind:'supplierReplies',batch:project.batch,drafts}]}};
  const document = '[规格]\n参数\t回答\n本次出货型号：M50\n1. 请提供参数1的数值？\n额定电压：220 V\n'+
    '中间行的附注'.repeat(7800)+'\n额定电压：110 V\n净重：450 g';
  let calls = 0;
  const result = await importSupplierReplies(book,{name:'长回复.txt',bytes:Buffer.from(document).toString('base64')},async prompt=>{
    calls++;
    const packet = JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1));
    const matches = [];
    assert.deepEqual(packet.models,['本次出货型号：M50','另有其他型号：M30']);
    assert.ok(packet.questions.length<=35);
    assert.ok(packet.document.length<=12360);
    for (const [number,quote,value] of [[1,'额定电压：220 V','220 V'],[1,'额定电压：110 V','110 V'],[42,'净重：450 g','450 g']]) {
      if (!packet.questions.some(q=>q.number===number) || !packet.document.includes(quote)) continue;
      if (number===42) assert.deepEqual(packet.context,{sheet:'[规格]',columns:'参数\t回答',model:'本次出货型号：M50',question:'1. 请提供参数1的数值？'});
      matches.push({number,quote,answer:value});
    }
    return {matches,conflicts:[]};
  });
  assert.ok(calls>4);
  assert.deepEqual(result.conflicts,['q1']);
  assert.deepEqual(Object.keys(result.drafts),['q42']);
  assert.equal(result.drafts.q42.value,'450 g');
});

test('旧问卷按题干或唯一旧号导入，旧号和新号冲突的简答不会覆盖已有回复',async()=>{
  const q=(id,field,supplierQuestion,extra={})=>({id,field,supplierQuestion,confirmed:false,...extra});
  const oldDraft={file:'先前.txt',base:'',value:'有',question:'可以折叠吗？'};
  const book={project:{batch:'B'},sheets:{本品资料:[
    q('old','旧线缆','旧线缆有多长？',{superseded:true}),
    q('weight','重量','有多重？'),q('fold','折叠','可以折叠吗？'),q('plug','插头','插头有几脚？')
  ],采集进度:[{kind:'supplierReplies',batch:'B',drafts:{fold:oldDraft}}]}};
  assert.deepEqual(numberedSupplierQuestions(book).map(q=>[q.number,q.row.id]),[[1,'weight'],[2,'fold'],[3,'plug']]);
  const run=async text=>importSupplierReplies(book,{name:'回复.txt',bytes:Buffer.from(text).toString('base64')},async prompt=>{
    const {document,questions}=JSON.parse(prompt.split('\n').at(-1));
    assert.equal(questions.length,1);
    const answer=document.trim().split(/[：:\n]/u).at(-1);
    return {matches:[{number:questions[0].number,quote:document.trim(),answer}]};
  });
  const old=await run('2. 有多重？\n答：800 g\n3. 是\n4. 答：两脚');
  assert.deepEqual([old.matched,old.drafts.weight.value,old.drafts.plug.value],[2,'800 g','两脚']);
  assert.deepEqual(old.drafts.fold,oldDraft);
  assert.deepEqual(old.ambiguousNumbers,[3]);
  const current=await run('2. 可以折叠吗？\n答：可折叠');
  assert.equal(current.drafts.fold.value,'可折叠');
  const ambiguous=await run('2. 答：是');
  assert.equal(ambiguous.matched,0);
  assert.deepEqual(ambiguous.drafts,{fold:oldDraft});
  assert.deepEqual(ambiguous.ambiguousNumbers,[2]);
  const withdrawn=await run('1. 旧线缆有多长？\n答：2 m');
  assert.equal(withdrawn.matched,0);
});

test('第二步可见问题连续编号，复制未答题沿用页面号，导入和刷新保留对应回复', {
  skip:process.env.WORKBENCH_EGO_TEST!=='1'
},async t=>{
  const root = await mkdtemp(join(tmpdir(),'wb-supplier-ui-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let book = await createProject({projectsDir:root,market:'br',category:'MLB5412',price:99,name:'样品'});
  const makeQuestion = (id,supplierQuestion)=>({id,supplierQuestion,field:id,confirmed:false,batch:book.project.batch});
  book = await commitProject(book.file,{expectedRevision:book.revision,project:{flow:'awaitingSupplement'},append:{
    本品资料:[{...makeQuestion('q1',''),field:'本品线长',evidence:'Peer · 线长多少米？用于判断能否跨过操作台。'},
      {...makeQuestion('q2','旧问题？'),superseded:true},makeQuestion('q3','请问这个型号的本品插头有几脚？'),
      makeQuestion('q4','机身是什么颜色？')]
  }});
  const ask = async ()=>({matches:[{number:2,quote:'插头：两脚',answer:'两脚'}]});
  const server = createWorkbenchApp({root,run:request=>execute(request,null,{ask})}).listen(0,'127.0.0.1');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await new Promise(resolve=>server.once('listening',resolve));
  const browser = await launchEgoTestBrowser();
  t.after(()=>browser.close());
  const page = await browser.newPage();
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copied=value;}}}));
  await page.goto('http://127.0.0.1:'+server.address().port+'/#project/'+encodeURIComponent(book.id));
  const copy = page.getByRole('button',{name:'复制待补问题',exact:true});
  await copy.click();
  assert.equal(await page.evaluate(()=>window.copied),'1. 线长多少米？\n\n2. 插头有几脚？\n\n3. 机身是什么颜色？');
  await page.getByLabel('供应商回复文件').setInputFiles({name:'回复.txt',mimeType:'text/plain',buffer:Buffer.from('插头：两脚')});
  const answered = page.locator('.supplement-question').filter({hasText:'2. 插头有几脚？'});
  await answered.getByText('两脚',{exact:true}).waitFor();
  await page.reload();
  await answered.getByText('两脚',{exact:true}).waitFor();
  await copy.click();
  assert.equal(await page.evaluate(()=>window.copied),'1. 线长多少米？\n\n3. 机身是什么颜色？');
  await page.getByLabel('供应商回复文件').setInputFiles({name:'旧编号.txt',mimeType:'text/plain',buffer:Buffer.from('2. 答：是')});
  await page.getByText(/回复文件第 2 题的新旧编号指向不同问题/u).waitFor();
  assert.equal(await answered.getByText('两脚',{exact:true}).count(),1);
});
