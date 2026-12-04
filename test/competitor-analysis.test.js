import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBook, refreshPriceSummaries, reviseAnswered } from '../skills/competitor-analysis/scripts/analyze.js';

const base={name:'吹风机',batch:'run',currency:'BRL',market:'BR',price:189,categoryId:'MLB5412',categoryName:'吹风机'};
const product=(id,amount,specs)=>({batch:'run',商品ID:'MLB'+id,标题:'型号 '+id,链接:'https://produto.mercadolivre.com.br/MLB-'+id+'-secador',
  折后价:amount,币种:'BRL',价格核对状态:'已核实',商品参数:specs});

test('高低价与带外核价证据按维度比较，跨币种和无参数保留，问题关联本项并用确认答案更新',async()=>{
  const cheap=product('101',130,['2 个温档']);
  const high=product('102',248,['附扩散风罩']);
  const foreign={...product('103',35,['2 个温档']),币种:'USD'};
  const outside={...product('104',87),匹配依据:'相同用途的整机型号',价格依据:'R$ 87 no Pix',状态:'排除'};
  const unrelated={...outside,商品ID:'MLB999'};
  const titleOnly={...product('106',85),标题:'吹风机',价格依据:'R$ 85',状态:'排除'};
  const book={project:{...base,localName:'吹风机'},sheets:{本品资料:[{id:'f1',field:'温档',value:'4 个温档',confirmed:true}],
    官网竞品:[cheap,high,foreign],蓝鲸候选:[cheap],采集进度:[{source:'bluewhale',kind:'page',batch:'run',
      coverage:JSON.stringify({scope:{categoryId:base.categoryId},核价记录:[outside,unrelated,titleOnly]})}]}};
  const seeds=[];
  const analyzed=await analyzeBook(book,{ask:async prompt=>{
    const {products}=JSON.parse(prompt.split('输入证据：')[1]);
    seeds.push(...products);
    const analysis=products.filter(p=>p.extracts.length>1).map(p=>p.title===high.标题?
      {productKey:p.key,dimension:'配件',ownValue:'未提供',competitorValue:'随附扩散风罩',peerQuote:'附扩散风罩',
        impact:'适合扩散气流造型',finding:p.key+' 随附配件可支持这一场景，本品尚待核实'}:
      {productKey:p.key,dimension:'温档',ownFactId:'f1',ownValue:'4 个温档',competitorValue:'2 个温档',
        peerQuote:'2 个温档',impact:'本品可选的温档更多',finding:'本品 4 档对竞品 2 档，不能据此判断控温精度'});
    return {analysis,missing:[{productKey:products.find(p=>p.title===high.标题).key,dimension:'配件',field:'随箱风罩',reason:'当前规格随附扩散风罩吗？'}]};
  }});
  assert.equal(seeds.length,4);
  assert.deepEqual(seeds.map(p=>p.priceBand).sort(),['低价','低价','跨币种','高价']);
  assert.equal(analyzed.analysis.filter(r=>r.dimension==='折后价').length,4);
  const comparison=analyzed.analysis.find(r=>r.dimension==='配件');
  assert.match(comparison.finding,/^该竞品 /);
  assert.equal(comparison.questionId,analyzed.missing[0].id);
  assert.match(comparison.evidence,/附扩散风罩/);
  assert.match(analyzed.analysis.find(r=>r.productId==='MLB104').evidence,/带外对照/);
  assert.ok(analyzed.analysis.find(r=>r.priceBand==='跨币种').finding);
  const [updated]=await reviseAnswered({...book,sheets:{...book.sheets,竞品分析:analyzed.analysis}},
    {[comparison.questionId]:'只带集风嘴'},async()=>({updates:[{id:comparison.id,ownValue:'仅集风嘴',impact:'没有随附扩散风罩',finding:'高价款多一种随箱配件'}]}));
  assert.equal(updated.id,comparison.id);assert.equal(updated.question,'');assert.match(updated.evidence,/只带集风嘴/);
});

