import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeReviews, planReviewBatches } from '../skills/review-analysis/scripts/themes.js';

const source = ['A', 'B', 'C'].map(id => ({
  id, 商品身份: id, 评论原文: '买家对 ' + id + ' 的评价', 证据位置: 'https://store.example/' + id
}));
const themes = {themes:[{theme:'操作', sentiment:'认可', finding:'买家提到操作方便', reviewKeys:['R1']}]};

test('不同商品限量并行，同批失败时保存成功项，重试和编辑逐项复用', async () => {
  const checkpoints = [];
  const calls = [];
  let active = 0, peak = 0, fail = true;
  const ask = async prompt => {
    const id = JSON.parse(prompt.slice(prompt.indexOf('正文和定位：') + '正文和定位：'.length))[0].product;
    calls.push(id);
    peak = Math.max(peak, ++active);
    try {
      await new Promise(resolve => setImmediate(resolve));
      if (id === 'B' && fail) throw Error('断开');
      return themes;
    } finally { active--; }
  };
  const run = rows => analyzeReviews(rows, 'sample', ask, {
    checkpoints, saveBatches:async rows => { checkpoints.push(...rows); }
  });
  await assert.rejects(run(source), /断开/);
  assert.equal(checkpoints.length, 1);
  const plan = await planReviewBatches(source,'sample',checkpoints);
  assert.equal(plan.reviewCount,3);
  assert.deepEqual(plan.batches.map(b=>Boolean(b.previous)),[true,false,false]);
  assert.equal(peak, 2);
  fail = false;
  calls.length = 0;
  const resumed = await run(source);
  assert.deepEqual(calls, ['B','C']);
  assert.deepEqual(resumed.map(row=>row.reviewIds), [['A'],['B'],['C']]);
  calls.length = 0;
  assert.deepEqual(await run(source), resumed);
  assert.deepEqual(calls, []);
  const edited = source.map(r=>r.id==='B' ? {...r,评论原文:'新证据'} : r);
  assert.equal((await run(edited))[1].excerpt,'新证据');
  assert.deepEqual(calls,['B']);
});
