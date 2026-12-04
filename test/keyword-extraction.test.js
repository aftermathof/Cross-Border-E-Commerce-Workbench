import { keywordRepresentatives } from '../public/js/keyword-number.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { canUseInListing, classifyManualKeywords, extractKeywords, keywordInputs, storedKeywordFit } from '../skills/keyword-research/scripts/terms.js';

const project={market:'br',name:'吹风机'};
const evidence={blue:[],candidates:[{ASIN:'B000000001',标题:'Hair dryer with diffuser'}],
  suggestions:[{关键词:'secador com difusor',输入词:'secador',证据位置:'https://www.mercadolivre.com.br'}]};
const term={term:'secador com difusor',zh:'带扩散风罩的吹风机',intent:'功能技术',intentSecondary:'品类主体',
  layer:'功能',searchIntent:'找随附扩散风罩的机型',placement:'暂不使用',frontRequired:false,useST:false,
  fit:'待核实',reason:'包装清单未确认扩散风罩',sourceKeys:['K1']};

for (const [market, site, foreign, title] of [['br','MLB','MLM','secador de cabelo'],['mx','MLM','MLB','secadora de cabello']]) {
  test(market+' 仅凭同站蓝鲸标题可提词，异市场及美国原文只能用于参考',async()=>{
    const project={market,name:'吹风机'};
    const blue=[{站点:foreign,标题:title},{站点:site,标题:title}];
    const candidates=[{平台:'Amazon',ASIN:'B000000001',站点:'US',标题:'Hair dryer'}];
    const sources=keywordInputs(project,[],{blue,candidates}).sources;
    assert.deepEqual(sources.map(source=>source.local),[false,false,true]);
    const extract=(evidence,key)=>extractKeywords(project,[],evidence,async()=>({terms:[{...term,term:title,sourceKeys:[key]}]}));
    const [row]=await extract({blue:[blue[1]]},'K1');
    assert.match(row.evidence,new RegExp(title));
    await assert.rejects(extract({blue,candidates},'K2'),/目标市场原文/);
    await assert.rejects(extract({blue:[blue[0]],candidates},'K1'),/缺少可定位的目标市场词组/);
  });
}

test('旧联想词的站点、商品号与网址须能定位同一目标市场', () => {
  const rows = [
    {证据位置:'https://www.mercadolibre.com.mx/'}, {}, {证据位置:'采集页'}, {站点:'MLB',商品ID:'MLM-123'},
    {站点:'MLB',链接:'https://www.mercadolibre.com.mx/'}, {证据位置:'https://www.mercadolivre.com.br/',商品ID:'MLM123'},
    {站点:'MLB',证据位置:'https://bluewhale.example/'}, {证据位置:'旧表',链接:'https://lista.mercadolivre.com.br/'},
    {商品ID:'MLB-123'}, {站点:'BR',证据位置:'https://www.amazon.com/'}
  ];
  const {sources} = keywordInputs(project,[],{suggestions:rows.map((r,i)=>({...r,id:String(i),关键词:'secador '+i}))});
  assert.deepEqual(sources.map(s=>s.local),[false,false,false,false,false,false,true,true,true,false]);
});

test('目标市场词组可按主副类归档，缺少本品依据的词默认不采用',async()=>{
  const rows=await extractKeywords(project,[],evidence,async()=>({terms:[term]}));
  assert.equal(rows[0].active,false);
  assert.equal(rows[0].intentSecondary,'品类主体');
  assert.equal(rows[0].searchIntent,'找随附扩散风罩的机型');
  assert.match(rows[0].evidence,/secador com difusor/);
});

test('已采用且适用的词供标题选用，兼容曾标注后台的旧词',async()=>{
  const suggestion={...term,layer:'同义词',fit:'可采用',reason:'本品已确认随附风罩'};
  const [row]=await extractKeywords(project,[],evidence,async()=>({terms:[suggestion]}));
  assert.ok(canUseInListing(row));
  assert.ok(canUseInListing({term:'secador',active:true,placement:'ST',layer:'后台补充'}));
  for(const key of ['placement','frontRequired','useST']) assert.ok(!(key in row));
  assert.equal(canUseInListing({...row,fit:'待核实'}),false);
});

test('用户增补与旧词保留原词，须逐词判断，不虚构采集来源',async()=>{
  const inputs=['Secador','secador com difusor'];
  let attempts=0;
  const result=await classifyManualKeywords(project,[],inputs,async prompt=>{
    assert.match(prompt,/为用户确认的词组补全分层和标题适用依据/);
    if (++attempts===1) return {terms:[term]};
    return {terms:[term,{...term,term:'secador',layer:'核心',placement:'标题',fit:'可采用',frontRequired:true}]};
  });
  assert.equal(attempts,2);
  assert.deepEqual(result.map(r=>r.term),inputs);
  assert.equal(result[0].source,undefined);
  assert.equal(result[0].sourceKeys,undefined);
  assert.equal(canUseInListing(result[1]),false);
});

test('英语概念没有当地原文支撑时不能进入词表',async()=>{
  await assert.rejects(extractKeywords(project,[],evidence,async()=>({terms:[{...term,term:'Hair dryer',sourceKeys:['K2']}]})),/目标市场原文/);
});

