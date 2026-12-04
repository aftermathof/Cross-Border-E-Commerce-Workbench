import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareSellingCandidates,
  selectedSellingCandidates
} from '../skills/selling-point-candidates/scripts/extract.js';

const own = Array.from({ length: 9 }, (_, i) => ({
  id: 'f' + i,
  field: '功能' + i,
  value: '本品特性' + i,
  confirmed: true
}));
const book = {
  project: { batch: 'b', name: '演示商品', market: 'BR' },
  stages: { keywords: { status: 'confirmed' } },
  sheets: {
    本品资料: own,
    标题: [{ id: 'current', text: 'Produto', version: 'v1' }],
    竞品分析: [{ id: 'other', batch: 'b', dimension: '调节', finding: '同类调节限制' }],
    评论原文: [
      { id: 'review', batch: 'b', kind: 'reviewTheme', sentiment: '顾虑', finding: '买家担心档位不足' }
    ],
    卖点提取: [],
    关键词: [
      { id: 'k', batch:'b', term:'ajuste', active:true, placement:'五点', layer:'功能' },
      { id: 'kst', batch:'b', term:'alternativo', active:false, placement:'ST', layer:'后台补充' }
    ],
    版本记录: []
  }
};
const raw = (i) => ({
  themeKey: '用途' + i,
  point: '卖点' + i,
  feature: '本品特性' + i,
  benefit: '收益' + i,
  scenario: '调节时',
  buyer: '使用者',
  needType: '痛点',
  painpoint: '常用角度难以固定',
  userQuestion: '如何调整角度？',
  decisionStage: '痛点',
  evidenceType: '数据',
  factQuotes: [{factId:'f'+i,quote:'本品特性'+i}],
  keywords: ['ajuste','alternativo','虚构词'],
  imageModule: '操作示意：并排展示档位和选择动作',
  priority: i === 1 ? 3 : 2,
  factIds: ['f' + i],
  analysisIds: ['other'],
  reviewIds: ['review'],
  reason: '支撑对应操作'
});
test('去重排名、缺证据不写、默认全选可写候选，并保留人工改动', async () => {
  const ask = async () => ({
    candidates: [
      ...own.map((_, i) => raw(i)),
      raw(1),
      { ...raw(8), themeKey: '额外功能', point: '防水', benefit: '户外使用', factIds: [] }
    ]
  });
  const first = await prepareSellingCandidates(book, ask);
  assert.equal(first.rows.length, 10);
  assert.equal(first.rows[0].point, '卖点1');
  assert.equal(first.rows.find((r) => r.point === '防水').status, '待核实');
  assert.equal(selectedSellingCandidates(first.rows).length, 9);
  const stored = structuredClone(book);
  stored.project.sellingContext = first.signature;
  stored.sheets.卖点提取 = structuredClone(first.rows);
  const changed = stored.sheets.卖点提取[0];
  changed.point = '人工修订的说法';
  changed.active = false;
  assert.equal(
    await prepareSellingCandidates(stored, () => {
      throw Error('不应重新提取');
    }),
    null
  );
  stored.sheets.标题[0].text = 'Produto atualizado';
  const revised = await prepareSellingCandidates(stored, ask);
  assert.equal(revised.rows.find((r) => r.id === changed.id).point, '人工修订的说法');
  assert.equal(revised.rows.find((r) => r.id === changed.id).active, false);
});

test('候选上限为二十，本批已替换的评论不入上下文，手改出相同收益只算一项', async () => {
  const example = structuredClone(book);
  example.sheets.评论原文.push({id:'已替换主题',batch:'b',kind:'reviewTheme',superseded:true});
  const result = await prepareSellingCandidates(example, async prompt => {
    assert.ok(!prompt.includes('已替换主题'));
    return {candidates:Array.from({length:24},(_,i)=>({...raw(i),factIds:['f1'],factQuotes:[{factId:'f1',quote:'本品特性1'}]}))};
  });
  assert.equal(result.rows.length,20);
  const six = selectedSellingCandidates(result.rows).slice(0,6);
  six[1].benefit=six[0].benefit;
  assert.equal(selectedSellingCandidates(six).length,5);
});

test('决策环节与本品证据逐条核验，关联词只用确认采用的词', async () => {
  const {rows} = await prepareSellingCandidates(book, async prompt => {
    assert.match(prompt,/图片模块/);
    return {candidates:[raw(0), {...raw(1),factQuotes:[{factId:'f1',quote:'全行业最佳'}]},
      {...raw(2),decisionStage:'制作海报'}, {...raw(3),evidenceType:'客户好评'}]};
  });
  const selected = selectedSellingCandidates(rows);
  assert.equal(selected.length,1);
  assert.equal(selected[0].proof,'本品特性0');
  assert.equal(selected[0].keywords,'ajuste');
  assert.equal(selected[0].decisionStage,'痛点');
  assert.equal(selected[0].questionSource,'归纳问题');
  const forged = {...selected[0],feature:'具备 IP68 防水',status:'可写',active:true};
  assert.deepEqual(selectedSellingCandidates([forged]),[]);
});

test('用户实际提问可以出自资料内的独立行，提问中的参数不能当作本品规格', async () => {
  const example = structuredClone(book);
  example.sheets.本品资料[0].value += '\n买家问题：可以在 220 V 电源使用吗？';
  const {rows} = await prepareSellingCandidates(example, async prompt => {
    const input = JSON.parse(prompt.split('\n').findLast(line => line.startsWith('{"product":')));
    assert.equal(input.customerQuestions[0].value,'可以在 220 V 电源使用吗？');
    assert.equal(input.facts[0].value,'本品特性0');
    return {candidates:[{...raw(0),userQuestion:input.customerQuestions[0].value,proof:'220 V',factQuotes:[]}]};
  });
  assert.equal(rows[0].questionSource,'用户提问原文');
  assert.equal(rows[0].status,'待核实');
  assert.deepEqual(selectedSellingCandidates(rows),[]);
});
