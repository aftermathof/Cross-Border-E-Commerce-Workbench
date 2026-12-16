import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sellingProductFacts, bindManualSellingEvidence, prepareSellingCandidates as extract,
  selectedSellingCandidates, confirmSellingCandidates, sellingConfirmationFacts
} from '../skills/selling-point-candidates/scripts/extract.js';
import { sceneComparisons } from '../skills/mercado-workbench/scripts/writing-input.js';
import { sellingCopyText } from '../public/js/selling-selection.js';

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
const prepareSellingCandidates=(book,ask,approve=claims=>claims.map(c=>c.number))=>extract(book,(prompt,phase)=>
  phase==='正在核验候选卖点的本品依据' ? {supported:approve(JSON.parse(prompt.split('\n').at(-1)))} : ask(prompt,phase));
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
test('只有有本品依据的候选入选，新项默认全选，取消和重提均保留编辑选择',async()=>{
  const ask=async()=>({candidates:[...own.map((_,i)=>raw(i)),raw(1),
    {...raw(8),themeKey:'额外功能',point:'本品防水',benefit:'户外使用',factIds:[]}]});
  const first=await prepareSellingCandidates(book,ask,claims=>claims.filter(c=>c.point!=='卖点8').map(c=>c.number));
  assert.equal(first.rows.length,8);
  assert.equal(first.rows[0].point,'卖点1');
  assert.ok(first.rows.every(r=>r.active && r.proof && r.status==='可写'));
  assert.equal(selectedSellingCandidates(first.rows,own).length,8);
  const selected=confirmSellingCandidates(first.rows,[first.rows[0].id],[],'b',own);
  assert.equal(selectedSellingCandidates(selected,own).length,1);
  assert.deepEqual(sellingConfirmationFacts(selected),[]);
  const stored=structuredClone(book);
  stored.project.sellingContext=first.signature;
  stored.sheets.卖点提取=selected;
  assert.equal(await prepareSellingCandidates(stored,()=>{throw Error('不应重新提取');}),null);
  stored.sheets.标题[0].text='Produto atualizado';
  const next=await prepareSellingCandidates(stored,async()=>({candidates:own.map((_,i)=>raw(i)).reverse()}));
  for (const prior of selected) assert.equal(next.rows.find(row=>row.id===prior.id).rank,prior.rank);
  assert.ok(next.rows.find(r=>r.id===selected[0].id).active);
  assert.ok(!next.rows.find(r=>r.id===selected[1].id).active);
  const changed=structuredClone(own);
  changed[1].value='供应商撤回该项功能';
  assert.ok(!selectedSellingCandidates(selected,changed).some(r=>r.id===selected[0].id));
});

test('旧卖点显示和新卖点提取均省去泛称，保留证据原句和有意义的名称',async()=>{
  assert.equal(sellingCopyText('本品的 USB 接口可外接供电'),'USB 接口可外接供电');
  assert.equal(sellingCopyText('本品牌电池可通用'),'本品牌电池可通用');
  const result=await prepareSellingCandidates(book,async()=>({candidates:[{
    ...raw(0),point:'本品支持三档调节',benefit:'本品的倾角可调'
  }]}));
  const [row]=result.rows;
  assert.deepEqual([row.point,row.benefit,row.proof],['支持三档调节','倾角可调','本品特性0']);
  assert.equal(selectedSellingCandidates(result.rows,own).length,1);
});

test('有规格引文也不能把买错型号、括号释义或核实提示当卖点，已写清的功能可以独立入选',async()=>{
  const result=await prepareSellingCandidates(book,async()=>({candidates:[
    {...raw(0),point:'蓝色机身搭配绿色激光',benefit:'避免因型号名称误解光线颜色而买错'},
    {...raw(1),point:'可投出连续基准线（非测距仪）。'},
    {...raw(2),point:'电池供电，但下单前需先核实电池规格。'},
    {...raw(3),point:'铺砖时可沿绿色激光线对齐砖缝。',benefit:''}
  ]}));
  assert.deepEqual(selectedSellingCandidates(result.rows,own).map(r=>r.point),['铺砖时可沿绿色激光线对齐砖缝。']);
  assert.throws(()=>confirmSellingCandidates([],[],['下单前请核实接口'],'b',own),/购前提醒/);
});

