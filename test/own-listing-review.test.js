import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleTitle, examplePoints, exampleDescription } from './fixtures/listing-material.js';
import { archivedChanges, reviewOwnListing } from '../skills/case-library/scripts/category-review.js';

test('入库建议保留适用条件，大段复盘单独压成短句，改稿和证据缺口保持原文', async () => {
  const responses = [
    {suggestions:['本品的配件写在标题里。'.repeat(9)],gaps:['缺少套装清单']},
    {suggestions:['• 仅在套装随附支架时写入标题。\n• 未确认的配件留空。']}
  ];
  const [row] = await reviewOwnListing({book:{id:'p',sheets:{}},snapshot:{id:'own',versionId:'v1',title:'标题'},
    requestedStage:'title',ask:async () => responses.shift(),save:async () => {}});
  assert.equal(row.status,'done');
  assert.deepEqual(row.suggestions,['仅在套装随附支架时写入标题。','未确认的配件留空。']);
  assert.equal(row.gaps[0],'缺少套装清单');
  assert.deepEqual(row.changes,[]);
});

test('无快照旧回执遇到不同入库版本时，保存该栏缺口，保留正式库原文', async () => {
  const {runCaseWorkflow} = await import('../skills/wo-mercado-workbench/scripts/case-actions.js');
  const record = {id:'older',caseId:'own',kind:'own',ownVersion:'first',status:'已入库'};
  const book = {id:'project',project:{market:'BR',categoryId:'MLB1'},sheets:{案例引用:[record]}};
  await assert.rejects(runCaseWorkflow('caseReviewOwn',{recordId:record.id,stage:'title'},{
    book, save:async ({append}) => {Object.assign(book.sheets,append); return book;},
    cases:async op => {
      assert.equal(op,'list');
      return {cases:[{id:'own',kind:'own',versionId:'later',title:'另一版商品标题'}]};
    },
    ask:async () => assert.fail('缺少当次入库原文时不能调用模型')
  }),/找不到该次入库稿的快照/);
  assert.match(book.sheets.案例引用[0].reviewFailures[0],/标题复盘失败/);
});

test('多栏事务及沿用版本号的修改均只核对文案变化，提示词只归到单栏的新版本',async () => {
  const draft=(version,text)=>({version,text});
  const history=[];
  function event(version,source,sheet,before,after,feedback) {
    history.push({id:version+sheet,version,source,reference:sheet+':current',before,after,feedback});
  }
  let title=draft('t1','标题初稿'), bullets=draft('b1','五点初稿');
  event(1,'Codex CLI','标题',null,title,'首稿');
  event(1,'Codex CLI','五点',null,bullets,'首稿');
  for (const [revision,source] of [[2,'Codex CLI'],[3,'Codex CLI · 文案优化']]) {
    const nextTitle=draft('t'+revision,'标题'+revision), nextBullets=draft('b'+revision,'五点'+revision);
    event(revision,source,'标题',title,nextTitle,'批量反馈');
    event(revision,source,'五点',bullets,nextBullets,'批量反馈');
    title=nextTitle; bullets=nextBullets;
  }
  const edit=draft('t3','改字但未换版'), missing=draft('', '没有版本编号'), live=draft('t6','实际上线标题');
  event(4,'Codex CLI · 文案优化','标题',title,edit,'同版备注');
  event(5,'Codex CLI · 文案优化','标题',edit,missing,'无编号反馈');
  event(6,'Codex CLI · 文案优化','标题',missing,live,'逐字保留本轮要求');
  const snapshot={id:'own',kind:'own',versionId:'t6@6/b3@3/d@1',title:live.text,bullets:[bullets.text]};
  const book={id:'p',sheets:{版本记录:history,案例引用:[{kind:'own',caseId:'own',status:'已入库'}]}};
  for(const stage of ['title','bullets']){
    const [result]=await reviewOwnListing({book,snapshot,requestedStage:stage,save:async()=>{},
      ask:async prompt=>{
        assert.doesNotMatch(prompt,/批量反馈|同版备注|无编号反馈/);
        return {observations:['已核对'],changes:['核对前后原文'],suggestions:[],gaps:[]};
      }});
    assert.equal(result.status,'done');
    assert.deepEqual(result.revisions.map(row=>row.after),stage==='title' ?
      ['标题初稿','标题2','标题3',edit.text,missing.text,live.text] : ['五点初稿','五点2','五点3']);
    assert.deepEqual(result.revisions.map(row=>row.userPrompt).filter(Boolean),stage==='title' ? ['逐字保留本轮要求']:[]);
  }
});

