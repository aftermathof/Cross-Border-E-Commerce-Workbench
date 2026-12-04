import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { askCodex } from '../../../lib/codex-model.js';
import { productIdentity } from '../../../lib/library-research.js';
import { listingFacts, peerValueFromQuote, peerValueMatches, userSpecifications, verifySpecifications } from '../../../lib/listing-specifications.js';
import { analyzeReviews, planReviewBatches } from '../../review-analysis/scripts/themes.js';
import { rejectedBlueIds } from '../../../public/js/blue-selection.js';
import { indexReviews, themeReviews, reviewCitations, citedThemes } from './review-evidence.js';

const clean = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const normalize = value => clean(value).normalize('NFKC').toLowerCase();
const clause = value => clean(value).replace(/[。！？；：，、;,:!?\s]+$/gu,'');
const sentences = (...values) => [...new Set(values.map(clause).filter(Boolean))].join('。').replace(/([。！？])[，。]+/gu,'$1')+'。';
const firstSentence = value => clause(clean(value).match(/^[^。！？]+/u)?.[0]);
const digest = (...keys) => createHash('sha256').update(JSON.stringify(keys)).digest('hex').slice(0,24);
const words = value => Array.isArray(value) ? value.map(clean).filter(Boolean).join('；') : clean(value);
const file = name => readFile(new URL('../'+name,import.meta.url),'utf8');
const assert = (condition, message) => { if (!condition) throw Error('竞品分析：'+message); };
const chunks = (items,size) => Array.from({length:Math.ceil(items.length/size)},(_,i)=>items.slice(i*size,(i+1)*size));

function batchRows(book, sheet) {
  const marks = book.sheets['采集进度'] || [];
  return (book.sheets[sheet] || []).filter(r => r.batch === book.project.batch &&
    (!r.collector || (r.attempt || '') === (marks.find(m=>m.id===book.project.batch+'-'+r.collector)?.attempt || '')));
}

export async function reviewProgress(book) {
  const {reviewCount,batches}=await planReviewBatches(batchRows(book,'评论原文'),book.project.batch,batchRows(book,'采集进度'));
  const firstPending=batches.findIndex(batch=>!batch.previous);
  return {reviewCount,total:batches.length,saved:batches.filter(batch=>batch.previous).length,
    next:firstPending<0 ? null : firstPending+1};
}

function pricedObservations(book) {
  const output=[];
  const attempt=batchRows(book,'采集进度').find(r=>r.id===book.project.batch+'-bluewhale')?.attempt || '';
  for (const mark of batchRows(book,'采集进度')) {
    if (mark.kind!=='page' || mark.source!=='bluewhale' || (mark.attempt || '')!==attempt) continue;
    const coverage=typeof mark.coverage==='string' ? JSON.parse(mark.coverage || '{}') : mark.coverage;
    if (!coverage || coverage.scope?.categoryId!==book.project.categoryId) continue;
    for (const row of coverage.核价记录 || []) {
      if (row.状态!=='排除' || !row.价格依据 || !row.标题 || !row.折后价 || row.币种!==book.project.currency) continue;
      if (!clean(row.匹配依据)) continue;
      const identity=productIdentity('mercado',row.链接);
      if (!identity || identity!=='mercado:offer:'+row.商品ID) continue;
      output.push({...row,平台:'美客多',商品身份:identity,价格核对状态:'已核实',来源:'同类目商品页核价记录（带外对照）'});
    }
  }
  return output;
}

