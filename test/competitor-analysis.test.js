import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBook, refreshPriceSummaries, reviseAnswered } from '../skills/competitor-analysis/scripts/analyze.js';
import { peerValueMatches } from '../lib/listing-specifications.js';

const base={name:'吹风机',batch:'run',currency:'BRL',market:'BR',price:189,categoryId:'MLB5412',categoryName:'吹风机'};
const product=(id,amount,specs)=>({batch:'run',商品ID:'MLB'+id,标题:'型号 '+id,链接:'https://produto.mercadolivre.com.br/MLB-'+id+'-secador',
  价格:amount,币种:'BRL',价格核对状态:'已核实',商品参数:specs});
const need=(scene,requirement,quote,productKey='P1')=>({key:productKey,scene,need:requirement,sources:[{productKey,quote}]});

test('美国站的连字符英寸与英文小时单位可核对中文数值',()=>{
  assert.ok(peerValueMatches('随附 37.5 英寸三脚架','included 37.5-inch tripod','三脚架高度','en-US'));
  assert.ok(peerValueMatches('最长连续工作 12 小时','up to 12 hours of continuous operation','电池续航','en-US'));
  assert.equal(peerValueMatches('最长连续工作 24 小时','up to 12 hours of continuous operation','电池续航','en-US'),false);
});

test('高低价与带外核价证据按维度比较，跨币种和无参数保留，问题关联本项并用确认答案更新',async()=>{
  const cheap={...product('101',130,['2 个温档']),折后价:98};
  const high={...product('102',null,['附扩散风罩']),折后价:248};
  const foreign={...product('103',35,['2 个温档']),币种:'USD'};
  const outside={...product('104',87),匹配依据:'相同用途的整机型号',价格依据:'R$ 87 no Pix',状态:'排除'};
  const unrelated={...outside,商品ID:'MLB999'};
  const titleOnly={...product('106',85),标题:'吹风机',价格依据:'R$ 85',状态:'排除'};
  const book={project:{...base,localName:'吹风机'},sheets:{本品资料:[{id:'f1',field:'温档',value:'4 个温档',confirmed:true}],
    官网竞品:[cheap,high,foreign],蓝鲸候选:[{...high,价格:99,匹配依据:'同类整机'}],采集进度:[{source:'bluewhale',kind:'page',batch:'run',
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
    const key=products.find(p=>p.title===high.标题).key;
    return {needs:analysis.map(r=>need(r.dimension==='配件'?'卷发造型':'按温档吹干头发',r.impact,r.peerQuote,r.productKey)),
      unresolved:products.filter(p=>p.extracts.length<=1).map(p=>({productKey:p.key,reason:'需要该型号用途说明'})),
      analysis:analysis.map(r=>({...r,sceneKey:r.productKey})),missing:[{productKey:key,sceneKey:key,dimension:'配件',field:'随箱风罩',
        supplierQuestion:'当前规格随附扩散风罩吗？',decisionImpact:'决定卷发买家是否需要另外购买风罩。'}]};
  }});
  assert.equal(seeds.length,4);
  assert.ok(seeds.every(p=>!Object.hasOwn(p,'price')));
  assert.deepEqual(analyzed.analysis.map(r=>r.dimension).sort(),['温档','温档','配件']);
  assert.deepEqual(analyzed.unresolved.map(g=>[g.competitor,g.reason]),[[outside.标题,'需要该型号用途说明']]);
  const comparison=analyzed.analysis.find(r=>r.dimension==='配件');
  assert.match(comparison.finding,/^该竞品 /);
  assert.equal(comparison.questionId,analyzed.missing[0].id);
  assert.match(comparison.evidence,/附扩散风罩/);
  assert.equal(comparison.price,248);
  assert.equal(comparison.priceBand,'高价');
  assert.ok(analyzed.analysis.find(r=>r.priceBand==='跨币种').finding);
  const [updated]=await reviseAnswered({...book,sheets:{...book.sheets,竞品分析:analyzed.analysis}},
    {[comparison.questionId]:'只带集风嘴'},async()=>({updates:[{id:comparison.id,ownValue:'仅集风嘴',impact:'没有随附扩散风罩',finding:'高价款多一种随箱配件'}]}));
  assert.equal(updated.id,comparison.id);assert.equal(updated.question,'');assert.match(updated.evidence,/只带集风嘴/);
});

test('随箱风罩比较引用同商品正反场景和已采样本数，不把定价当性能结论，并保留实际商品图',async()=>{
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
    return {needs:[need('卷发造型','扩散送风','含扩散罩')],analysis:[{productKey:'P1',sceneKey:'P1',dimension:'随箱风罩',ownFactId:'kit',ownValue:'仅集风嘴',competitorValue:'随附扩散罩',peerQuote:'含扩散罩',
      scene:'卷发造型',impact:'竞品可用随箱附件扩散送风',finding:'竞品随箱配件覆盖卷发场景',boundary:'没有同条件干发测试',reviewKeys:foreign?['V3']:['V1']}],
      missing:[]};
  };
  const report=await analyzeBook(book,{ask:replies(false)});
  assert.equal(report.analysis.length,1);
  const [attachment]=report.analysis;
  assert.equal(attachment.imageUrl,listing.主图及轮播图[0]);
  assert.match(attachment.finding,/卷发场景/);
  assert.match(attachment.vocEvidence,/认可.*1\/3.*顾虑.*1\/3/);
  assert.doesNotMatch(attachment.evidence,/outro|Não acompanha/u);
  assert.equal(report.reviewThemes[2].sampleTotal,1);
  await assert.rejects(analyzeBook(book,{ask:replies(true)}),/同一商品/);
});