test('价格取舍引用同商品正反场景和已采样本数，不把定价当性能结论，并保留实际商品图',async()=>{
  const listing={...product('201',119,['含扩散罩']),主图及轮播图:['https://http2.mlstatic.com/D_201.jpg'],价格依据:'R$\n119\n,\n00\n20% OFF\nno Pix'};
  const observations=['O difusor ajudou nos cachos.','O difusor se solta nos cachos.','Chegou no prazo.']
    .map((text,i)=>({...listing,id:'r'+i,评论原文:text,页码:1}));
  const other={...product('203',99,['无扩散罩']),id:'other',评论原文:'Não acompanha o difusor.'};
  const book={project:base,sheets:{本品资料:[{id:'kit',field:'包装',value:'只带集风嘴',confirmed:true}],
    官网竞品:[listing],评论原文:[...observations,other]}};
  const replies=foreign=>async p=>{
    if(p.startsWith('整理买家评论') && p.includes('Não acompanha o difusor.')) return {themes:[
      {dimension:'风罩',scene:'造型',theme:'包装',sentiment:'顾虑',finding:'其他型号未随附风罩',reviewKeys:['R1']}]};
    if(p.startsWith('整理买家评论'))return {themes:[
      {dimension:'风罩',scene:'卷发造型',theme:'扩散造型',sentiment:'认可',finding:'买家认为有助卷发',reviewKeys:['R1']},
      {dimension:'风罩',scene:'卷发造型',theme:'固定',sentiment:'顾虑',finding:'买家遇到松脱',reviewKeys:['R2']}]};
    return {analysis:[{productKey:'P1',dimension:'随箱风罩',ownFactId:'kit',ownValue:'仅集风嘴',competitorValue:'随附扩散罩',peerQuote:'含扩散罩',
      scene:'卷发造型',impact:'竞品可用随箱附件扩散送风',finding:'竞品随箱配件覆盖卷发场景',boundary:'没有同条件干发测试',reviewKeys:foreign?['V3']:['V1']}],
      pricing:[{productKey:'P1',dimensions:['随箱风罩'],buyerChoice:'需要扩散罩时低价款已含该配件。只需集风嘴时本品也满足需求。',
        nextCheck:'两款当前套装在扩散风罩固定方式和实物清单上有何差异？'}],missing:[]};
  };
  const report=await analyzeBook(book,{ask:replies(false)});
  const price=report.analysis.find(r=>r.dimension==='折后价');
  assert.equal(price.imageUrl,listing.主图及轮播图[0]);
  assert.match(price.impact,/便宜 70 BRL（Pix 报价）/);
  assert.match(price.finding,/^需要扩散罩时低价款已含该配件。只需集风嘴时本品也满足需求/);
  assert.match(price.boundary,/不能确定差价/);
  assert.equal(price.question,'');
  assert.match(price.researchCheck,/固定方式/);
  assert.match(price.vocEvidence,/认可.*1\/3.*顾虑.*1\/3/);
  assert.doesNotMatch(price.evidence,/outro|Não acompanha/u);
  assert.equal(report.reviewThemes[2].sampleTotal,1);
  await assert.rejects(analyzeBook(book,{ask:replies(true)}),/同一商品/);
});

test('间接型号的报价保留比较范围，刷新时读取对应维度，不增加分析行',async()=>{
  const item=product('204',290,['台式商用套装']);
  const book={project:{...base,name:'手持打蛋器',price:200},sheets:{官网竞品:[item]}};
  const finding='间接参照，台式商用套装面向固定台面的大批量制作';
  const report=await analyzeBook(book,{ask:async()=>({analysis:[{productKey:'P1',dimension:'产品形态',
    peerQuote:'台式商用套装',competitorValue:'台式商用套装',finding,impact:'需在固定台面使用'}],
    pricing:[{productKey:'P1',scopeDimension:'产品形态'}],missing:[]})});
  for (const result of [report,refreshPriceSummaries(book,report)]) {
    assert.equal(result.analysis.length,2);
    const price=result.analysis.find(row=>row.dimension==='折后价');
    assert.ok(price.boundary.includes(finding));
    assert.equal(price.competitorValue,'290 BRL');
  }
});

