import { keywordCandidateChecked, keywordRepresentatives } from '../public/js/keyword-number.js';
import { normalizeMarketingKeyword } from '../public/js/keyword-marketing.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { keywordEvidence } from '../skills/wo-mercado-workbench/scripts/run.js';
import { canUseInListing, classifyManualKeywords, extractKeywords, keywordExtractionChanges, keywordInputs, storedKeywordFit } from '../skills/keyword-research/scripts/terms.js';

const project={market:'br',name:'吹风机'};
const evidence={blue:[],candidates:[{ASIN:'B000000001',标题:'Hair dryer with diffuser'}],
  suggestions:[{关键词:'secador com difusor',输入词:'secador',证据位置:'https://www.mercadolivre.com.br'}]};
const term={term:'secador com difusor',zh:'带扩散风罩的吹风机',intent:'功能技术',intentSecondary:'品类主体',
  layer:'功能',searchIntent:'找随附扩散风罩的机型',placement:'暂不使用',frontRequired:false,useST:false,
  fit:'待核实',reason:'包装清单未确认扩散风罩',sourceKeys:['K1']};

test('工作台按本批入选商品读取完整原文，跨包整合尾件、末条要点、详情尾段及已筛选评论',async()=>{
  const batch='current';
  const long=Array.from({length:1450},(_,i)=>'trecho '+i+'.').join('\n')+'\nAlça dobrável.';
  const official=Array.from({length:33},(_,i)=>({id:'item'+i,batch,平台:'美客多',站点:'BR',商品ID:'MLB'+(100+i),
    标题:'Secador '+i,页面要点:Array.from({length:8},(_,j)=>'Item '+i+' característica '+j),
    详细描述:i===32 ? long : 'Descrição do produto '+i}));
  // A historical worksheet may lack the batch column. The selected product still has a stable ID.
  delete official[32].batch;
  official[32].页面要点[7]='Cabo giratório.';
  const amazon={id:'us',batch,商品身份:'amazon:asin:B000000001',链接:'https://www.amazon.com/dp/B000000001',
    标题:'Dryer',页面要点:['Cold shot'],详细描述:'Inapplicable Amazon description'};
  const blue={id:'blue',batch,站点:'MLB',商品ID:'MLB999',匹配依据:'同类',标题:'Secador de cabelo',
    原始字段:{五点描述:['Bico estreito'],商品描述:'Pegada anatômica',关键词:'motor silencioso'}};
  const reviews=Array.from({length:26},(_,i)=>({id:'r'+i,batch,商品ID:'MLB132',评论原文:'Uso no salão '+i+'.'}));
  const book={project:{...project,batch},sheets:{
    官网竞品:[...official,amazon,{...official[0],id:'stale',batch:'other',标题:'earlier batch'}],
    蓝鲸候选:[blue,{...blue,id:'excluded',商品ID:'MLB1000',标题:'rejected product'}],
    采集进度:[{batch,source:'mercado',coverage:{rejectedBlueIds:['MLB1000']}}],
    关键词:Array.from({length:61},(_,i)=>({batch,id:'s'+i,站点:'BR',关键词:'Buscas '+i})),
    评论原文:[...reviews,{id:'theme',batch,kind:'reviewTheme',reviewIds:reviews.map(r=>r.id),
      passages:reviews.map(r=>({reviewId:r.id,quote:r.评论原文}))}]
  }};
  const material=keywordEvidence(book);
  const inputs=keywordInputs(book.project,[],material);
  const entered=new Map();
  const wanted=['cabo giratório','alça dobrável','pegada anatômica'];
  let finalTerms;
  const rows=await extractKeywords(book.project,[],material,async prompt=>{
    const data=JSON.parse(prompt.split('\n').findLast(line=>line.startsWith('{"market":')));
    if (data.keywords) { finalTerms=data.keywords.map(r=>r.term); return {groups:[]}; }
    for (const source of data.sources) entered.set(source.key,source);
    return {terms:wanted.flatMap(word=>{
      const source=data.sources.find(s=>s.local && s.excerpts.some(fragment=>fragment.toLowerCase().includes(word)));
      return source ? [{...term,term:word,sourceKeys:[source.key]}] : [];
    })};
  });
  assert.deepEqual(new Set(entered.keys()),new Set(inputs.sources.map(s=>s.key)));
  const text=[...entered.values()].flatMap(s=>s.excerpts).join('\n');
  for (const row of official) {
    for (const fragment of [row.标题,...row.页面要点,...row.详细描述.split('\n')]) assert.ok(text.includes(fragment),fragment);
  }
  for (const fragment of ['Cabo giratório.','Alça dobrável.','Cold shot','Bico estreito','motor silencioso','Buscas 60','Uso no salão 25.'])
    assert.ok(text.includes(fragment),fragment);
  assert.doesNotMatch(text,/earlier batch|Inapplicable Amazon description|rejected product/u);
  assert.ok([...entered.values()].some(s=>!s.local && s.excerpts.includes('Cold shot')));
  assert.deepEqual(new Set(finalTerms),new Set(wanted));
  const last=rows.find(r=>r.term==='alça dobrável');
  assert.equal(last.sourceRefs[0].productId,'MLB132');
  assert.equal(last.sourceRefs[0].section,'详细描述');
  assert.match(last.sourceRefs[0].quote,/Alça dobrável\.$/u);
});

