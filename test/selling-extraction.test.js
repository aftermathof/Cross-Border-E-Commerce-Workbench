import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareSellingCandidates,
  selectedSellingCandidates, confirmSellingCandidates, sellingConfirmationFacts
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
const answerQuestions = prompt => ({questions:JSON.parse(prompt.split('\n').at(-1)).map(({number,themeKey})=>({number,point:'本品是否支持'+themeKey+'？'}))});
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
test('去重排名、缺证据改为是非问题、可写项默认选中，并保留人工改动', async () => {
  const ask = async (prompt,phase) => phase ? answerQuestions(prompt) : ({
    candidates: [
      ...own.map((_, i) => raw(i)),
      raw(1),
      { ...raw(8), themeKey: '额外功能', point: '防水', benefit: '户外使用', factIds: [] }
    ]
  });
  const first = await prepareSellingCandidates(book, ask);
  assert.equal(first.rows.length, 10);
  assert.equal(first.rows[0].point, '卖点1');
  const pending = first.rows.find(r=>r.status === '待核实');
  assert.equal(pending.point,'本品是否支持额外功能？');
  assert.equal(pending.active,false);
  assert.equal(selectedSellingCandidates(first.rows).length,9);
  assert.equal(confirmSellingCandidates(first.rows,undefined,[],'b').filter(r=>r.active).length,9);
  assert.equal(confirmSellingCandidates(first.rows,[],[],'b').filter(r=>r.active).length,0);
  const accepted = confirmSellingCandidates(first.rows,[pending.id],[],'b');
  assert.deepEqual(selectedSellingCandidates(accepted).map(r=>r.point),['本品支持额外功能']);
  assert.equal(sellingConfirmationFacts(accepted)[0].id,pending.id);
  assert.deepEqual(sellingConfirmationFacts(confirmSellingCandidates(accepted,[],[],'b')),[]);
  const changedQuestion = accepted.map(row=>row.id===pending.id ? {...row,point:'本品是否支持另一个功能？'} : row);
  assert.deepEqual(sellingConfirmationFacts(changedQuestion),[]);
  assert.deepEqual(selectedSellingCandidates(changedQuestion),[]);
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

test('改标题后只补全漏填的候选字段，成功后保留人工选择和证据校验',async()=>{
  const again=structuredClone(book);
  const first=await prepareSellingCandidates(again,async()=>({candidates:[raw(0),raw(1)]}));
  again.project.sellingContext=first.signature;
  again.sheets.卖点提取=first.rows.map(row=>({...row,active:false}));
  again.sheets.标题[0].text='Produto revisado';
  const original=structuredClone(again);
  const proposals=[raw(0),{...raw(1),reason:'  '},{...raw(2),benefit:null,factQuotes:[]}];
  let repairs=0;
  const ask=async(prompt,phase)=>{
    if (!phase) return {candidates:proposals};
    if (phase.includes('是非')) return answerQuestions(prompt);
    repairs++;
    assert.equal(phase,'正在补全候选卖点缺失字段');
    const {missing}=JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(missing.map(({number,fields})=>[number,fields]),[[2,['reason']],[3,['benefit']]]);
    return {repairs:[{number:3,fields:{benefit:'便于调节',factQuotes:raw(2).factQuotes}},
      {number:2,fields:{reason:'取舍有据',point:'不应覆盖的文字'}}]};
  };
  const result=await prepareSellingCandidates(again,ask);
  assert.equal(repairs,1);
  const fixed=result.rows.find(r=>r.themeKey===raw(1).themeKey);
  assert.deepEqual([fixed.point,fixed.reason,fixed.active],[raw(1).point,'取舍有据',false]);
  assert.equal(result.rows.find(r=>r.themeKey===raw(2).themeKey).status,'待核实');
  await assert.rejects(prepareSellingCandidates(again,async(_,phase)=>phase ?
    {repairs:[{number:3,fields:{benefit:'便于调节'}}]}:{candidates:proposals}),/第 2 条缺少取舍理由/);
  assert.deepEqual(again,original);
});

test('候选上限为二十，本批已替换的评论不入上下文，手改出相同收益只算一项', async () => {
  const example = structuredClone(book);
  example.sheets.评论原文.push({id:'已替换主题',batch:'b',kind:'reviewTheme',superseded:true});
  const result = await prepareSellingCandidates(example, async prompt => {
    if (prompt.startsWith('把以下待核实')) return answerQuestions(prompt);
    assert.ok(!prompt.includes('已替换主题'));
    return {candidates:Array.from({length:24},(_,i)=>({...raw(i),factIds:['f1'],factQuotes:[{factId:'f1',quote:'本品特性1'}]}))};
  });
  assert.equal(result.rows.length,20);
  const six = confirmSellingCandidates(result.rows,result.rows.slice(0,6).map(r=>r.id),[],'b').slice(0,6);
  six[1].benefit=six[0].benefit;
  assert.equal(selectedSellingCandidates(six).length,5);
});

test('决策环节与本品证据逐条核验，关联词只用确认采用的词', async () => {
  const {rows} = await prepareSellingCandidates(book, async prompt => {
    if (prompt.startsWith('把以下待核实')) return answerQuestions(prompt);
    assert.match(prompt,/图片模块/);
    return {candidates:[raw(0), {...raw(1),factQuotes:[{factId:'f1',quote:'全行业最佳'}]},
      {...raw(2),decisionStage:'制作海报'}, {...raw(3),evidenceType:'客户好评'}]};
  });
  const selected = selectedSellingCandidates(rows.map(row=>({...row,active:true})));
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
    if (prompt.startsWith('把以下待核实')) return answerQuestions(prompt);
    const input = JSON.parse(prompt.split('\n').findLast(line => line.startsWith('{"product":')));
    assert.equal(input.customerQuestions[0].value,'可以在 220 V 电源使用吗？');
    assert.equal(input.facts[0].value,'本品特性0');
    return {candidates:[{...raw(0),userQuestion:input.customerQuestions[0].value,proof:'220 V',factQuotes:[]}]};
  });
  assert.equal(rows[0].questionSource,'用户提问原文');
  assert.equal(rows[0].status,'待核实');
  assert.deepEqual(selectedSellingCandidates(rows),[]);
});
