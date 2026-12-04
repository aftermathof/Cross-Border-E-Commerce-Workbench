import test from 'node:test';
import assert from 'node:assert/strict';
import { runCaseWorkflow } from '../skills/workflow/case-actions.js';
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
  await assert.rejects(archive('legacy'),/已从品类库移除/);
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