function productCards(book) {
  const byKey=new Map();
  const project=book.project;
  // Start with the least detailed observations and let the actual listing update them.
  const rejected = rejectedBlueIds(book);
  const extraPrices = project.sampleLimit ? [] : pricedObservations(book).filter(r=>!rejected.has(r.商品ID));
  const approvedBlue = batchRows(book,'蓝鲸候选').filter(r => clean(r.匹配依据) && !rejected.has(r.商品ID));
  for(const row of [...extraPrices,...approvedBlue,...batchRows(book,'官网竞品')]) {
    const key=row.商品身份 || productIdentity(row.平台==='Amazon'?'amazon':'bluewhale',row.链接,row.商品ID || row.ASIN) || row.id;
    if (!key) continue;
    const previous=byKey.get(key) || {};
    byKey.set(key,{...previous,...Object.fromEntries(Object.entries(row).filter(([,v])=>v!=null && v!==''))});
  }
  return [...byKey].map(([key,r],index)=>{
    const price=Number(r.折后价);
    const verified=r.价格核对状态==='已核实' && Number.isFinite(price) && price>0;
    const currency=clean(r.币种);
    const fragment=clean(r.价格依据).replace(/\s*([,.])\s*/gu,'$1');
    const localAmount=Number.isFinite(price)?price.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}):'';
    const afterPrice=localAmount && fragment.includes(localAmount)?fragment.split(localAmount)[1]:'';
    const payment=afterPrice && /^\s*(?:\d+%\s*OFF\s*)?(?:no|por|via|com)\s+Pix\b/iu.test(afterPrice)?'Pix 报价':'';
    const priceBand=!verified || !currency ? '价格待核实' : currency!==project.currency ? '跨币种'
      : price>project.price ? '高价' : price<project.price ? '低价' : '同价';
    const selected=words(r.所选规格);
    const extracts=[r.标题,selected && '所选规格：'+selected,r.报价ID && '报价 ID：'+r.报价ID,r.商品参数,r.功能,r.用途,r.页面要点,r.详细描述].map(words).filter(Boolean);
    const pictures=[...[r.主图及轮播图].flat(),r.主图,r.imageUrl,r.图片链接].filter(v=>typeof v==='string');
    const imageUrl=pictures.find(url=>{
      try {const u=new URL(url);return u.protocol==='https:' && /(?:^|\.)(?:mlstatic\.com|media-amazon\.com|ssl-images-amazon\.com|images-amazon\.com)$/iu.test(u.hostname);}catch{return false;}
    }) || '';
    return {key:'P'+(index+1),identity:key,productId:r.商品ID || r.ASIN || '',title:r.标题 || r.商品名称 || '竞品',
      source:r.链接 || r.证据位置 || r.蓝鲸页面 || '',origin:r.来源 || r.平台 || '蓝鲸候选',
      platform:r.平台 || (key.startsWith('amazon:')?'Amazon':'美客多'),imageUrl,matchReason:clean(r.匹配依据),
      price:verified?price:null,currency,priceBand,payment,extracts,selectedVariants:r.所选规格 || [],offerId:r.报价ID || ''};
  });
}

function baseRow(book,card,dimension) {
  return {id:book.project.batch+'/compare/'+digest(card.identity,normalize(dimension)),kind:'comparison',batch:book.project.batch,
    dimension,competitor:card.title,productId:card.productId,price:card.price,currency:card.currency,questionId:'',
    productIdentity:card.identity,platform:card.platform,...(card.imageUrl ? {imageUrl:card.imageUrl} : {}),priceBand:card.priceBand,链接:card.source};
}

// Model-local product aliases are routing keys and do not belong in the reading copy.
export function cleanComparisonLabels(book, result) {
  const cards = new Map(productCards(book).map(c=>[c.key,c]));
  const readable = (value, ownTitle) => typeof value!=='string' ? value :
    value.replace(/(?<![A-Za-z0-9_])P[1-9]\d*(?![A-Za-z0-9_])/gu,(key)=>{
      const card=cards.get(key);
      return card ? card.title===ownTitle ? '该竞品' : card.title : key;
    });
  const change=(row,fields)=>({...row,...Object.fromEntries(fields.filter(f=>typeof row[f]==='string')
    .map(f=>[f,readable(row[f],row.competitor)]))});
  return {...result,analysis:(result.analysis || []).map(r=>{
    const output=change(r,['dimension','ownValue','competitorValue','finding','impact','question','scene','boundary','vocEvidence','researchCheck']);
    if(r.researchCheck && r.evidence?.endsWith('工作台待复核：'+r.researchCheck)) {
      output.evidence=r.evidence.slice(0,-r.researchCheck.length)+output.researchCheck;
    }
    return output;
  }),
    missing:(result.missing || []).map(r=>change(r,['field','evidence']))};
}

const missingReview = '尚未采到同一商品、同一维度的买家原话。';

