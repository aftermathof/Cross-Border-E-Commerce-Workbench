import test from 'node:test';
import assert from 'node:assert/strict';
import { runCaseWorkflow } from '../skills/wo-mercado-workbench/scripts/case-actions.js';
import { archiveCompetitor, competitorReferences } from '../lib/competitor-archive.js';

test('只入库点击的已保存商品，并在重复提交时补齐项目引用', async () => {
  const row = id => ({id,batch:'b1',平台:'美客多',站点:'br',商品ID:'MLB'+id,标题:'Produto '+id,链接:'https://produto.mercadolivre.com.br/MLB-'+id});
  const book = {project:{batch:'b1',market:'BR',categoryId:'MLB1'},sheets:{官网竞品:[row('111'),{...row('222'),collector:'mercado'}]}};
  const calls = [], refs = [];
  const cases = async (action,payload,...extra) => {
    assert.deepEqual(extra, []);
    calls.push([action,payload.productId]);
    return {id:'mercadolibre:MLB222',duplicate:calls.length > 1};
  };
  const save = async ({append}) => { refs.push(...append.案例引用); };
  const params = {book, data:{batch:'b1',rowId:'222'}, cases, save};
  await runCaseWorkflow('caseArchiveCompetitor',params.data,{...params,ask:assert.fail});
  await archiveCompetitor(params);
  assert.deepEqual(calls,[['archiveCompetitor','MLB222'],['archiveCompetitor','MLB222']]);
  assert.equal(refs[0].id,refs[1].id);
  assert.equal(refs[1].status,'已入库');
  await assert.rejects(archiveCompetitor({...params,data:{batch:'old',rowId:'222'}}),/批次/);
});

test('从库调入的本品和竞品只核对现有案例，重放、出库和暂不可用均不写入',async () => {
  const own = 'own:' + 'a'.repeat(32);
  const pages = [
    {id:'legacy',来源:'品类案例库',案例ID:own,平台:'美客多',站点:'BR',商品ID:'MLB222',标题:'Secador',链接:'https://produto.mercadolivre.com.br/MLB-222'},
    {id:'us',collector:'library',平台:'Amazon',站点:'US',ASIN:'B012345678',标题:'Dryer',链接:'https://www.amazon.com/dp/B012345678'}
  ];
  const book = {revision:3,project:{batch:'b',market:'BR',categoryId:'MLB1'},sheets:{官网竞品:pages}};
  const pool = [{id:'mercadolibre:MLB333',aliases:[own],kind:'own',platform:'mercadolibre',productId:'MLB333'},
    {id:'amazon-us:B012345678',kind:'competitor',platform:'amazon-us',productId:'B012345678'}];
  let failure;
  const archive = rowId => runCaseWorkflow('caseArchiveCompetitor',{batch:'b',rowId},{
    book, save:assert.fail, cases:async (action,scope) => {
      assert.equal(action,'list');
      assert.deepEqual(scope,{market:'br',categoryId:'MLB1'});
      if (failure) throw Error(failure);
      return {cases:pool};
    }
  });
  for (const [index,page] of pages.entries()) {
    const expected = {id:pool[index].id,duplicate:true,revision:3};
    assert.deepEqual(await archive(page.id),expected);
    assert.deepEqual(await archive(page.id),expected);
  }
  pool.length = 0;
  await assert.rejects(archive('legacy'),/请选择需要入库的栏目/);
  failure = '品类库暂不可用';
  await assert.rejects(archive('us'),/暂不可用/);
});

test('同款优先采用独立采集页，与同日或缺失的时间、行序无关',async () => {
  const saved = {id:'borrowed',collector:'library',平台:'美客多',站点:'BR',商品ID:'MLB222',标题:'旧快照',
    链接:'https://produto.mercadolivre.com.br/MLB-222',采集时间:'2026-12-01'};
  for (const date of ['',saved.采集时间]) {
    const fresh = {...saved,id:'fresh',标题:'独立采集',collector:'mercado',商品身份:'mercado:offer:MLB222',采集时间:date};
    for (const rows of [[saved,fresh],[fresh,saved]]) {
      const book = {project:{batch:'b',market:'BR',categoryId:'MLB1'},sheets:{官网竞品:rows}};
      assert.deepEqual(competitorReferences(book).map(e => [e.row.id,e.available,e.reused]),[['fresh',true,false]]);
      await archiveCompetitor({book,data:{batch:'b',rowId:'fresh'},save:async () => {},cases:async (action,payload) => {
        assert.equal(action,'archiveCompetitor');
        assert.equal(payload.title,'独立采集');
        return {id:'mercadolibre:MLB222'};
      }});
    }
  }
});

test('已出库的历史竞品栏目可从可核实的项目原文重新入库', async () => {
  const row = {id:'legacy',来源:'品类案例库',案例ID:'mercadolibre:MLB222',平台:'美客多',站点:'BR',商品ID:'MLB222',
    标题:'Secador',链接:'https://produto.mercadolivre.com.br/MLB-222',页面要点:['Ar frio']};
  const book = {project:{batch:'b',market:'BR',categoryId:'MLB1'},sheets:{官网竞品:[row]}};
  const calls = [];
  const result = await archiveCompetitor({book,data:{batch:'b',rowId:'legacy',stage:'bullets',operation:'archive'},save:async () => book,
    cases:async (action,payload) => {
      calls.push(action);
      if (action === 'list') return {cases:[]};
      assert.deepEqual(payload.bullets,['Ar frio']);
      assert.equal(payload.title,undefined);
      assert.equal(payload.onlyIfAbsent,true);
      return {id:row.案例ID,archivedStages:['bullets']};
    }});
  assert.equal(result.id,row.案例ID);
  assert.deepEqual(calls,['list','archiveCompetitor']);
});

test('同目录同规格的两条报价仅显示一个竞品，区分变体与同名商品', () => {
  const row = (id,catalog,selected=[],suffix='') => ({
    id,batch:'batch',平台:'美客多',站点:'BR',商品ID:id,标题:'NLR 020',
    链接:'https://www.mercadolivre.com.br/nivel/p/'+catalog+'?pdp_filters=item_id:'+id+suffix,
    所选规格:selected,价格:id==='MLB4796396999'?237:255,币种:'BRL'
  });
  const rows = [row('MLB4796396999','MLB23911124'),row('MLB4695455397','MLB23911124',[],'&matt_tool=111008621'),
    row('MLB333','MLB23911124',['kit com tripé']),row('MLB444','MLB222'),
    row('MLB555','MLB23911124',[],'&variation_id=12')];
  const book = {project:{batch:'batch',market:'BR',categoryId:'MLB188786'},sheets:{官网竞品:rows}};
  const entries = competitorReferences(book);
  assert.deepEqual(entries.map(e=>e.row.id),['MLB4796396999','MLB333','MLB444','MLB555']);
  assert.equal(entries[0].row.价格,237);
  assert.equal(entries[0].row.链接,rows[0].链接);
});