test('第二步按用户更正的风速比较，竞品原文保留竞品自己的九档',async()=>{
  const book={project:base,sheets:{本品资料:[
    {id:'user',field:'本品资料',value:'两档风速',source:'用户输入',confirmed:true},
    {id:'report',field:'上传报告',value:'九档风速',source:'旧报告',confirmed:true}],
    官网竞品:[product('105',150,['9 velocidades'])]}};
  let attempts=0;
  const compared = await analyzeBook(book,{ask:async prompt=>{
    const input=JSON.parse(prompt.split('输入证据：')[1]);
    assert.equal(input.userSpecifications[0].factId,'user');
    const corrected=++attempts>1;
    return {analysis:[{productKey:'P1',dimension:'风速档数',ownValue:corrected?'两档风速':'九档风速',
      ownFactId:corrected?'user':'report',competitorValue:'九档风速',peerQuote:'9 velocidades',
      finding:'分别对照已确认的风速档位',impact:'可选风档不同'}],missing:[]};
  }});
  const row=compared.analysis.find(item=>item.dimension==='风速档数');
  assert.equal(attempts,2);
  assert.equal(row.ownValue,'两档风速');
  assert.equal(row.peerQuote,'9 velocidades');
});

test('评论观点与原文绑定到单个商品，无法定位的参数引用报错',async()=>{
  const listing=product('105',150,['2 个温档']);
  const comment={...listing,id:'r1',页码:2,评论原文:'O secador é leve.',证据位置:'https://example.com/reviews'};
  const book={project:base,sheets:{官网竞品:[listing],评论原文:[comment]}};
  const reply=quote=>async prompt=>prompt.startsWith('整理买家评论')?
    {themes:[{theme:'重量',sentiment:'认可',finding:'该买家觉得机器轻',reviewKeys:['R1']}]}:
    {analysis:[{productKey:'P1',dimension:'温档',competitorValue:'两档',peerQuote:quote,reviewKeys:['V1'],impact:'具有两种可选温档',finding:'本品档位未知'}],missing:[]};
  const data=await analyzeBook(book,{ask:reply('2 个温档')});
  const temperature = data.analysis.find(row => row.dimension === '温档');
  assert.deepEqual(temperature.reviewThemeIds, []);
  assert.match(temperature.vocEvidence, /尚未采到.*同一维度/);
  assert.doesNotMatch(temperature.evidence, /O secador é leve/);
  assert.equal(temperature.finding, '竞品页面记载「2 个温档」。');
  const stale={...temperature,reviewThemeIds:[data.reviewThemes[0].id],finding:'买家说机器轻',
    evidence:'O secador é leve.',vocEvidence:'买家说机器轻'};
  const refreshed=refreshPriceSummaries(book,{...data,analysis:[stale,...data.analysis.filter(row=>row!==temperature)]});
  for (const row of refreshed.analysis) assert.doesNotMatch(row.evidence+' '+row.finding,/机器轻|O secador é leve/);
  assert.match(refreshed.analysis[0].vocEvidence,/尚未采到/);
  assert.deepEqual(data.reviewThemes[0].reviewIds,['r1']);
  assert.match(data.reviewThemes[0].evidence,/O secador é leve\..*第 2 页/);
  await assert.rejects(analyzeBook(book,{ask:reply('三档')}),/原文/);
});