test('手动核实按双语词组保存，取消选用和重新提词各自保留对应状态',()=>{
  const input=keywordInputs(project,[],{});
  const verified=storedKeywordFit({...term,id:'option',origin:'组合拓展',active:true,
    userVerification:{term:term.term,zh:term.zh}},input);
  assert.equal(verified.fit,'可采用');
  assert.equal(keywordCandidateChecked({...verified,active:false}),false);
  assert.equal(storedKeywordFit({...verified,zh:'可另购的风罩'},input).fit,'待核实');
  const refresh=row=>keywordExtractionChanges([verified],[row],input,'current',true)[0];
  assert.equal(refresh(term).fit,'可采用');
  assert.equal(refresh({...term,zh:'可另购的风罩'}).userVerification,null);
  assert.equal(refresh({...term,fit:'不适用'}).active,false);
});

test('普通用途词可直接采用，旧词的释义、搜索意图和默认勾选一起更新',async()=>{
  const input=keywordInputs(project,[],{});
  for(const text of ['profissional','profesionales','professional','para uso profissional','for professional use',
    'para uso cotidiano','para uso diário','for everyday use','日常使用']) {
    const prior={...term,term:text,zh:'认证工业等级',searchIntent:'追求高精度和认证',active:false};
    const normalized=storedKeywordFit(prior,input);
    assert.equal(normalized.fit,'可采用');
    assert.equal(keywordCandidateChecked(prior),true);
    assert.doesNotMatch(normalized.zh+normalized.searchIntent,/认证|等级|精度/u);
    assert.equal(normalizeMarketingKeyword({...prior,userSelected:false}).active,false);
    assert.equal(normalizeMarketingKeyword(normalized),normalized);
  }
  const old={...term,term:'profissional',id:'original',origin:'市场原词',active:false};
  const market={suggestions:[{站点:'BR',关键词:'equipamento profissional'}]};
  const extracted=await extractKeywords(project,[],market,async()=>({terms:[old]}));
  assert.equal(extracted[0].zh,'专业用');
  assert.equal(extracted[0].active,true);
  assert.equal(keywordExtractionChanges([old],extracted,input,'batch',true)[0].active,true);
  assert.equal(keywordExtractionChanges([old],[],input,'batch',true)[0].active,true);
  const manual=await classifyManualKeywords(project,[],[old.term],async()=>({terms:[old]}));
  assert.equal(manual[0].fit,'可采用');
});

test('认证、安全、工业等级及性能词不能靠普通用途修饰词取得本品依据',async()=>{
  for (const text of ['profissional certificado','segurança profissional','professional industrial grade',
    'precisión profesional','for everyday use outdoors','uso diário à prova de água']) {
    const prior={...term,term:text,active:false};
    assert.equal(normalizeMarketingKeyword(prior),prior);
    assert.equal(keywordCandidateChecked(prior),false);
  }
  const claim={...term,term:'profissional certificado',fit:'可采用',origin:'市场原词',intent:'用途场景'};
  assert.equal(storedKeywordFit(claim,keywordInputs(project,[],{})).fit,'待核实');
});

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

