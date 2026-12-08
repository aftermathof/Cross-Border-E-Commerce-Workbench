import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleTerm, exampleTitle, examplePoints, exampleDescription } from './fixtures/listing-material.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createProject,commitProject,readProject } from '../lib/project-workbook.js';
import { runCaseAction } from '../lib/case-library.js';
import { execute } from '../skills/wo-mercado-workbench/scripts/run.js';

test('库检索失败先暂停，重试后先落库内快照再外采，已存在但价外的商品也跳过', async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-library-first-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const order=[];
  const candidate = (n,price) => {
    const productId='MLB'+n;
    const url='https://produto.mercadolivre.com.br/MLB-'+n+'-secador';
    return {platform:'mercadolibre',kind:'competitor',id:'mercadolibre:'+productId,productId,url,
      market:'br',categoryId:'MLB5412',title:'Secador de cabelo',sourceEvidence:url,price,priceStatus:'已核实',
      priceCurrency:'BRL',priceType:'current',priceSource:'商品页当前售价',priceUrl:url,functions:['吹干头发'],uses:[],points:[]};
  };
  let locked=true, extractionCalls=0;
  const services={
    collectSocialScenes:async()=>({scenes:[],coverage:[]}),
    cases: async action => {
      assert.equal(action,'list'); order.push('库检索');
      if(locked)throw Error('测试：库文件被占用');
      return {cases:[candidate('128888001',150),candidate('128888002',450)]};
    },
    ask: async prompt => {
      if (prompt.includes('所有候选关键词的语义同义关系')) return {groups:[]};
      if (prompt.includes('识别商品标题中实际出现的商业品牌')) return {identified:[{index:0,terms:[]}]};
      if (prompt.includes('# 补充本品资料'))
        return {questions:[{field:'电压',supplierQuestion:'这款吹风机的额定电压是多少伏？',decisionImpact:'决定能否接家中插座',comparisonKeys:['C1']}]};
      if (prompt.includes('matches')) {order.push('库匹配');return {matches:[{id:'mercado:offer:MLB128888001',reason:'同为手持吹风机，适用家庭吹干'}]};}
      if(prompt.includes('提供本地语言')) {order.push('站点查询词');return {query:'secador',englishQuery:'hair dryer'};}
      if(prompt.includes('归纳竞品差异')) {order.push('资料核对');return {
        needs:[{key:'N1',scene:'吹干头发',need:'家用插座兼容性',sources:[{productKey:'P1',quote:'吹干头发'}]}],
        analysis:[{productKey:'P1',sceneKey:'N1',dimension:'电压',competitorValue:'未披露',impact:'供电兼容性',finding:'现有证据无法确认供电兼容性'}],
        missing:[{productKey:'P1',sceneKey:'N1',dimension:'电压',field:'电压',supplierQuestion:'这款吹风机适用多少伏电压？',decisionImpact:'决定家中能否直接接电。'}]
      };}
      if(prompt.includes('从竞品原文中的场景和操作出发')) {
        if (++extractionCalls===1) throw Error('测试提词中断');
        return {terms:[exampleTerm('secador de cabelo',{sourceKeys:['K1']})]};
      }
      throw Error('未预期的模型请求');
    },
    collect:async ({source,project}) => {
      order.push(source);
      assert.ok(project.knownCaseIds.includes('mercado:offer:MLB128888001'));
      assert.ok(project.knownCaseIds.includes('mercado:offer:MLB128888002'));
      const saved=project.collection['官网竞品'].filter(r=>r.collector==='library');
      assert.equal(saved.length,1);
      assert.equal(saved[0]['商品ID'],'MLB128888001');
      return {rows:{},done:true};
    }
  };
  let b=await execute({action:'create',root,data:{market:'br',category:'MLB5412',name:'吹风机',price:150,facts:'用于家庭吹干头发'}},null,services);
  assert.deepEqual(order,['库检索']);
  assert.equal(b.sheets['采集进度'].find(r=>r.source==='library').status,'failed');
  locked=false;
  b=await execute({action:'retry',root,file:b.file,data:{source:'library'}},null,services);
  assert.deepEqual(order.slice(0,7),['库检索','库检索','库匹配','站点查询词','bluewhale','mercado','amazon']);
  assert.equal(b.project.flow,'awaitingSupplement');
  assert.ok(!b.stages.keywords);
  assert.equal(extractionCalls,0);
  const confirmSupplement=()=>execute({action:'supply',root,file:b.file,data:{answers:{}}},null,services);
  await assert.rejects(confirmSupplement(),/测试提词中断/);
  assert.equal((await readProject(b.file)).project.flow,'keywordExtraction');
  b=await confirmSupplement();
  assert.equal(extractionCalls,2);
  assert.equal(order.filter(source=>source==='suggestions').length,1);
  assert.equal(b.project.flow,'keywords');
  assert.equal(b.stages.keywords.status,'draft');
  const [reused] = b.sheets.官网竞品;
  assert.equal(reused.案例ID,'mercadolibre:MLB128888001');
  assert.equal(b.libraryStatuses[reused.id],'已入库');
  assert.deepEqual(await execute({action:'caseArchiveCompetitor',root,file:b.file,
    data:{batch:b.project.batch,rowId:reused.id,expectedRevision:b.revision}},null,services),
    {id:reused.案例ID,duplicate:true,revision:b.revision});
  assert.ok(!b.sheets['采集进度'].some(r=>r.source==='caseArchive'));
  assert.deepEqual(b.sheets.案例引用, []);
});