test('已同步的历史复盘补录每轮真实优化原话、前后版本与定稿，证据更新后只重算该栏目',async () => {
  const {runCaseWorkflow} = await import('../skills/wo-mercado-workbench/scripts/case-actions.js');
  const snapshot = {kind:'own',id:'own',versionId:'v4@6/p@3/d@4',title:'最终上线'};
  const receipt = {id:'receipt',caseId:'own',kind:'own',ownVersion:snapshot.versionId,status:'已入库',finalListing:snapshot};
  const history = [];
  function revision(rev,source,before,after,feedback,extra={}) {
    history.push({id:'h'+rev,version:rev,reference:'标题:current',source,before,after,feedback,...extra});
  }
  const draft = (version,text) => ({version,text});
  const first = draft('v1','第一稿'), second = draft('v2','第一次修改'), third = draft('v3','第二次修改');
  const final = draft('v4',snapshot.title);
  const exact = '  长标题保留主体\n删去重复词。  ';
  revision(1,'Codex CLI · 文案生成',null,first,'首稿误带反馈');
  revision(2,'Codex CLI · 文案优化',first,second,exact,{assistantFeedback:'建议先写用途'});
  revision(3,'Codex CLI',second,third,'普通事务备注');
  revision(4,'Excel 外部修改',third,final,'Excel 旧提示词');
  revision(5,'Codex CLI',final,{...final,confirmed:true},'确认赠语');
  revision(7,'Codex CLI · 文案优化',final,draft('v7','之后另一个版本'),'后续要求');
  const book = {id:'project',project:{market:'BR',categoryId:'MLB1'},sheets:{版本记录:history,案例引用:[receipt],本品复盘:[]}};
  const requests=[],methods=[];
  const context = {book,
    cases:async (op,p) => {
      if(op==='list') return {cases:[snapshot]};
      assert.equal(op,'methodUpsert');
      methods.push(p.method);
    },
    save:async ({append}) => {
      for (const row of append.本品复盘) {
        const old=book.sheets.本品复盘.find(x=>x.id===row.id);
        if (old) Object.assign(old,row); else book.sheets.本品复盘.push({...row});
      }
      return book;
    },
    ask:async prompt=>{
      const data=JSON.parse(prompt.split('\n').at(-1));
      requests.push(data);
      assert.doesNotMatch(prompt,/首稿误带反馈|Excel 旧提示词|普通事务备注|确认赠语|后续要求|之后另一个版本/);
      return {observations:['引用定稿'],changes:['v2 去重，v3 加型号，与定稿逐项核对'],suggestions:['同型号有重词才删'],gaps:[]};
    }};
  const run=()=>runCaseWorkflow('caseReviewOwn',{recordId:receipt.id,stage:'title'},context);
  await run();
  assert.deepEqual(requests[0].revisions.map(row=>[row.before,row.userPrompt,row.after]),[
    ['', '',first.text],[first.text,exact,second.text],[second.text,'',third.text],[third.text,'',final.text]
  ]);
  assert.equal(requests[0].revisions[1].assistantFeedback,'建议先写用途');
  assert.equal(requests[0].live,final.text);
  assert.equal(requests[0].initial,first.text);
  assert.deepEqual(requests[0].revisions[1].afterVersion,'v2');
  const current=book.sheets.本品复盘[0], id=current.id;
  delete current.evidenceFingerprint;
  current.revisions=[]; current.methodStored=true;
  await run();
  await run();
  assert.equal(requests.length,2);
  assert.equal(methods.length,2);
  assert.ok(current.methodStored);
  assert.equal(methods[1].id,id);
  assert.deepEqual(methods[1].changes,['用户输入prompt：'+exact,'Excel 输入']);
  assert.equal(methods[1].revisions,undefined);
  history[1].feedback='补充已确认型号和适配范围';
  await run();
  assert.equal(requests.length,3);
  assert.equal(methods.length,3);
  assert.equal(requests[2].revisions[1].userPrompt,history[1].feedback);
  assert.deepEqual(book.sheets.本品复盘.map(r=>r.id),[id]);
});