function themeSummary(themes) {
  if (!themes.length) return '';
  return themes.map(t=>t.sentiment+'（'+[t.sampleCount,t.sampleTotal].filter(Number.isInteger).join('/')+' 条已采评论）：'+t.excerpt).join('；');
}

function evidenceText(row, fact, citations) {
  const examples=[...Map.groupBy(citations,q=>q.themeId).values()].map(group=>group[0]);
  return [fact && '本品：'+[fact.field,fact.source].filter(Boolean).join(' · '),'竞品：'+(row.peerQuote || '页面未披露'),row.链接,
    ...examples.map(q=>[q.quote,q.source].filter(Boolean).join(' '))].filter(Boolean).join(' · ');
}

function recheckStoredComparison(row, themes, book, originals, cards, disputed) {
  if (row.kind!=='comparison' || row.dimension==='折后价' || row.superseded) return row;
  const candidates=row.productIdentity ? [] : cards.filter(c=>c.productId===row.productId && c.title===row.competitor);
  const identity=row.productIdentity || (candidates.length===1 && candidates[0].identity);
  const locale=row.platform==='Amazon' ? 'en-US' : book.project.market;
  const wrongValue=row.peerQuote && !peerValueMatches(clean(row.competitorValue),row.peerQuote,row.dimension,locale);
  const citations=reviewCitations(themes,originals,identity,row.dimension,row.reviewEvidence || []);
  const relevant=citedThemes(themes,citations), ids=relevant.map(t=>t.id);
  const prior=row.reviewThemeIds || [];
  const unlinked=!prior.length && clean(row.vocEvidence) && !row.vocEvidence.includes('尚未采到');
  if (!wrongValue && !unlinked && prior.length===ids.length && prior.every((id,i)=>id===ids[i]) &&
      JSON.stringify(citations)===JSON.stringify(row.reviewEvidence || [])) return row;
  const fact=(book.sheets['本品资料'] || []).find(f=>f.id===row.ownFactId);
  const rejected=wrongValue || unlinked || prior.some(id=>!ids.includes(id)) || (row.reviewEvidence || []).some(q=>
    !citations.some(c=>c.themeId===q.themeId && c.reviewId===q.reviewId && c.quote===q.quote)) ||
    prior.some(id=>!row.reviewEvidence && themes.find(t=>t.id===id)?.excerpt!==citations.find(q=>q.themeId===id)?.quote);
  const confirmed=row.evidence?.match(/ · 用户确认：[^\n]*$/u)?.[0] || '';
  if (rejected) disputed.add(identity);
  return {...row,...(wrongValue ? {competitorValue:peerValueFromQuote(row.peerQuote,row.dimension,locale)} : {}),...(rejected ? {scene:'',impact:'实际使用效果待核实',
    finding:row.peerQuote ? '竞品页面记载「'+row.peerQuote+'」。' : '竞品页面未披露该项。',
    boundary:'按该商品该维度的资料重新核对判断。'} : {}),vocEvidence:themeSummary(relevant) || missingReview,
    reviewThemeIds:ids,reviewEvidence:citations,evidence:evidenceText(row,fact,citations)+confirmed};
}