test('真实项目执行入库时先合并 Excel 外部改稿，重新确认才能保存新版',async t => {
  const root=await mkdtemp(join(tmpdir(),'wb-archive-revision-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const created=await createProject({projectsDir:root,name:'吹风机',category:'MLB5412',market:'BR',price:99,
    facts:[{field:'电压',value:'220 V'}]});
  const revisedTitle=exampleTitle.text.replace('os fios','o cabelo');
  const stageNames=['keywords','title','selling','points','description'];
  const ready=await commitProject(created.file,{expectedRevision:created.revision,project:{flow:'complete'},
    stages:Object.fromEntries(stageNames.map(stage=>[stage,{status:'confirmed'}])),
    append:{标题:[{id:'current',version:'title-v1',...exampleTitle}],五点:[{id:'current',version:'points-v1',...examplePoints}],
      详细描述:[{id:'current',version:'desc-v1',...exampleDescription}]}});
  const cases=(op,data)=>runCaseAction(op,data,{casesDir:join(root,'cases')});
  const archive=revision=>execute({action:'caseArchiveOwn',root,file:ready.file,
    data:{confirmed:true,url:'',expectedRevision:revision}},null,{cases,ask:async()=>({
      observations:['产品名称'],changes:[],suggestions:[],gaps:[]})});
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'from openpyxl import load_workbook','import sys','w=load_workbook(sys.argv[1])',
    's=w["生成链接内容"];next(c for row in s for c in row if c.value==sys.argv[2]).value=sys.argv[3]',
    'w.save(sys.argv[1]);w.close()'
  ].join('\n'),ready.file,exampleTitle.text,revisedTitle]);
  await assert.rejects(archive(ready.revision),/更新|刷新/);
  const edited=await readProject(ready.file);
  await assert.rejects(archive(edited.revision),/确认/);
  const cat={market:'br',categoryId:'MLB5412'};
  assert.equal((await cases('list',cat)).cases.length,0);
  const confirmed=await commitProject(ready.file,{expectedRevision:edited.revision,
    stages:Object.fromEntries(stageNames.map(stage=>[stage,{status:'confirmed'}]))});
  const result=await archive(confirmed.revision);
  assert.equal(result.updated,false);
  assert.equal((await cases('list',cat)).cases[0].title,revisedTitle);
  assert.equal((await readProject(ready.file)).sheets.案例引用.filter(row=>row.caseId===result.id && row.status==='已入库').length,1);
});