test('候选确认后重新生成五点，首稿留空，旧链路和显式来源均保留本次改动原因', () => {
  const row = (text,version,attrs={})=>({text,version,...attrs});
  const first=row('一','a'), second=row('二','b'), third=row('三','c',{generatedFrom:'selling'});
  const history=[{version:1,reference:'五点:current',source:'Codex CLI · 文案生成',after:first},
    {version:3,reference:'阶段:selling',after:{status:'confirmed'}},
    {version:4,reference:'五点:current',source:'Codex CLI · 文案生成',before:first,after:second},
    {version:8,reference:'五点:current',source:'Codex CLI · 文案生成',before:second,after:third}];
  for (const [draft,revision,reasons] of [[first,1,[]],[second,4,['同步上一步']],[third,8,['同步上一步']]]) {
    const snapshot={id:'own',versionId:'t@1/'+draft.version+'@'+revision+'/d@1',bullets:[draft.text]};
    const book={id:'p',sheets:{版本记录:history,案例引用:[{kind:'own',caseId:'own',status:'已入库'}]}};
    assert.deepEqual(archivedChanges(book,snapshot,'bullets'),reasons);
  }
});

test('一键入库后逐栏复盘，同次重试不新增记录，改价和补链接更新同一张表', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { runCaseAction } = await import('../lib/case-library.js');
  const { runCaseWorkflow } = await import('../skills/wo-mercado-workbench/scripts/case-actions.js');
  const root = await mkdtemp(join(tmpdir(), 'wb-method-roundtrip-'));
  t.after(() => rm(root, {recursive:true,force:true}));
  const cases = (op, data) => runCaseAction(op, data, {casesDir:join(root,'cases'),previewDir:join(root,'previews')});
  const category = {market:'br',categoryId:'MLB5412',categoryName:'吹风机'};
  const project = {id:'demo',revision:4,project:{...category,localName:'Secador de cabelo',market:'BR',flow:'complete',currency:'BRL'},stages:{},sheets:{本品资料:[{field:'电压',value:'220 V'}],案例引用:[],本品复盘:[],版本记录:[]}};
  for (const [key,sheet] of Object.entries({title:'标题',points:'五点',description:'详细描述'})) {
    project.stages[key] = {status:'confirmed',revision:2};
    project.sheets[sheet] = [{id:'current', ...({title:exampleTitle,points:examplePoints,description:exampleDescription}[key]), version:key+'-v1'}];
  }
  const save = async ({append}) => {
    for (const [sheet,rows] of Object.entries(append)) for(const row of rows) {
      project.sheets[sheet] = [...project.sheets[sheet].filter(r=>r.id!==row.id),row];
    }
    return project;
  };
  const run = (op,payload) => runCaseWorkflow(op,payload,{book:project,save,cases,
    ask:async () => ({observations:['先说用途'],changes:['按购买需求排序'],suggestions:['适用于用途相近的产品'],gaps:[]})});
  const url = 'https://produto.mercadolivre.com.br/MLB-12345678-demo';
  const publish = async (price,link) => {
    project.project.price=price;
    const result=await run('caseArchiveOwn',{url:link,confirmed:true,expectedRevision:project.revision,
      title:'客户端旧稿',categoryName:'错误类目',price:1,priceCurrency:'USD',productId:'MLB9'});
    assert.ok(!result.ownReviewMessage,result.ownReviewMessage);
    return result;
  };
  const first=await publish(99,'');
  assert.equal((await publish(99,'')).duplicate,true);
  assert.equal(project.sheets.案例引用.length,1);
  assert.equal(project.sheets.本品复盘.length,3);
  const unpublished=(await cases('list',category)).cases[0];
  assert.deepEqual([unpublished.title,unpublished.bullets,unpublished.description,unpublished.localName,unpublished.categoryName,
    unpublished.price,unpublished.priceCurrency,unpublished.url],[exampleTitle.text,examplePoints.text.split('\n'),exampleDescription.text,'Secador de cabelo','吹风机',99,'BRL','']);
  project.revision++;
  const second=await publish(109,url);
  assert.equal(first.workbookPath,second.workbookPath);
  assert.equal(first.sheet,second.sheet);
  const result=await cases('list',category);
  assert.equal(result.cases.length,1);
  assert.equal(result.cases[0].price,109);
  assert.equal(result.methods.length,6);
  const selected=await cases('select',{...category,stage:'title',price:109});
  assert.deepEqual(selected.cases.map(row=>row.productId),['MLB12345678']);
  assert.equal(selected.methods.length,2);
  assert.ok(selected.methods.every(row=>row.stage==='title' && row.projectId===project.id));
  const other=await cases('methodList',{market:'mx',categoryId:'MLM42'});
  assert.equal(other.methods.length,0);
});