test('189 BRL 吹风机：先答为什么选本品，再给 52.47 BRL 价差与可证伪的滤网价值假设',async()=>{
  const competitor={...product('3575313331',136.53),匹配依据:'同为手持吹风机整机',标题:'Mondial 2000瓦吹风机 SCN-11 127伏'};
  const facts={id:'own',field:'本品资料',confirmed:true,value:'1600 W，可选 220 V，4 温档、3 风速、无刷电机、可拆滤网、1 个集风嘴'};
  const book={project:base,sheets:{本品资料:[facts],蓝鲸候选:[competitor]}};
  const report=await analyzeBook(book,{ask:async()=>({analysis:[{productKey:'P1',dimension:'功率',
    ownFactId:'own',ownValue:'1600 W',peerQuote:'2000瓦',competitorValue:'2000 W',finding:'输入功率不能证明吹干速度',
    impact:'风量和干发时间缺少同条件实测'}],missing:[],pricing:[{productKey:'P1',dimensions:['功率'],
      buyerChoice:'经常清理进风口的买家可优先考虑本品；只比干发速度时，目前无法判断。',
      hypotheses:[{ownFactId:'own',ownQuote:'可拆滤网',mechanism:'滤网可取下直接清理。',buyerOutcome:'频繁使用时可接触并清理积尘。',
        limit:'未测清洁耗时，不能声称比对手更省时。',sellerQuestion:'本品滤网是否需要工具拆装，有无清洁步骤图？'},
        {ownFactId:'own',ownQuote:'负离子发生器',mechanism:'去静电',buyerOutcome:'降低毛躁'}],
      alternative:'两款电压规格不同，当前配置是否一致仍待核实',nextCheck:'工作台核查 Mondial 是否也有可拆滤网及两款拍下时的付款条件'}]})});
  const price=report.analysis.find(r=>r.dimension==='折后价');
  assert.match(price.finding,/^经常清理进风口的买家可优先考虑本品/);
  assert.match(price.evidence,/可拆滤网.*直接清理.*积尘.*独有性待核实/);
  assert.match(price.finding,/未测清洁耗时/);
  assert.doesNotMatch(price.finding+' '+price.evidence,/。，|。。/u);
  assert.ok(price.finding.length<100);
  assert.doesNotMatch(price.finding,/52\.47|负离子|去静电/);
  assert.match(price.impact,/便宜 52\.47 BRL/);
  assert.match(price.question,/本品滤网是否需要工具/);
  assert.doesNotMatch(price.question,/Mondial|付款/);
  assert.match(price.evidence,/工作台待复核.*Mondial/);
  const stale={...report,analysis:report.analysis.map(r=>r.id===price.id?{...r,finding:'旧版价差说明'}:r)};
  const refreshed=refreshPriceSummaries(book,stale);
  assert.equal(refreshed.analysis.find(r=>r.id===price.id).finding,price.finding);
  assert.equal(stale.analysis.find(r=>r.id===price.id).finding,'旧版价差说明');
});