function priceRow(book,c,comparisons,themes,pricing={}) {
  const {price,currency}=book.project, comparable=['高价','低价','同价'].includes(c.priceBand);
  const delta=comparable ? Math.round(Math.abs(c.price-price)*100)/100 : null;
  const difference=comparable ? (delta ? '该竞品比本品'+(c.price>price?'贵 ':'便宜 ')+delta+' '+currency : '两款已记录的折后价相同')
    : c.priceBand==='跨币种' ? '币种不同，保留原币报价' : '官网当前折后价待核实';
  const preferred=Array.isArray(pricing.dimensions)?pricing.dimensions:[];
  const score=r=>(r.peerQuote && r.ownFactId ? 10:0)+(preferred.includes(r.dimension)?4:0)+(r.reviewThemeIds?.length?2:0)+(r.peerQuote?1:0);
  const useful=comparisons.filter(r=>r.peerQuote || r.ownFactId).sort((a,b)=>score(b)-score(a));
  const top=useful.slice(0,2);
  const ownFacts=(book.sheets['本品资料'] || []).filter(r=>r.confirmed!==false && clean(r.value));
  const hypotheses=(Array.isArray(pricing.hypotheses)?pricing.hypotheses:[]).flatMap(h=>{
    const fact=ownFacts.find(r=>r.id===h.ownFactId);
    const ownQuote=clean(h.ownQuote),peerQuote=clean(h.peerQuote);
    if (!fact || !ownQuote || !normalize(fact.value).includes(normalize(ownQuote)) ||
        !clean(h.mechanism) || !clean(h.buyerOutcome) ||
        (peerQuote && !c.extracts.some(s=>normalize(s).includes(normalize(peerQuote))))) return [];
    return [{ownFactId:fact.id,ownQuote,peerQuote,mechanism:clean(h.mechanism),buyerOutcome:clean(h.buyerOutcome),
      limit:clean(h.limit),sellerQuestion:clean(h.sellerQuestion)}];
  }).slice(0,2);
  const bothKnown=top.some(r=>r.ownFactId && r.peerQuote && !/未知|未披露|未提供|未核实|待核实/u.test(r.ownValue+' '+r.competitorValue));
  const buyerValue=top.map(r=>[r.scene,r.impact].filter(Boolean).join(' · '));
  const supported=bothKnown && (hypotheses.length || top.some(r=>preferred.includes(r.dimension)));
  const decision=supported && !/^(?:价格|价差|该?竞品比|本品比).{0,12}(?:贵|便宜|低|高|BRL|MXN)/iu.test(clean(pricing.buyerChoice)) ?
    clean(pricing.buyerChoice) : '';
  const comparableFeature=top.find(r=>r.ownFactId && r.peerQuote);
  const firstChoice=decision || (hypotheses.length ? '看重'+hypotheses[0].buyerOutcome+'的买家，可优先核对本品的「'+hypotheses[0].ownQuote+'」'
    : comparableFeature ? comparableFeature.finding
    : c.priceBand==='低价'?'现有资料尚不足以判断哪类买家值得为本品多付，先核实两款对应的销售配置。':
      '两款能否替代使用仍待核实，先核对购买任务和对应的销售配置。');
  const alternatives=clean(pricing.alternative) || (c.payment?'需区分支付优惠与产品配置差异':'需核对同一销售规格、随附配件和付款条件');
  const scopeRow=comparisons.find(row=>row.dimension===pricing.scopeDimension);
  const scopeNote=scopeRow?.finding || (!comparisons.length || pricing.scopeDimension==='' ? '替代关系待核实，当前报价只作参考' : '');
  const priceBoundary=comparable && delta ? '现有证据不能确定差价来自哪一项，'+alternatives : c.priceBand==='跨币种' ? '未做汇率、税费和支付条件换算。' : '';
  const boundary=scopeNote ? sentences(scopeNote,priceBoundary) : priceBoundary;
  const check=clean(pricing.nextCheck) || (top.length?'核对竞品该规格「'+top[0].dimension+'」的原文及同条件实测。':'补查本次报价对应的商品规格和装箱单。');
  // Price validation and rival page lookups belong to the research workflow.
  const questions=[...hypotheses.map(h=>h.sellerQuestion),...top.map(r=>r.question)].filter(v=>clean(v) && !/竞品|对手|对方|两款|其他卖家|优惠价|分期价/u.test(v));
  const question=questions[0] || '';
  const cited=citedThemes(themes,top.flatMap(r=>r.reviewEvidence || []));
  const linked=cited.map(t=>t.id);
  // One short piece for each direction. The full quotes and counts stay on the review sheet.
  const representative=[...Map.groupBy(cited,t=>t.sentiment).values()].map(items=>items[0]);
  const vocEvidence=themeSummary(representative) || missingReview;
  const mechanisms=hypotheses.map(h=>sentences('本品资料「'+h.ownQuote+'」：'+clause(h.mechanism),
    '可能带来的体验：'+clause(h.buyerOutcome),h.peerQuote?'竞品披露「'+h.peerQuote+'」':'竞品未披露对应配置，独有性待核实',h.limit));
  const principal=hypotheses[0];
  const condition=principal ? firstSentence(principal.limit) || (!principal.peerQuote?'竞品是否同样具备「'+principal.ownQuote+'」仍待核实':'相关体验需同条件验证')
    : firstSentence(top[0]?.boundary) || (comparable && delta?'已知信息不足以将价差归因于某项设计':'');
  const choice=clause(firstChoice);
  const finding=sentences(choice,condition && !choice.includes(condition) ? condition : '');
  const cost=difference+(c.payment?'（'+c.payment+'）':'');
  return {...baseRow(book,c,'折后价'),ownValue:price+' '+currency,competitorValue:c.price===null?'待核实':c.price+' '+c.currency,
    scene:top.map(r=>r.scene).filter(Boolean).join('；'),impact:[...buyerValue,cost].filter(Boolean).join('；'),
    finding,vocEvidence,boundary,question,researchCheck:check,
    pricingBasis:{...(pricing.scopeDimension!=null ? {scopeDimension:pricing.scopeDimension} : {}),dimensions:top.map(r=>r.dimension),nextCheck:check,buyerChoice:decision,alternative:alternatives,hypotheses},
    reviewThemeIds:linked,evidence:[...mechanisms,c.origin,c.source,c.offerId && '报价 ID：'+c.offerId,
      c.selectedVariants.length && '所选规格：'+words(c.selectedVariants),
      ...top.map(r=>r.dimension+'证据：'+r.evidence),'工作台待复核：'+check].filter(Boolean).join(' · ')};

}