test('仅传入本批可追溯的社媒场景，卖点证据仍须来自本品事实',async()=>{
  const scene={platform:'Reddit',url:'https://www.reddit.com/r/drawing/comments/abc123/',quote:'I adjust the stand before drawing.',scene:'绘图前调支架',audience:'绘画者'};
  for (const batch of ['b','older']) {
    const current=structuredClone(book);
    current.project.socialSceneResearch={batch,scenes:[{...scene,unused:'无关内容'},{scene:'缺少出处'}]};
    const result=await prepareSellingCandidates(current,async prompt=>{
      const input=JSON.parse(prompt.split('\n').at(-1));
      assert.deepEqual(input.socialScenes,batch==='b'?[scene]:undefined);
      assert.ok(input.facts.every(f=>f.value!==scene.quote));
      return {candidates:[raw(0),{...raw(1),factIds:['social'],factQuotes:[{factId:'social',quote:scene.quote}]}]};
    });
    assert.deepEqual(result.rows.map(row=>row.point),['卖点0']);
  }
});

test('旧项目只有确切的历史肯定回答可沿用，勾选普通旧问题不会补造事实',()=>{
  const old={id:'old',point:'本品是否支持更换电池？',status:'待核实',active:false,factIds:[],themeKey:'换电池'};
  assert.deepEqual(selectedSellingCandidates([{...old,active:true,userSelected:true}],own),[]);
  const blocked=confirmSellingCandidates([old],[old.id],[],'b',own);
  assert.ok(blocked[0].retired);
  assert.deepEqual(sellingConfirmationFacts(blocked),[]);
  const confirmed={...old,active:true,userSelected:true,confirmedQuestion:old.point};
  assert.deepEqual(selectedSellingCandidates([confirmed],own).map(r=>r.point),['本品支持更换电池']);
  const unselected=confirmSellingCandidates([confirmed],[],[],'b',own);
  assert.equal(selectedSellingCandidates(unselected,own).length,0);
  assert.equal(sellingConfirmationFacts(unselected)[0].value,'本品支持更换电池');
  assert.deepEqual(selectedSellingCandidates([{...confirmed,point:'本品是否支持快充？'}],own),[]);
  const manual=confirmSellingCandidates([],[],['突出清理方式'],'b',own);
  assert.deepEqual(selectedSellingCandidates(manual,own),[]);
  assert.deepEqual(sellingConfirmationFacts(manual),[]);
});

test('改标题后只补全漏填的候选字段，成功后保留人工选择和证据校验',async()=>{
  const again=structuredClone(book);
  const first=await prepareSellingCandidates(again,async()=>({candidates:[raw(0),raw(1)]}));
  again.project.sellingContext=first.signature;
  again.sheets.卖点提取=first.rows.map(row=>({...row,active:false}));
  again.sheets.标题[0].text='Produto revisado';
  const original=structuredClone(again);
  const proposals=[raw(0),{...raw(1),reason:'  '},{...raw(2),point:null,benefit:''},{...raw(3),factQuotes:[]}];
  let repairs=0;
  const ask=async(prompt,phase)=>{
    if (!phase) return {candidates:proposals};
    repairs++;
    assert.equal(phase,'正在补全候选卖点缺失字段');
    const {missing}=JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(missing.map(({number,fields})=>[number,fields]),[[2,['reason']],[3,['point']]]);
    return {repairs:[{number:3,fields:{point:'便于调节',factQuotes:raw(2).factQuotes}},
      {number:2,fields:{reason:'取舍有据',point:'不应覆盖的文字'}}]};
  };
  const result=await prepareSellingCandidates(again,ask);
  assert.equal(repairs,1);
  const fixed=result.rows.find(r=>r.themeKey===raw(1).themeKey);
  assert.deepEqual([fixed.point,fixed.reason,fixed.active],[raw(1).point,'取舍有据',false]);
  assert.equal(result.rows.find(r=>r.themeKey===raw(2).themeKey).status,'可写');
  assert.ok(!result.rows.some(r=>r.themeKey===raw(3).themeKey));
  await assert.rejects(prepareSellingCandidates(again,async(_,phase)=>phase ?
    {repairs:[{number:3,fields:{point:'便于调节'}}]}:{candidates:proposals}),/第 2 条缺少取舍理由/);
  assert.deepEqual(again,original);
});