test('电压同义维度按逐条原话取证，旧比较、回答和价格均保留正反例并排除包装与其他规格',async()=>{
  const listing=product('701',120,['Entrada: 127 V']);
  const comments=['Llegó con la caja aplastada.','Funciona a 127 V en mi casa.',
    'A tensão de entrada não serve na minha casa.','La salida de 12 V no sirve.',
    'Mi otro modelo funciona a 127 V.','Llegó aplastada la caja marcada 127 V.','Me gustó mucho.'];
  const raw=comments.map((text,i)=>({...listing,id:'r'+i,评论原文:text}));
  const book={project:base,sheets:{官网竞品:[listing],评论原文:raw}};
  const report=await analyzeBook(book,{ask:async prompt=>prompt.startsWith('整理买家评论') ? {themes:[
    {dimension:'额定输入电压',theme:'家用',sentiment:'认可',finding:'买家在家使用',reviewKeys:['R1','R2']},
    {dimension:'输入电压',theme:'不适配',sentiment:'顾虑',finding:'电压不适配',reviewKeys:['R3']},
    {dimension:'输入电压',theme:'供电',sentiment:'顾虑',finding:'输出 12 V',reviewKeys:['R4','R5','R6']},
    {dimension:'输入电压',theme:'满意',sentiment:'认可',finding:'买家喜欢这款',reviewKeys:['R7']},
  ]} : {analysis:[{productKey:'P1',dimension:'输入电压',peerQuote:'Entrada: 127 V',competitorValue:'127 V',
    impact:'兼容性',finding:'包装压扁',reviewKeys:['V1','V2','V3','V4'],
    reviewEvidence:[{key:'V1',quote:'en mi casa.'},{key:'V4',quote:'Me gustó mucho.'}]}],missing:[]}});
  const row=report.analysis.find(r=>r.dimension==='输入电压');
  function check(rows) {
    for (const r of rows) {
      assert.deepEqual(r.reviewThemeIds,report.reviewThemes.slice(0,2).map(t=>t.id));
      assert.match(r.evidence,/Funciona a 127 V/);
      assert.match(r.evidence,/tensão de entrada/);
      assert.match(r.vocEvidence,/认可.*1\/7.*顾虑.*1\/7/);
      assert.doesNotMatch([r.finding,r.evidence,r.vocEvidence].join(' '),/Me gustó mucho|aplastada|salida|otro modelo|包装压扁/);
    }
  }
  check(report.analysis);
  const stale={...row,reviewThemeIds:[],reviewEvidence:undefined,vocEvidence:'尚未采到',evidence:'竞品：Entrada: 127 V',
    questionId:'q1',question:'本品电压？'};
  const saved=[stale,report.analysis.find(r=>r.dimension==='折后价')];
  const previous={...book,sheets:{...book.sheets,评论原文:[...raw,...report.reviewThemes],竞品分析:saved}};
  check(refreshPriceSummaries(previous,{analysis:saved}).analysis);
  check(await reviseAnswered(previous,{q1:'220 V'},async()=>({updates:[{id:row.id,ownValue:'220 V',
    impact:'核对家用供电',finding:'输入电压不同'}]})));
});

test('烘焙模具的西语和葡语体验可凭比较模型定位原句，伪引和异属性的句子无法成为买家证据',async()=>{
  const listing=product('702',100,['Superficie especial']);
  const comments=['Salió entero sin dejar migas.','O desenho ficou preso no fundo.','Llegó en una caja aplastada.'];
  const book={project:{...base,name:'烘焙模具'},sheets:{官网竞品:[listing],
    评论原文:comments.map((text,i)=>({...listing,id:'r'+i,评论原文:text}))}};
  const report=await analyzeBook(book,{ask:async prompt=>prompt.startsWith('整理买家评论') ?
    {themes:comments.map((_,i)=>({dimension:'取出成品',theme:['完整取出','花纹粘底','到货'][i],finding:'成品取出后的状态',
      sentiment:i===0?'认可':'顾虑',reviewKeys:['R'+(i+1)]}))} :
    {analysis:[{productKey:'P1',dimension:'脱模体验',peerQuote:'Superficie especial',competitorValue:'特殊表面',
      impact:'成品完整性',finding:'模具表面影响脱模',reviewKeys:['V1','V2','V3'],reviewEvidence:[
        {key:'V1',quote:'Salió entero sin dejar migas.'},{key:'V2',quote:'O desenho ficou preso no fundo.'},
        {key:'V3',quote:'Llegó en una caja aplastada.'},{key:'V3',quote:'No pude sacar el pastel.'}]}],missing:[]}});
  for (const row of report.analysis) {
    assert.deepEqual(row.reviewThemeIds,report.reviewThemes.slice(0,2).map(t=>t.id));
    assert.match(row.evidence,/sin dejar migas/);
    assert.match(row.evidence,/preso no fundo/);
    assert.doesNotMatch(row.evidence,/aplastada/);
  }
  const stored={...book,sheets:{...book.sheets,评论原文:[...book.sheets.评论原文,...report.reviewThemes]}};
  const refreshed=refreshPriceSummaries(stored,{analysis:report.analysis});
  assert.deepEqual(refreshed.analysis,report.analysis);
  const changed={...report.analysis.find(r=>r.dimension==='脱模体验'),dimension:'手柄握感'};
  assert.deepEqual(refreshPriceSummaries(stored,{analysis:[changed]}).analysis[0].reviewThemeIds,[]);
});