test('抽取买家会搜的短语，商品说明和操作整句只作证据',async()=>{
  const source={candidates:[{站点:'MX',标题:'Secadora de cabello',详细描述:'Incluye una boquilla concentradora. Guarda la secadora en un cajón.'}]};
  const items=['incluye una boquilla concentradora','guarda la secadora en un cajón','boquilla concentradora'];
  const rows=await extractKeywords({market:'mx',name:'吹风机'},[],source,async()=>({
    terms:items.map(value=>({...term,term:value,sourceKeys:['K2']}))
  }));
  assert.deepEqual(rows.map(row=>row.term),['boquilla concentradora']);
  assert.match(rows[0].evidence,/Incluye una boquilla concentradora/);
});

test('目标市场词组可按主副类归档，缺少本品依据的词默认不采用',async()=>{
  const rows=await extractKeywords(project,[],evidence,async()=>({terms:[term]}));
  assert.equal(rows[0].active,false);
  assert.equal(rows[0].intentSecondary,'品类主体');
  assert.equal(rows[0].searchIntent,'找随附扩散风罩的机型');
  assert.match(rows[0].evidence,/secador com difusor/);
});

test('补采和重提保留旧词顺序与取消记录，依据新通过的词和新词默认选中',()=>{
  const old=[
    {id:'1',term:'Secadores',fit:'可采用',userSelected:true,active:false},
    {id:'2',term:'difusor',fit:'待核实',active:false},
    {id:'3',term:'filtro',fit:'可采用',active:true},
    {id:'4',term:'cabo',fit:'可采用',active:true}
  ];
  const fresh=['leve','filtro','difusor','secador','cores'].map(term=>({term,
    fit:['filtro','cores'].includes(term)?'待核实':'可采用',active:!['filtro','cores'].includes(term)}));
  for (const reviewing of [false,true]) {
    const changes=keywordExtractionChanges(old,fresh,{market:'br',facts:[]},'batch',reviewing);
    assert.deepEqual(changes.filter(r=>!r.superseded).map(r=>[r.term,r.active]),[
      ['secador',false],['difusor',true],['filtro',false],['leve',true],['cores',false]
    ]);
    assert.deepEqual(changes.slice(0,3).map(r=>r.id),['1','2','3']);
    assert.equal(changes[0].userSelected,false);
    assert.equal(changes.some(r=>r.id==='4' && r.superseded),!reviewing);
  }
  const reset=keywordExtractionChanges(old,fresh,{market:'br',facts:[]},'batch',false,{resetSelection:true});
  assert.deepEqual(reset.filter(r=>!r.superseded && r.active).map(r=>r.term),['secador','difusor','leve']);
  assert.ok(reset.find(r=>r.id==='4').superseded);
});

test('已采用且适用的词供标题选用，兼容曾标注后台的旧词',async()=>{
  const suggestion={...term,layer:'同义词',fit:'可采用',reason:'本品已确认随附风罩'};
  await assert.rejects(extractKeywords(project,[],evidence,async()=>({terms:[suggestion]})),/已确认事实/);
  const [row]=await extractKeywords(project,[{field:'随箱配件',value:'含扩散风罩'}],evidence,
    async()=>({terms:[{...suggestion,factKeys:['F1']}]}));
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
  const valid={...term,term:'secador',zh:'吹风机',intent:'品类主体',intentSecondary:'',fit:'可采用',placement:'标题',layer:'核心',frontRequired:true};
  const invalid={...valid,term:'inventado'};
  const repaired={...valid,term:'difusor',fit:'待核实',placement:'暂不使用',frontRequired:false};
  for (const fix of ['partial','empty','failed']) {
    let calls=0;
    const rows=await extractKeywords(project,[],evidence,async prompt=>{
      if (prompt.includes('所有候选关键词的语义同义关系')) return {groups:[]};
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