test('项目复盘已保存时，品类方法论写入失败可单独重试', async () => {
  const { runCaseWorkflow } = await import('../skills/wo-mercado-workbench/scripts/case-actions.js');
  const snapshot = { id:'own', kind:'own', versionId:'t@2/b@3/d@4', title:'终稿' };
  const receipt = {id:'receipt', kind:'own', status:'已入库', caseId:snapshot.id, ownVersion:snapshot.versionId};
  const book = { id:'project', project:{market:'BR', categoryId:'MLB123', categoryName:'风扇'},
    sheets:{案例引用:[receipt], 本品复盘:[], 版本记录:[]} };
  let analyses = 0, writes = 0;
  const ctx = {book, save: async ({append}) => {Object.assign(book.sheets,append); return book;},
    ask: async () => { analyses++; return {observations:['主体在前'], changes:['精简标题'], suggestions:['按任务排列'], gaps:[]}; },
    cases: async (op, p) => {
      if (op === 'list') return {cases:[snapshot]};
      assert.equal(op, 'methodUpsert');
      assert.equal(p.method.projectId, book.id);
      assert.equal(p.method.version, snapshot.versionId);
      assert.equal(p.method.stage, 'title');
      assert.deepEqual(p.method.suggestions,['按任务排列']);
      assert.equal(p.method.revisions, undefined);
      if (++writes === 1) throw Error('Excel 被占用');
    }};
  const review = () => runCaseWorkflow('caseReviewOwn', {recordId:receipt.id,stage:'title'}, ctx);
  await assert.rejects(review(), /Excel 被占用/);
  await review();
  await review();
  assert.equal(book.sheets.本品复盘[0].methodStored, true);
  assert.equal(analyses, 1);
  assert.equal(writes, 2);
});

test('单个本品独立复盘三栏，追踪改稿并只重试失败栏目', async () => {
  const snapshot = {id:'own',kind:'own',title:'Live title',bullets:['Live point'],description:'Live paragraph',versionId:'t@5/b@6/d@7'};
  const saved = [];
  const book = {id:'project',sheets:{案例引用:[{id:'receipt',caseId:'own',kind:'own',status:'已入库'}],版本记录:[
    {id:'v1',version:1,source:'Codex CLI · 文案生成',reference:'标题:current',after:{text:'Draft title',version:'first'}},
    {id:'v2',version:5,source:'Codex CLI · 文案优化',reference:'标题:current',before:{text:'Draft title',version:'first'},after:{text:snapshot.title,version:'t'},feedback:'用户原话',assistantFeedback:'助手建议'},
    {id:'v3',version:8,reference:'标题:current',after:{text:'Later title'}}
  ]}};
  const save = async record => {
    saved.push(record);
    book.sheets.本品复盘 = [...(book.sheets.本品复盘 || []).filter(row => row.id !== record.id),record];
    return book;
  };
  let fail = true;
  const ask = async prompt => {
    assert.doesNotMatch(prompt,/Later title/);
    if (prompt.includes('Draft title')) {
      assert.match(prompt,/用户原话/);
      assert.match(prompt,/助手建议/);
    }
    if (fail && prompt.includes('Live point')) throw Error('暂时失败');
    return {observations:['上线写法'],changes:['按用户意见调整原句'],suggestions:[],gaps:[]};
  };
  await reviewOwnListing({book,snapshot,ask,save});
  assert.deepEqual(saved.map(r => [r.stage,r.status]),[['title','done'],['bullets','failed'],['description','done']]);
  fail = false;
  await reviewOwnListing({book,snapshot,ask,save});
  assert.deepEqual(saved.slice(3).map(r => [r.stage,r.status]),[['bullets','done']]);
});