export function refreshPriceSummaries(book,report) {
  const cards=productCards(book);
  const themes=(report.reviewThemes || batchRows(book,'评论原文')).filter(r=>r.kind==='reviewTheme' && !r.superseded);
  const originals=indexReviews(batchRows(book,'评论原文'));
  const disputed=new Set();
  const checked=report.analysis.map(row=>recheckStoredComparison(row,themes,book,originals,cards,disputed));
  const analysis=checked.map(row=>{
    if(row.kind!=='comparison' || row.dimension!=='折后价' || row.superseded) return row;
    const card=cards.find(c=>row.productIdentity ? c.identity===row.productIdentity : row.productId===c.productId && row.competitor===c.title);
    if(!card) return row;
    const related=checked.filter(r=>r.kind==='comparison' && !r.superseded && r.dimension!=='折后价' &&
      (r.productIdentity ? r.productIdentity===card.identity : r.productId===card.productId && r.competitor===card.title));
    const invalid=disputed.has(card.identity) || row.reviewThemeIds?.some(id=>!related.some(r=>r.reviewThemeIds?.includes(id)));
    return {...row,...priceRow(book,card,related,themes,invalid ? {} : row.pricingBasis)};
  });
  return cleanComparisonLabels(book,{...report,analysis});
}

export async function analyzeBook(book,{ask=askCodex,saveReviewBatches,progress}={}) {
  const [instructions,reference,template]=await Promise.all([file('SKILL.md'),file('references/comparison.md'),file('templates/analysis.json')]);
  const cards=productCards(book),project=book.project;
  const material=listingFacts(book);
  const facts=material.filter(r=>clean(r.value)).map(({id,field,value,source})=>({id,field,value,source}));
  const userValues=userSpecifications(material);
  const byFact=new Map(facts.map(f=>[f.id,f]));
  const confirmed=new Set(facts.map(f=>normalize(f.field)));
  const reviewRows=await analyzeReviews(batchRows(book,'评论原文'),project.batch,ask,{
    checkpoints:batchRows(book,'采集进度'),saveBatches:saveReviewBatches,progress
  });
  const originals=indexReviews(batchRows(book,'评论原文'));
  const records=[];
  const questions=new Map();
  const batches=cards.length ? chunks(cards,5) : [[]];
  for (const [index,products] of batches.entries()) {
    await progress?.('正在比较竞品参数与买家反馈，第 '+(index+1)+' 批，共 '+batches.length+' 批');
    const byKey=new Map(products.map(c=>[c.key,c]));
    const themeMap=new Map(reviewRows.filter(t=>products.some(c=>c.identity===t.商品身份)).map((t,i)=>['V'+(i+1),t]));
    const prompt=[instructions,reference,'归纳竞品差异。按这个 JSON 模板输出，缺项与问题只写真实数据；空集返回空数组。',template,
      '每款有证据的产品都需比较，一款可有多条。数值价差由程序计算。对每件商品的 pricing 选能左右购买决定的已比较维度，并在 nextCheck 写一个最能验证价值的具体问题。'+
      '逐件输出 pricing。先核对所选型号的原文；matchReason 是初筛理由。仅有标题时标记替代关系待核实，本品事实只能说明已知用途。'+
      'hypotheses 不是再抄功率电压：引用本品连续原文，追问该特征为什么有用、在谁的什么任务中产生可观察结果、缺什么证据就不能当溢价理由。'+
      '例如滤网可拆能让人取下清理；不能未经测试推导寿命更长。无刷电机本身不能证明更静音，需测距/档位明确的噪音对照。没有这类事实可给空数组。'+
      'buyerChoice 按任务交代双方各自适用的条件。间接参照说明能力、供电或套装差异怎样改变用法，价差只能作为报价背景。证据不足时指出待核实之处。不要让用户去核查竞品：竞品的销售配置、付款条件由工作台补查，sellerQuestion 和 missing 只问与本品有关、用户能提供的具体记录或实测。'+
      '写出谁在什么条件下会得益、有何取舍、哪些体验还需验证。逐句看同商品 quotes，按原话实际涉及的属性、型号、规格和指代选择正反例，主题标签可能有误。reviewEvidence 的 key 为主题编号，quote 须逐字引用表达该属性体验的完整原句。可匹配同义和隐含体验；无对应原话时留空。支付方式和规格差异可能影响价格，未知时不得断言成本或定价原因。'+
      '同一本品参数发生冲突时，按用户输入或最新更正的值比较，userSpecifications 给出对应量值及资料编号。'+
      'ownFactId 对应已确认资料编号，未知时给空串。peerQuote 必须是该商品 extracts 中连续的原文。使用原资料支持自身取舍和条件，不用“应该更好”等销售话术。'+
      '同一缺项可关联多款竞品；请将 missing 中的 productKey 和 dimension 对应到该行。P1 等代号仅作输入关联，在可见文字中写“该竞品”或原商品型号。不把已答未知或不适用的字段再次当作问题。'+
      '输入证据：'+JSON.stringify({name:project.name,category:project.categoryName,ownPrice:project.price,currency:project.currency,facts,userSpecifications:userValues,
        products:products.map(({key,title,matchReason,origin,source,priceBand,price,currency,payment,extracts})=>({key,title,matchReason,origin,source,priceBand,price,currency,payment,extracts})),
        reviews:[...themeMap].map(([key,t])=>({key,productKey:products.find(c=>c.identity===t.商品身份).key,
          dimension:t.dimension,scene:t.scene,theme:t.theme,sentiment:t.sentiment,finding:t.finding,
          sampleCount:t.sampleCount,sampleTotal:t.sampleTotal,quotes:themeReviews(t,originals).map(r=>r.text),boundary:t.boundary}))})].join('\n');
    let audit=await ask(prompt);
    if (userValues.length) {
      // Check only claims about our product. Competitors can have different specifications.
      const checkOwn = result => {
        if (!Array.isArray(result?.analysis)) return;
        const claims = result.analysis.filter(line=>line.ownFactId).map(line=>line.ownValue);
        for (const price of Array.isArray(result.pricing) ? result.pricing : [])
          if (Array.isArray(price.hypotheses)) claims.push(...price.hypotheses.map(h=>h.ownQuote));
        for (const claim of claims)
          verifySpecifications({text:claim},{facts:material,market:project.market,conflictsOnly:true});
      };
      try { checkOwn(audit); }
      catch (error) {
        audit=await ask('上次比较稿中的本品参数需要更正。'+error.message+'请据此重新比较。\n'+prompt);
        checkOwn(audit);
      }
    }
    assert(Array.isArray(audit?.analysis) && Array.isArray(audit.missing),'资料检查返回格式异常。');
    const compared=new Map();
    const disputedPricing = new Set();
    for (const line of audit.analysis) {
      const card=byKey.get(line.productKey),dimension=clean(line.dimension);
      assert(card && dimension && clean(line.finding) && clean(line.impact) && clean(line.competitorValue),'对比行缺少商品、维度、值、影响或结论。');
      assert(!line.ownFactId || byFact.has(line.ownFactId),'本品事实编号不存在。');
      const quote=clean(line.peerQuote);
      assert(quote ? card.extracts.some(s=>normalize(s).includes(normalize(quote))) : /未披露|未提供|未核实|未知/.test(line.competitorValue),'竞品值缺少匹配的页面原文。');
      const locale=card.platform==='Amazon' ? 'en-US' : project.market;
      const wrongValue=quote && !peerValueMatches(clean(line.competitorValue),quote,dimension,locale);
      const own=byFact.get(line.ownFactId);
      assert(!own || clean(line.ownValue),'已引用的本品参数缺少对应值。');
      assert(line.reviewKeys==null || Array.isArray(line.reviewKeys) && line.reviewKeys.every(k=>themeMap.get(k)?.商品身份===card.identity),'买家体验引用须属于同一商品。');
      const proposed=(Array.isArray(line.reviewEvidence) ? line.reviewEvidence : []).map(p=>({
        dimension,themeId:themeMap.get(p?.key)?.id,quote:p?.quote
      }));
      const citations=reviewCitations([...themeMap.values()],originals,card.identity,dimension,proposed);
      const relevant=citedThemes([...themeMap.values()],citations);
      const vocEvidence=themeSummary(relevant) || missingReview;
      const boundary=clean(line.boundary) || (own && quote?'':'一方资料未披露，不能确认双方优劣');
      const rejectedCitation=(line.reviewKeys || []).some(key=>{
        const theme=themeMap.get(key), valid=citations.filter(q=>q.themeId===theme.id);
        return !valid.length || (!proposed.some(p=>p.themeId===theme.id) && valid.length<theme.reviewIds.length);
      }) ||
        proposed.some(p=>!citations.some(q=>q.themeId===p.themeId && p.quote && q.quote.includes(p.quote)));
      // The proposed conclusion may repeat the rejected quote. Rebuild this row from its verified sources.
      const rebuild=Boolean(wrongValue || rejectedCitation);
      if (rebuild) disputedPricing.add(card.key);
      const row={...baseRow(book,card,dimension),ownValue:own?line.ownValue:'未提供',
        competitorValue:wrongValue?peerValueFromQuote(quote,dimension,locale):line.competitorValue,
        scene:rebuild ? '' : clean(line.scene),
        impact:rebuild ? '实际使用效果待核实' : line.impact,
        finding:rebuild ? (quote ? '竞品页面记载「'+quote+'」。' : '竞品页面未披露该项。') : line.finding,
        ownFactId:own?.id || '',peerQuote:quote,boundary:rebuild ? '按该商品该维度的资料重新核对判断。' : boundary,vocEvidence,
        reviewThemeIds:relevant.map(t=>t.id),reviewEvidence:citations,
        evidence:evidenceText({peerQuote:quote,链接:card.source},own,citations),question:''};
      const index=line.productKey+'/'+normalize(dimension);
      assert(!compared.has(index),'一个商品的同一维度重复。');
      compared.set(index,row);records.push(row);
    }
    for (const product of products) {
      if (product.extracts.length>1) assert([...compared.keys()].some(k=>k.startsWith(product.key+'/')),
        '缺少「'+product.title+'」的产品维度对比。');
    }
    for (const item of audit.missing) {
      assert(clean(item.field) && clean(item.reason),'缺项说明不完整。');
      const field=normalize(item.field);
      if (confirmed.has(field)) continue;
      const card=byKey.get(item.productKey);
      const row=compared.get(item.productKey+'/'+normalize(item.dimension));
      assert(!products.length || (card && row),'追问须关联到对应商品和比较维度。');
      const id=project.batch+'/question/'+digest(field);
      const q=questions.get(id) || {id,batch:project.batch,field:item.field,confirmed:false,reasons:new Set()};
      q.reasons.add([card && card.title,item.reason].filter(Boolean).join(' · '));
      questions.set(id,q);
      if (row) {row.question=item.reason;row.questionId=id;}
    }
    const pricing=Array.isArray(audit.pricing)?audit.pricing:[];
    for(const product of products) records.push(priceRow(book,product,[...compared.values()].filter(r=>r.productIdentity===product.identity),
      reviewRows,disputedPricing.has(product.key) ? {} : pricing.find(p=>p.productKey===product.key)));
  }
  return cleanComparisonLabels(book,{analysis:records.sort((a,b)=>a.dimension.localeCompare(b.dimension,'zh-CN') || a.competitor.localeCompare(b.competitor)),
    missing:[...questions.values()].map(({reasons,...q})=>({...q,evidence:[...reasons].join('\n')})),reviewThemes:reviewRows});
}