test('候选上限为二十，本批已替换的评论不入上下文，手改出相同收益只算一项', async () => {
  const example = structuredClone(book);
  example.sheets.评论原文.push({id:'已替换主题',batch:'b',kind:'reviewTheme',superseded:true});
  const result = await prepareSellingCandidates(example, async prompt => {
    assert.ok(!prompt.includes('已替换主题'));
    return {candidates:Array.from({length:24},(_,i)=>({...raw(i),factIds:['f1'],factQuotes:[{factId:'f1',quote:'本品特性1'}]}))};
  });
  assert.equal(result.rows.length,20);
  const six = confirmSellingCandidates(result.rows,result.rows.slice(0,6).map(r=>r.id),[],'b').slice(0,6);
  six[1].benefit=six[0].benefit;
  assert.equal(selectedSellingCandidates(six).length,5);
});

test('决策环节与本品证据逐条核验，关联词只用确认采用的词', async () => {
  const example=structuredClone(book);
  example.sheets.竞品分析.push(...['价格','折后价'].map(dimension=>({id:dimension,batch:'b',dimension,finding:'参考金额'})));
  assert.deepEqual(sceneComparisons(example.sheets.竞品分析).map(r=>r.id),['other']);
  const {rows} = await prepareSellingCandidates(example, async prompt => {
    assert.doesNotMatch(prompt,/参考金额/);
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
    const input = JSON.parse(prompt.split('\n').findLast(line => line.startsWith('{"product":')));
    assert.equal(input.customerQuestions[0].value,'可以在 220 V 电源使用吗？');
    assert.equal(input.facts[0].value,'本品特性0');
    return {candidates:[{...raw(0),userQuestion:input.customerQuestions[0].value,proof:'220 V',factQuotes:[]}]};
  });
  assert.equal(rows.length,0);
  assert.deepEqual(selectedSellingCandidates(rows),[]);
});

test('不同需求分页生成且能回引供应商原问题和买家使用摘句',async()=>{
  const example=structuredClone(book);
  example.sheets.本品资料[0]={...own[0],field:'支架',supplierQuestion:'装上支架后可否转动机身？',value:'可以'};
  example.sheets.评论原文=[{id:'r',batch:'b',商品身份:'a',评论原文:'Poor quality, but the bracket slips.'},
    {id:'t',batch:'b',kind:'reviewTheme',商品身份:'a',reviewIds:['r'],passages:[{reviewId:'r',quote:'the bracket slips.'}],
      scene:'固定测量',theme:'锁紧',finding:'锁紧后仍会滑动',sentiment:'顾虑'}];
  let count=0;
  const result=await prepareSellingCandidates(example,async prompt=>{
    const input=JSON.parse(prompt.split('\n').at(-1));
    assert.equal(input.facts[0].supplierQuestion,'装上支架后可否转动机身？');
    assert.equal(input.reviewThemes[0].excerpt,'the bracket slips.');
    assert.doesNotMatch(prompt,/Poor quality/u);
    if (!count++) return {hasMore:true,candidates:[{...raw(0),feature:'可转动机身',factQuotes:[{factId:'f0',quote:'可以'}],reviewIds:['t']}]};
    assert.deepEqual(input.alreadyCovered,['用途0']);
    return {hasMore:false,candidates:[raw(1)]};
  });
  assert.equal(count,2);
  const claim=result.rows.find(r=>r.themeKey==='用途0');
  assert.match(claim.evidence,/装上支架后可否转动机身？.*可以/u);
  assert.doesNotMatch(claim.evidence,/Poor quality/u);
});

