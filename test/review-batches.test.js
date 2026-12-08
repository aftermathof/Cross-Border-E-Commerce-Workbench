import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeReviews, planReviewBatches } from '../skills/review-analysis/scripts/themes.js';
import { usableReviewThemes,reviewEvidenceRows,reviewPassages } from '../skills/review-analysis/scripts/passages.js';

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

test('漏发错发、售后、质量差及虚标留底；混合评价只将准确定位的有效摘句传入下游',async()=>{
  const raw=['售后客服没有处理退款。','发错颜色，漏发了支架。','质量太差，参数虚标。',
    'Poor quality, but the bracket slips when tightened. Customer service ignored me.',
    'El vendedor no respondió; al apretar la base se inclina.'].map((text,i)=>({id:'r'+i,商品身份:'laser',评论原文:text,证据位置:'origin/'+i}));
  const original=structuredClone(raw);
  const rows=await analyzeReviews(raw,'b',async prompt=>{
    const input=JSON.parse(prompt.split('正文和定位：').at(-1));
    assert.deepEqual(input.map(r=>r.key),['R4','R5']);
    assert.ok(!input[0].text.includes('Customer service'));
    return {themes:[{dimension:'固定',scene:'支架上固定',theme:'锁紧后仍会偏移',sentiment:'顾虑',finding:'锁紧后支架仍会滑动或倾斜',
      quotes:[{key:'R4',quote:'the bracket slips when tightened.'},{key:'R5',quote:'al apretar la base se inclina.'}]},
      {theme:'售后',finding:'客服未回复',sentiment:'顾虑',quotes:[{key:'R5',quote:'El vendedor no respondió'}]}]};
  });
  assert.deepEqual(raw,original);
  assert.equal(rows.length,1);
  assert.deepEqual([rows[0].sampleCount,rows[0].sampleTotal],[2,5]);
  const all=[...raw,...rows], downstream=reviewEvidenceRows(all);
  assert.deepEqual(downstream.map(r=>[r.id,r.评论原文]),[['r3','the bracket slips when tightened.'],['r4','al apretar la base se inclina.']]);
  assert.doesNotMatch(JSON.stringify(usableReviewThemes(all)),/Customer service|Poor quality|vendedor/);
  assert.equal(downstream[0].证据位置,'origin/3');
});

test('entrega 和 delivery 表示输出表现时保留，订单配送时去除',()=>{
  for(const sentence of ['O aparelho entrega um fluxo de ar constante.','The power delivery stays steady.'])
    assert.deepEqual(reviewPassages(sentence),[sentence]);
  for(const sentence of ['A entrega do pedido foi atrasada.','The package arrived late.','Shipping was delayed.'])
    assert.deepEqual(reviewPassages(sentence),[]);
});
