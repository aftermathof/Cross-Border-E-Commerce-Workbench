import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProject, commitProject } from '../lib/project-workbook.js';
import { reviewCategory } from '../skills/case-library/category-review.js';

const project = { market: 'BR', categoryId: 'MLB5412' };
const book = { project, id: 'current', sheets: {} };
const rival = { market: 'br', categoryId: 'MLB5412', id: 'mercadolibre:MLB222', kind: 'competitor', title: 'Secador compacto para viagem' };
const own = { ...rival, id: 'mercadolibre:MLB111', kind: 'own', title: 'Secador para viagens', validation: { units: 9 } };
const response = () => ({ rules: [{ text: '在标题写明购买场景', scope: '便携型号',
  support: [{ caseId: rival.id, quote: 'para viagem' }, { caseId: own.id, quote: 'para viagens' }], counterexamples: [] }] });
function repository() {
  let state = { rules: [], fingerprint: '' };
  return async (op, data) => {
    if (op === 'ruleList') return state;
    assert.equal(op, 'rulePropose');
    assert.equal(data.previousFingerprint, state.fingerprint);
    return state = { rules: data.rules, fingerprint: data.fingerprint };
  };
}

test('按归档版本读取同品类项目中的初稿、用户反馈、入库定稿', async t => {
  const projectRoot = await mkdtemp(join(tmpdir(), 'workbench-rule-history-'));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  let history = await createProject({ projectsDir: projectRoot, name: '写法复盘', category: project.categoryId, market: 'BR', price: 110 });
  const commit = async data => history = await commitProject(history.file, { expectedRevision: history.revision, ...data });
  const title = (text,version) => [{ id:'current', text, version }];
  await commit({ source: 'Codex CLI · 文案生成', append: { 标题: title('Primeiro rascunho','first') } });
  await commit({ source: 'Codex CLI · 文案优化', feedback: '保留旅行场景', assistantFeedback: '把旅行用途放到标题末尾', append: { 标题: title(own.title,'draft') } });
  const snapshot = { ...own, versionId: 'draft@' + history.revision + '/b@30/d@31' };
  await commit({ append: { 案例引用: [{ id: 'receipt', kind: 'own', caseId: own.id, status: '已入库' }] } });
  await commit({ feedback: '这不是上线稿', append: { 标题: title('Novo rascunho','latest') } });
  let count = 0;
  const store = repository();
  const options = { projectRoot, book, store, cases: [snapshot, rival, { ...rival, market: 'mx', id: 'foreign', title: 'OUTSIDE' }],
    ask: async prompt => {
      count++;
      assert.match(prompt, /Primeiro rascunho/);
      assert.match(prompt, /保留旅行场景/);
      assert.match(prompt, /把旅行用途放到标题末尾/);
      assert.doesNotMatch(prompt, /"units":9/);
      assert.doesNotMatch(prompt, /Novo rascunho|OUTSIDE/);
      return response();
    } };
  const result = await reviewCategory(options);
  assert.equal(result.rules.length, 1);
  assert.equal(result.rules[0].stage, 'title');
  assert.equal(result.rules[0].support.length, 2);
  await reviewCategory({ ...options, cases: options.cases.toReversed() });
  assert.equal(count, 1);
});

test('跨栏目原文、虚构反例、单个商品均无法成为复盘依据', async () => {
  const cases = [{ ...rival, description: 'somente no detalhe' }, own];
  for (const bad of [
    rule => rule.support[0].quote = 'somente no detalhe',
    rule => rule.support = [rule.support[0], rule.support[0]],
    rule => rule.counterexamples = [{ caseId: own.id, quote: '不存在' }]
  ]) {
    const store = repository();
    await assert.rejects(reviewCategory({ cases, book, store, ask: async () => {
      const answer = response();
      bad(answer.rules[0]);
      return answer;
    } }), /原文|两个不同/);
    assert.equal((await store('ruleList')).fingerprint, '');
  }
  let calls = 0;
  await reviewCategory({ cases: [rival, { ...own, categoryId: 'OTHER' }, rival], book, store: repository(), ask: () => calls++ });
  assert.equal(calls, 0);
  const product = {platform:'mercadolibre',productId:'MLB222',url:'https://www.mercadolivre.com.br/p/MLB222'};
  await reviewCategory({ cases: [{...rival,...product},{...own,...product}], book, store:repository(), ask:()=>calls++ });
  assert.equal(calls,0);
});