test('手写方向在确认时绑定本品原句，缺证据逐条提示，已核验选择无需再次调用模型',async()=>{
  const facts=[{id:'f',field:'维护',value:'后滤网可以拆下清理。',confirmed:true}];
  const directions=confirmSellingCandidates([],[],['突出滤网清理','整机可以水洗'],'b',facts);
  const query=async(prompt,phase)=>phase.includes('匹配') ? {matches:[{number:1,quotes:[{factId:'f',quote:'后滤网可以拆下清理。'}]},
    {number:2,quotes:[{factId:'f',quote:'后滤网可以拆下清理。'}]}]} : {supported:[1]};
  await assert.rejects(bindManualSellingEvidence(directions,facts,query),error=>error.message.includes('整机可以水洗') && !error.message.includes('突出滤网清理'));
  assert.ok(directions.every(r=>r.active && !r.factIds.length));
  const chosen=confirmSellingCandidates(directions,[directions[0].id],[],'b',facts);
  const bound=await bindManualSellingEvidence(chosen,facts,query);
  const [accepted]=selectedSellingCandidates(bound,facts);
  assert.deepEqual(accepted.factIds,['f']);
  assert.equal(accepted.proof,facts[0].value);
  assert.deepEqual(sellingConfirmationFacts(bound),[]);
  assert.equal(await bindManualSellingEvidence(bound,facts,()=>{throw Error('已经核验的卖点不应再询问');}),bound);
  assert.deepEqual(selectedSellingCandidates(bound,[{...facts[0],value:'滤网不可拆。'}]),[]);
});

test('初次和显式重提逐字读取全部竞品适用栏目，前批已有二十项仍纳入末批的新需求',async()=>{
  const current=structuredClone(book);
  const n=8;
  const tail='End of the final section: release the stand with one hand.';
  const standFact={id:'stand',field:'支架释放方式',value:'单手可松开支架，另一只手可以扶稳物品。',confirmed:true};
  current.sheets.本品资料.push(standFact);
  const peers=Array.from({length:n},(_,i)=>({
    id:'peer'+i,batch:'b',平台:'美客多',标题:'商品'+i,
    页面要点:['商品'+i+'的第一点','商品'+i+'的第二点'],
    详细描述:('Descrição '+i+' 😀.\n').repeat(i===0 ? 3700 : 240).trimEnd()
  }));
  peers.push({id:'end',batch:'b',平台:'Amazon',页面要点:['Last model',tail],详细描述:'Amazon 排除的详情'});
  current.sheets.官网竞品=[...peers,{...peers[0],id:'old',batch:'old'},{...peers[1],id:'withdrawn',superseded:true}];
  const expected=new Map(peers.flatMap(row=>[
    [row.id+'/页面要点',row.页面要点.join('\n')],
    ...(row.平台==='美客多' ? [[row.id+'/Descrição',row.详细描述]] : [])
  ]));
  let seen, batches, ranked;
  const lastClaim={...raw(0),point:'单手可松开支架',themeKey:'单手操作',feature:'单手松开支架',
    benefit:'另一只手可扶稳物品',factIds:[standFact.id],factQuotes:[{factId:standFact.id,quote:standFact.value}]};
  const ask=async(prompt,phase)=>{
    const input=JSON.parse(prompt.split('\n').at(-1));
    if (phase==='正在核验候选卖点的本品依据') return {supported:input.map(c=>c.number)};
    if (phase==='正在综合各批候选卖点') {
      assert.equal(input.length,21);
      ranked=true;
      return {groups:[...input.filter(c=>c.point===lastClaim.point),...input.filter(c=>c.point!==lastClaim.point)].map(c=>[c.number])};
    }
    assert.match(prompt,/提取本批卖点候选/u);
    if (!input.alreadyCovered.length) {
      batches++;
      for (const part of input.peerPassages) {
        const id=part.sourceId+'/'+part.section;
        seen.set(id,(seen.get(id) || '')+part.excerpt);
      }
    }
    if (input.peerPassages.some(p=>p.sourceId==='peer0' && p.section==='页面要点')) {
      const start=input.alreadyCovered.length;
      return {hasMore:start<15,candidates:Array.from({length:5},(_,i)=>({
        ...raw(start+i),factIds:['f0'],factQuotes:raw(0).factQuotes
      }))};
    }
    return {candidates:input.peerPassages.some(p=>p.excerpt.includes(tail)) ? [lastClaim] : []};
  };
  for (const force of [false,true]) {
    seen=new Map(); batches=0; ranked=false;
    const result=await extract(current,ask,{force});
    assert.ok(batches>1 && ranked);
    assert.deepEqual(seen,expected);
    assert.equal(result.rows.length,20);
    assert.equal(result.rows[0].point,lastClaim.point);
    current.project.sellingContext=result.signature;
    current.sheets.卖点提取=result.rows;
  }
});