export async function reviseAnswered(book,answers,ask) {
  const reviewRows=batchRows(book,'评论原文').filter(r=>r.kind==='reviewTheme' && !r.superseded);
  const stored=batchRows(book,'竞品分析').filter(r=>r.kind==='comparison' && !r.superseded);
  const originals=indexReviews(batchRows(book,'评论原文'));
  const cards=productCards(book);
  const disputed=new Set();
  const active=stored.map(row=>recheckStoredComparison(row,reviewRows,book,originals,cards,disputed));
  const corrected=new Set(active.filter((row,i)=>row!==stored[i]));
  const affected=active.filter(r=>r.questionId && Object.hasOwn(answers,r.questionId));
  const updates=[...corrected].filter(row=>!affected.includes(row));
  const originalEvidence = row=>String(row.evidence || '').split(' · 用户确认：')[0];
  for (const row of affected.filter(r=>!answers[r.questionId])) {
    const fact=book.sheets['本品资料'].find(f=>f.id===row.questionId);
    updates.push({...row,ownValue:'未提供',ownFactId:'',question:fact?.field || row.dimension,
      scene:'',impact:'待补本品资料后核对',finding:'本品该项尚待确认',boundary:'缺少本品依据',evidence:originalEvidence(row)});
  }
  for(const group of chunks(affected.filter(r=>answers[r.questionId]),12)) {
    const response=await ask('根据用户刚确认的本品资料更新相关维度。输出 JSON {updates:[{id,ownValue,impact,finding,scene,boundary}]}。逐行保留输入 id，继续核对原先买家体验和证据界限。'+
      '结合原判断和新答案，核对双方能否在原场景替代、各适合谁及价差依据。用户答未知或竞品未披露时保留缺口。'+JSON.stringify(group.map(r=>({id:r.id,
        dimension:r.dimension,competitor:r.competitor,competitorValue:r.competitorValue,peerQuote:r.peerQuote,
        priceBand:r.priceBand,vocEvidence:r.vocEvidence,scene:r.scene,finding:r.finding,boundary:r.boundary,question:r.question,answer:answers[r.questionId]}))));
    assert(Array.isArray(response?.updates) && response.updates.length===group.length,'补充资料后的对比更新不完整。');
    for(const row of group) {
      const v=response.updates.find(u=>u.id===row.id);
      assert(v && clean(v.ownValue) && clean(v.finding) && clean(v.impact),'补充后的比较行缺少结论。');
      updates.push({...row,ownValue:v.ownValue,impact:v.impact,finding:v.finding,scene:clean(v.scene) || row.scene,
        boundary:clean(v.boundary),ownFactId:row.questionId,question:'',
        evidence:[originalEvidence(row),'用户确认：'+answers[row.questionId]].filter(Boolean).join(' · ')});
    }
  }
  const changed=new Map(updates.map(r=>[r.id,r]));
  for (const card of cards) {
    const same=r=>r.productIdentity ? r.productIdentity===card.identity : r.competitor===card.title && r.productId===card.productId;
    if (!updates.some(same)) continue;
    const related=active.filter(r=>same(r) && r.dimension!=='折后价').map(r=>changed.get(r.id) || r);
    const prior=active.find(r=>same(r) && r.dimension==='折后价');
    const basis={...prior?.pricingBasis,buyerChoice:'',hypotheses:(prior?.pricingBasis?.hypotheses || []).map(h=>({...h,sellerQuestion:''}))};
    updates.push(priceRow(book,card,related,reviewRows,disputed.has(card.identity) ? {} : basis));
  }
  return cleanComparisonLabels(book,{analysis:updates}).analysis;
}