test('间接型号的报价保留比较范围，刷新时读取对应维度，不增加分析行',async()=>{
  const item=product('204',290,['台式商用套装']);
  const book={project:{...base,name:'手持打蛋器',price:200},sheets:{官网竞品:[item]}};
  const finding='间接参照，台式商用套装面向固定台面的大批量制作';
  const report=await analyzeBook(book,{ask:async()=>({needs:[need('固定台面制作','批量搅打','台式商用套装')],analysis:[{productKey:'P1',sceneKey:'P1',dimension:'产品形态',
    peerQuote:'台式商用套装',competitorValue:'台式商用套装',finding,impact:'需在固定台面使用'}],
    missing:[]})});
  const historical={kind:'comparison',dimension:'折后价',competitorValue:'290 BRL'};
  for (const result of [report,refreshPriceSummaries(book,{...report,analysis:[...report.analysis,historical]})]) {
    assert.equal(result.analysis.length,1);
    assert.equal(result.analysis[0].finding,finding);
    assert.equal(result.analysis[0].price,290);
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
    return {needs:[need('分档吹风','调节风力','9 velocidades')],analysis:[{productKey:'P1',sceneKey:'P1',dimension:'风速档数',ownValue:corrected?'两档风速':'九档风速',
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
    {needs:[need('吹干头发','选择温档','2 个温档')],analysis:[{productKey:'P1',sceneKey:'P1',dimension:'温档',competitorValue:'两档',peerQuote:quote,reviewKeys:['V1'],impact:'具有两种可选温档',finding:'本品档位未知'}],missing:[]};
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

test('报价及笼统的性能标签触发重新提取，只保存与卷发造型有关的配置',async()=>{
  const listing=product('501',120,['附扩散罩']);
  const book={project:base,sheets:{官网竞品:[listing]}};
  for (const rejected of ['价格','折后价','到手价','价格与性能','性价比','性能']) {
    let attempts=0;
    const report=await analyzeBook(book,{ask:async()=>({
      needs:[need('吹干卷发','扩散送风','附扩散罩')],
      analysis:[{productKey:'P1',sceneKey:'P1',dimension:++attempts===1?rejected:'随箱风罩',
        competitorValue:'附扩散罩',peerQuote:'附扩散罩',impact:'可用随箱风罩送风',finding:'竞品附扩散罩，本品待核实'}],
      missing:[]})});
    assert.equal(attempts,2);
    assert.deepEqual(report.analysis.map(row=>row.dimension),['随箱风罩']);
  }
});

test('只有类目标题、报价或报价 ID 的样本须记录场景证据缺口',async()=>{
  for (const quote of ['吹风机','R$ 129,90 no Pix','报价 ID：MLB12345']) {
    const listing={...product('555',130),标题:quote};
    const book={project:base,sheets:{官网竞品:[listing]}};
    let attempts=0;
    const report=await analyzeBook(book,{ask:async()=>++attempts===1 ? {
      needs:[need('吹干长发','快速吹干',quote)],analysis:[],missing:[]
    } : {needs:[],analysis:[],missing:[],unresolved:[{productKey:'P1',reason:'缺少当前型号的使用或测试条件'}]}});
    assert.equal(attempts,2);
    assert.deepEqual(report.analysis,[]);
    assert.equal(report.unresolved[0].competitor,quote);
  }
});

test('电压同义维度按逐条原话取证，刷新与补答保留正反例并排除包装与其他规格',async()=>{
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
  ]} : {needs:[need('在家接电','匹配家里插座','Entrada: 127 V')],analysis:[{productKey:'P1',sceneKey:'P1',dimension:'输入电压',peerQuote:'Entrada: 127 V',competitorValue:'127 V',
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
  const historicalPrice={...row,dimension:'折后价',id:'historical-row'};
  const saved=[stale,historicalPrice];
  const previous={...book,sheets:{...book.sheets,评论原文:[...raw,...report.reviewThemes],竞品分析:saved}};
  const refreshed=refreshPriceSummaries(previous,{analysis:saved}).analysis;
  const revised=await reviseAnswered(previous,{q1:'220 V'},async()=>({updates:[{id:row.id,ownValue:'220 V',
    impact:'核对家用供电',finding:'输入电压不同'}]}));
  for(const result of [refreshed,revised]){
    const current=result.filter(r=>!r.superseded);
    check(current);
    assert.deepEqual(current.map(r=>r.dimension),['输入电压']);
  }
});

test('烘焙模具的西语和葡语体验可凭比较模型定位原句，伪引和异属性的句子无法成为买家证据',async()=>{
  const listing=product('702',100,['Superficie especial']);
  const comments=['Salió entero sin dejar migas.','O desenho ficou preso no fundo.','Llegó en una caja aplastada.'];
  const book={project:{...base,name:'烘焙模具'},sheets:{官网竞品:[listing],
    评论原文:comments.map((text,i)=>({...listing,id:'r'+i,评论原文:text}))}};
  const report=await analyzeBook(book,{ask:async prompt=>prompt.startsWith('整理买家评论') ?
    {themes:comments.map((_,i)=>({dimension:'取出成品',theme:['完整取出','花纹粘底','到货'][i],finding:'成品取出后的状态',
      sentiment:i===0?'认可':'顾虑',reviewKeys:['R'+(i+1)]}))} :
    {needs:[need('烘焙后取出成品','保留花纹','Superficie especial')],analysis:[{productKey:'P1',sceneKey:'P1',dimension:'脱模体验',peerQuote:'Superficie especial',competitorValue:'特殊表面',
      impact:'成品完整性',finding:'模具表面影响脱模',reviewKeys:['V1','V2'],reviewEvidence:[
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

test('手持和支架按不同需要比较同一部件，供应商问题指明用法和出光口',async()=>{
  const listing=product('901',150,['手持测距时，前端测距用激光孔打出激光点。','装在三脚架上固定测量时，侧面的水平线出光口投线。']);
  const book={project:{...base,name:'激光测量仪'},sheets:{官网竞品:[listing]}};
  const scenes=['手持点测墙面','装在三脚架上固定投线'];
  const questions=['手持点测时，测距用的激光从机身哪一面射出？','装在三脚架上时，投水平线的出光口朝哪个方向？'];
  const needs=scenes.map((scene,i)=>({...need(scene,['正对测量目标','固定后避开遮挡'][i],listing.商品参数[i]),key:'N'+i}));
  const reply={needs,analysis:needs.map((n,i)=>({productKey:'P1',sceneKey:n.key,dimension:'出光位置',
    peerQuote:listing.商品参数[i],competitorValue:i?'侧面':'前端',impact:'决定目标如何对准',finding:'本品的对应出光面待确认'})),
    missing:[{productKey:'P1',sceneKey:'N0',dimension:'出光位置',field:'出光位置',supplierQuestion:'激光出口在哪里？',decisionImpact:'核对位置'},
      ...questions.map((question,i)=>({productKey:'P1',sceneKey:'N'+i,dimension:'出光位置',field:'出光位置',
        supplierQuestion:i ? question : '请问这个型号的本品'+question,decisionImpact:i?'决定固定后哪边须避开遮挡':'决定手持时机身哪面朝向墙面'}))]};
  let calls=0;
  const result=await analyzeBook(book,{ask:async()=>++calls===1 ? {analysis:reply.analysis,missing:reply.missing} : reply});
  assert.equal(calls,2);
  assert.deepEqual(result.missing.map(r=>r.supplierQuestion),questions);
  assert.equal(new Set(result.missing.map(r=>r.id)).size,2);
  const rows=result.analysis.filter(r=>r.dimension==='出光位置');
  assert.deepEqual(rows.map(r=>r.scene),scenes);
  assert.equal(new Set(rows.map(r=>r.id)).size,2);
  for(const row of rows) {
    assert.ok(row.sceneEvidence[0].quote.includes(row.competitorValue));
    assert.ok(result.missing.some(q=>q.id===row.questionId && q.scene===row.scene));
  }
  await assert.rejects(analyzeBook(book,{ask:async()=>({...reply,analysis:[]})}),/缺少已核实场景的比较行/);
  await assert.rejects(analyzeBook(book,{ask:async()=>({...reply,needs:[{...needs[0],sources:[{productKey:'P1',quote:'伪造的场景'}]}]})}),/原句/);
});

test('折叠后搬上楼的滑板车按搬运任务比较，不把目录里的轮径列为要问的参数',async()=>{
  const listing=product('902',120,['可折叠搬上楼，轮径 8 英寸']);
  const book={project:{...base,name:'折叠滑板车'},sheets:{官网竞品:[listing]}};
  const needs=[need('通勤后搬上楼','折叠后能否单手搬运','可折叠搬上楼')];
  let calls=0;
  const result=await analyzeBook(book,{ask:async()=>{
    const wrong=++calls===1,dimension=wrong?'轮径':'折叠搬运';
    return {needs,analysis:[{productKey:'P1',sceneKey:'P1',dimension,peerQuote:wrong?'轮径 8 英寸':'可折叠搬上楼',
      competitorValue:wrong?'8 英寸':'可折叠',impact:'影响搬运',finding:'折叠后可搬上楼'}],
      missing:['轮子直径有多大？','折叠后提起整车有多重（公斤）？'].map(supplierQuestion=>({productKey:'P1',sceneKey:'P1',dimension,field:'折叠后搬运重量',
        supplierQuestion,decisionImpact:'决定能否提着整车上楼'}))};
  }});
  assert.equal(calls,2);
  assert.deepEqual(result.missing.map(r=>r.supplierQuestion),['折叠后提起整车有多重（公斤）？']);
  assert.ok(result.analysis.every(r=>r.dimension!=='轮径'));
});

test('长详情末段的真实场景经过逐段摘句进入比较，供应商的答案携带原问题',async()=>{
  const last='The tripod holds the meter while measuring a wall.';
  const listing=product('903',155,['其他文字。'.repeat(3600)+last]);
  const reply={id:'own',field:'固定方式',supplierQuestion:'这款测量仪能装在三脚架上测墙面吗？',value:'可以',confirmed:true};
  const book={project:{...base,name:'测量仪'},sheets:{本品资料:[reply],官网竞品:[listing]}};
  let chunks=0;
  const result=await analyzeBook(book,{ask:async prompt=>{
    if(prompt.startsWith('为同场景比较摘取证据')) {
      chunks++;
      const packet=JSON.parse(prompt.split('\n').at(-1));
      return {quotes:packet.sections.some(s=>s.includes(last))?[last,'伪造的引文']:[]};
    }
    const input=JSON.parse(prompt.split('输入证据：').at(-1));
    assert.ok(!prompt.includes('伪造的引文'));
    assert.deepEqual([input.facts[0].supplierQuestion,input.facts[0].value],[reply.supplierQuestion,'可以']);
    return {needs:[need('支架固定测量墙面','保持测距仪位置',last)],analysis:[{productKey:'P1',sceneKey:'P1',dimension:'支架固定',
      ownFactId:'own',ownValue:'可装支架',competitorValue:'支持支架',peerQuote:last,impact:'固定位置后测量',finding:'两款均可固定测量'}],missing:[]};
  }});
  assert.ok(chunks>1);
  assert.equal(result.analysis.find(row=>row.dimension==='支架固定').sceneEvidence[0].quote,last);
});

test('支架可安装不代表随箱附带，同场景的不同问题逐次回填后保留每个答案',async()=>{
  const quote='Compatible con un trípode de rosca inferior. No se incluye trípode.';
  const listing=product('904',165,[quote]);
  const book={project:{...base,name:'激光仪'},sheets:{官网竞品:[listing],本品资料:[]}};
  const dimension='三脚架安装';
  const prompts=['底部用什么螺口连接三脚架？','包装里附带三脚架吗？'];
  let attempts=0;
  const report=await analyzeBook(book,{ask:async()=>({needs:[need('固定在三脚架上投线','免手扶安装',quote)],
    analysis:[{productKey:'P1',sceneKey:'P1',dimension,peerExtract:2,peerQuote:'',
      competitorValue:++attempts===1 ? '附带三脚架' : '可连接三脚架；不附带三脚架',impact:'需要另配支架',finding:'本品待确认'}],
    missing:prompts.map((q,i)=>({productKey:'P1',sceneKey:'P1',dimension,field:i?'装箱清单':'底部螺口',
      supplierQuestion:'这款激光仪'+q,decisionImpact:i?'决定是否要单买三脚架':'决定现有三脚架能否固定'}))})});
  assert.equal(attempts,2);
  assert.deepEqual(report.missing.map(q=>q.supplierQuestion),prompts);
  const [q1,q2]=report.missing;
  const comparison=report.analysis.find(r=>r.dimension===dimension);
  assert.equal(comparison.peerQuote,quote);
  assert.deepEqual(comparison.questionIds,[q1.id,q2.id]);
  const update=async (facts,baseRow,changes,expected)=>reviseAnswered({...book,sheets:{...book.sheets,本品资料:facts,竞品分析:[baseRow]}},changes,async prompt=>{
    const [input]=JSON.parse(prompt.slice(prompt.indexOf('[{"id":')));
    assert.deepEqual(input.replies.map(q=>q.answer),expected);
    return {updates:[{id:input.id,ownValue:expected.filter(Boolean).join('，'),impact:'能否固定',finding:'已核对收到的回复'}]};
  });
  const [first]=await update(report.missing,comparison,{[q1.id]:'1/4 英寸'},['1/4 英寸','']);
  assert.equal(first.question,q2.supplierQuestion);
  const [second]=await update([{...q1,confirmed:true,value:'1/4 英寸'},q2],first,{[q2.id]:'不附带'},['1/4 英寸','不附带']);
  assert.deepEqual(second.ownFactIds,[q1.id,q2.id]);
  assert.equal(second.question,'');
});