test('二十件竞品按商品合并，同一买家引文和相同核验内容只发一次',async()=>{
  const current=structuredClone(book);
  const peers=Array.from({length:20},(_,i)=>({
    id:'peer'+i,batch:'b',平台:'美客多',商品ID:'MLB'+(10000+i),标题:'商品'+i,
    页面要点:'首句'+i,详细描述:'原文'.repeat(2500)+'尾句'+i
  }));
  current.sheets.官网竞品=peers;
  const productId=peers.at(-1).商品ID;
  current.sheets.竞品分析=['安装','固定'].map(dimension=>({
    id:dimension,batch:'b',dimension,productId,reviewThemeIds:['theme']
  }));
  current.sheets.评论原文=[
    {id:'r',batch:'b',商品ID:productId,评论原文:'The bracket slips.'},
    {id:'theme',batch:'b',商品ID:productId,kind:'reviewTheme',reviewIds:['r'],theme:'支架滑动'}
  ];
  const report='规格说明'.repeat(2200)+'本品特性0';
  current.sheets.本品资料[0].value=report;
  const seen=[];let batches=0,audits=0,reviews=0;
  const result=await extract(current,async(prompt,phase)=>{
    const input=JSON.parse(prompt.split('\n').at(-1));
    if (phase==='正在核验候选卖点的本品依据') {
      audits++;
      assert.equal(input.length,1);
      return {supported:[1]};
    }
    assert.notEqual(phase,'正在综合各批候选卖点','完全相同的候选无需再排序');
    assert.equal(input.facts[0].value,report);
    batches++;
    seen.push(...input.peerPassages);
    reviews+=input.reviewThemes.length;
    if(input.reviewThemes.length) {
      assert.equal(input.comparisons.length,2);
      assert.ok(input.peerPassages.some(row=>row.productId===productId));
    }
    return {candidates:[raw(0)]};
  });
  assert.ok(batches<=3);
  assert.equal(audits,1);
  assert.equal(reviews,1);
  assert.deepEqual(seen.map(r=>r.excerpt),peers.flatMap(p=>[p.页面要点,p.详细描述]));
  assert.equal(result.rows.length,1);
});

test('电池容量不能推断多小时续航，附有时长原句的同一说法仍送交核验',async()=>{
  const current=structuredClone(book);
  const point='单块电池可以连续工作数小时';
  const claims=['容量 4000 mAh','持续工作时间为 5 小时'].map((quote,i)=>{
    current.sheets.本品资料[i].value=quote;
    return {...raw(i),point,factQuotes:[{factId:'f'+i,quote}]};
  });
  const result=await prepareSellingCandidates(current,async()=>({candidates:claims}),items=>{
    assert.deepEqual(items.map(c=>c.proof[0].quote),['持续工作时间为 5 小时']);
    return [1];
  });
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].proof,'持续工作时间为 5 小时');
});

test('卖点只继承同批用户核实且仍勾选的原词与释义', () => {
  const battery = {id:'battery',batch:'b',term:'bateria de 4.000 mAh',zh:'4000mAh 电池',
    userVerification:{term:'bateria de 4.000 mAh',zh:'4000mAh 电池'}};
  const project = {...book, sheets:{...book.sheets,关键词:[battery,{...battery,id:'unchecked',active:false},
    {...battery,id:'changed',zh:'额外电池'}, {...battery,id:'old',batch:'old'}, {...battery,id:'auto',userVerification:null}]}};
  const facts = sellingProductFacts(project).filter(row=>row.source==='关键词勾选确认');
  assert.deepEqual(facts.map(row=>[row.id,row.value]), [['battery','4000mAh 电池']]);
  assert.equal(sellingProductFacts({...project, stages:{}}).length, own.length);
});