test('当地原话可与已确认本品参数拓展组合，逐项区分原文、来源、事实与数值单位',async()=>{
  const market={reviews:[{站点:'BR',商品ID:'MLB1',评论原文:'Precisei de um secador para usar depois do banho.'}]};
  const facts=[{id:'voltage',field:'Tensão',value:'127 V'}];
  const candidate={...term,term:'secador 127 V',zh:'127 伏吹风机',layer:'属性',intent:'规格属性',
    fit:'可采用',placement:'标题',frontRequired:true,origin:'组合拓展',anchor:'secador',factKeys:['F1']};
  const run=item=>extractKeywords(project,facts,market,async()=>({terms:[item]}));
  const [row]=await run(candidate);
  assert.match(row.source,/组合拓展.*买家评论原文.*MLB1/);
  assert.match(row.evidence,/depois do banho\..*\n本品 · Tensão：127 V/s);
  for(const change of [{factKeys:['F3']},{anchor:'para'},{term:'secador 220 V'},{term:'secador 127 W'},{origin:'市场原词'}])
    await assert.rejects(run({...candidate,...change}));
});

test('首轮有效词保留，错误词只补一次；补词重复、缺证或调用失败均保留有效子集',async()=>{
  const valid={...term,term:'secador',zh:'吹风机',fit:'可采用',placement:'标题',layer:'核心',frontRequired:true};
  const invalid={...valid,term:'inventado'};
  const repaired={...valid,term:'difusor',fit:'待核实',placement:'暂不使用',frontRequired:false};
  for (const fix of ['partial','empty','failed']) {
    let calls=0;
    const rows=await extractKeywords(project,[],evidence,async prompt=>{
      if (++calls===1) return {terms:[valid,invalid]};
      assert.match(prompt,/仅修复下列无效词/);
      assert.match(prompt,/"已保留":\["secador"\]/);
      if (fix==='failed') throw Error('超时');
      return {terms:fix==='partial' ? [repaired,invalid,valid] : []};
    });
    assert.equal(calls,2);
    assert.deepEqual(rows.map(r=>r.term),fix==='partial' ? ['secador','difusor'] : ['secador']);
    assert.equal(rows[0].evidence.split('\n').length,1);
  }
});

test('标题词优先使用实际出现的单数，保留数量和功能意图',()=>{
  const terms=['Secador de Cabelos','Secadores de cabelo','secador de cabelo','secador de cabelo 127 V','4 velocidades'];
  assert.deepEqual([...new Set(keywordRepresentatives(terms,'br').values())],terms.slice(2));
  assert.deepEqual([...new Set(keywordRepresentatives(['luces de pared','luz de pared'],'mx').values())],['luz de pared']);
  assert.deepEqual([...keywordRepresentatives(['4 velocidades'],'br').values()],['4 velocidades']);
});

test('非数值组合词核对新增属性，跨语种同义表述可引用本品肯定原句',async()=>{
  const field={id:'cable',field:'本品资料',value:'电源线可从机身拆下。'};
  const item={...term,term:'secador com cabo destacável',zh:'可拆线吹风机',fit:'可采用',origin:'组合拓展',anchor:'secador',factKeys:['F1']};
  const local={suggestions:[{关键词:'secador',站点:'BR'}]};
  const run=(fact,quote)=>extractKeywords(project,[fact],local,async prompt=>prompt.includes('独立核对当地词组') ?
    {supported:quote?[{term:item.term,fragment:'cabo destacavel',quotes:[{factKey:'F1',quote}]}]:[]} : {terms:[item]});
  const [valid]=await run(field,'电源线可从机身拆下');
  assert.equal(valid.active,true);
  assert.deepEqual(valid.modifierReview.quotes,[{factId:field.id,quote:'电源线可从机身拆下'}]);
  await assert.rejects(run({...field,value:'材质为 ABS'},null),/新增修饰语/);
  await assert.rejects(run(field,'拆下'),/新增修饰语/);
  const [literal]=await run({...field,value:'Cabo destacável'},null);
  assert.equal(literal.active,true);
});

test('已单列品名时把参数长词退回补提，短词保留限定条件和原始证据',async()=>{
  const name={...term,term:'Nível Laser',zh:'激光水平仪',intent:'品类主体',intentSecondary:'',layer:'核心',fit:'可采用'};
  const long={...name,term:'Nível Laser com alcance de até 30 m',zh:'最大量程 30 米的激光水平仪',
    intent:'规格属性',layer:'属性',factKeys:['F1']};
  const short={...long,term:'alcance de até 30 m',zh:'最大量程 30 米',sourceKeys:['K2'],origin:'组合拓展',anchor:name.term};
  const sources={suggestions:[{站点:'BR',关键词:long.term},{站点:'BR',关键词:name.term}]};
  const facts=[{id:'range',field:'本品资料',value:'alcance de até 30 m'}];
  let rounds=0;
  const rows=await extractKeywords({market:'br',name:'激光水平仪'},facts,sources,async prompt=>{
    if (++rounds===1) return {terms:[long,name]};
    assert.match(prompt,/请仅返回有依据的特征短语/);
    return {terms:[short]};
  });
  assert.equal(rounds,2);
  assert.deepEqual(rows.map(r=>[r.term,r.zh]),[[name.term,name.zh],[short.term,short.zh]]);
  assert.match(rows[0].evidence,/Nível Laser com alcance de até 30 m/);
  assert.deepEqual(rows[1].factIds,['range']);
  assert.equal(storedKeywordFit(rows[1],keywordInputs({market:'br'},facts,{})).fit,'可采用');
  const unsupported={...short,term:'alcance de até 50 m',zh:'最大量程 50 米'};
  const filtered=await extractKeywords({market:'br'},facts,sources,async()=>({terms:[unsupported,name]}));
  assert.deepEqual(filtered.map(r=>r.term),[name.term]);
});
