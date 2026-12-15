import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { askWorkbench } from '../../../lib/workbench-model.js';
import { distinctCatalogProducts } from '../../../lib/product-identity.js';
import { productIdentity } from '../../../lib/library-research.js';
import { listingFacts, peerValueFromQuote, peerValueMatches, userSpecifications, verifySpecifications } from '../../../lib/listing-specifications.js';
import { analyzeReviews, planReviewBatches } from '../../review-analysis/scripts/themes.js';
import { rejectedBlueIds } from '../../../public/js/blue-selection.js';
import { isPriceDimension, recordedPrice } from '../../../public/js/price-fields.js';
import { supplierQuestionText } from '../../../public/js/supplement-questions.js';
import { uniqueGalleryImages } from '../../../public/js/gallery-images.js';
import { indexReviews, themeReviews, reviewCitations, citedThemes } from './review-evidence.js';
import { usableReviewThemes } from '../../review-analysis/scripts/passages.js';
import { evidenceExcerpts, mapLimit, packBySize, scooterWheelDimension } from './evidence-packets.js';
import { asksForTestConditions } from './supplier-shortlist.js';

const clean = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const normalize = value => clean(value).normalize('NFKC').toLowerCase();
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
      if (row.状态!=='排除' || !row.价格依据 || !row.标题 || !recordedPrice(row) || row.币种!==book.project.currency) continue;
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
    const fields=Object.fromEntries(Object.entries(row).filter(([,v])=>v!=null && v!==''));
    if ('价格' in fields || '折后价' in fields) fields.价格=recordedPrice(row);
    byKey.set(key,{...previous,...fields});
  }
  const official = new Set(batchRows(book,'官网竞品').map(row=>row.id));
  return distinctCatalogProducts(byKey, entry=>entry[1], ([,row])=>Number(official.has(row.id))).map(([key,r],index)=>{
    const price=r.价格;
    const verified=r.价格核对状态==='已核实' && price>0;
    const currency=clean(r.币种);
    const priceBand=!verified || !currency ? '价格待核实' : currency!==project.currency ? '跨币种'
      : price>project.price ? '高价' : price<project.price ? '低价' : '同价';
    const selected=words(r.所选规格);
    const extracts=[r.标题,selected && '所选规格：'+selected,r.报价ID && '报价 ID：'+r.报价ID,r.商品参数,r.功能,r.用途,r.页面要点,r.详细描述]
      .flatMap(value=>Array.isArray(value) ? value.map(words) : [words(value)]).filter(Boolean);
    const pictures=uniqueGalleryImages([...[r.主图及轮播图].flat(),r.主图,r.imageUrl,r.图片链接],r.视频封面 || []);
    const imageUrl=pictures.find(url=>{
      try {const u=new URL(url);return u.protocol==='https:' && /(?:^|\.)(?:mlstatic\.com|media-amazon\.com|ssl-images-amazon\.com|images-amazon\.com)$/iu.test(u.hostname);}catch{return false;}
    }) || '';
    return {key:'P'+(index+1),identity:key,productId:r.商品ID || r.ASIN || '',title:r.标题 || r.商品名称 || '竞品',
      source:r.链接 || r.证据位置 || r.蓝鲸页面 || '',origin:r.来源 || r.平台 || '蓝鲸候选',
      platform:r.平台 || (key.startsWith('amazon:')?'Amazon':'美客多'),imageUrl,matchReason:clean(r.匹配依据),
      price:verified?price:null,currency,priceBand,extracts};
  });
}

function baseRow(book,card,dimension,sceneKey='') {
  // Existing workbooks refer to this row by a digest of its original dimension name.
  const identity=sceneKey ? digest(card.identity,normalize(dimension),sceneKey) : digest(card.identity,normalize(dimension));
  return {id:book.project.batch+'/compare/'+identity,kind:'comparison',batch:book.project.batch,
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
    const output=change(r,['dimension','ownValue','competitorValue','finding','impact','question','scene','need','boundary','vocEvidence','researchCheck']);
    if(r.researchCheck && r.evidence?.endsWith('工作台待复核：'+r.researchCheck)) {
      output.evidence=r.evidence.slice(0,-r.researchCheck.length)+output.researchCheck;
    }
    return output;
  }),
    missing:(result.missing || []).map(r=>change(r,['field','evidence','supplierQuestion','scene','need','decisionImpact']))};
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

function recheckStoredComparison(row, themes, book, originals, cards) {
  if (row.kind!=='comparison' || isPriceDimension(row.dimension) || row.superseded) return row;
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
  return {...row,...(wrongValue ? {competitorValue:peerValueFromQuote(row.peerQuote,row.dimension,locale)} : {}),...(rejected ? {scene:'',impact:'实际使用效果待核实',
    finding:row.peerQuote ? '竞品页面记载「'+row.peerQuote+'」。' : '竞品页面未披露该项。',
    boundary:'按该商品该维度的资料重新核对判断。'} : {}),vocEvidence:themeSummary(relevant) || missingReview,
    reviewThemeIds:ids,reviewEvidence:citations,evidence:evidenceText(row,fact,citations)+confirmed};
}

export function refreshPriceSummaries(book,report) {
  const cards=productCards(book);
  const raw=batchRows(book,'评论原文');
  const themes=usableReviewThemes(report.reviewThemes ? [...raw.filter(r=>!r.kind),...report.reviewThemes] : raw);
  const originals=indexReviews(batchRows(book,'评论原文'));
  const analysis=report.analysis.filter(row=>!isPriceDimension(row.dimension))
    .map(row=>recheckStoredComparison(row,themes,book,originals,cards));
  return cleanComparisonLabels(book,{...report,analysis});
}

function bundleEvidenceMatches(value,quote) {
  if (!/随附|随箱(?:附|带|含)|附送|附带|标配|附赠/u.test(value) || /未披露|未核实|待核实/u.test(value)) return true;
  const negative=/不(?:包含|含|随附|附带|附送)|未(?:随附|附带)|non?\s+(?:se\s+)?inclu|n[aã]o\s+(?:inclu|acompanha)|not included|does not (?:include|come with)|sold separately|vendid[oa] (?:por separado|separadamente)/iu;
  const explicit=/随附|随箱|标配|附赠|含|附|带|acompanh|inclu|inclú|acompaña|comes with|supplied|in the box|packed with|with (?:a |the )?(?:stand|tripod)|viene con|vem com/iu;
  return String(quote || '').split(/[。；;.\n]/u).some(part=>
    negative.test(value) ? negative.test(part) : explicit.test(part) && !negative.test(part));
}

function readNeeds(audit,{byKey,themeMap,originals,products,userValues,material,project}) {
  assert(Array.isArray(audit?.needs) && Array.isArray(audit.analysis) && Array.isArray(audit.missing),
    '需要 needs、analysis 和 missing 列表。请先归纳场景，按场景比较。');
  const needs=new Map();
  for(const n of audit.needs) {
    assert(clean(n.key) && /\p{Script=Han}/u.test(n.scene) && /\p{Script=Han}/u.test(n.need) && !needs.has(n.key),
      '场景须用中文写清使用任务、细分需求和唯一编号。');
    const sources=(Array.isArray(n.sources)?n.sources:[]).flatMap(s=>{
      const card=byKey.get(s?.productKey),quote=clean(s?.quote);
      if(!card || !quote || [project.name,project.categoryName,project.localName].some(s=>s && normalize(s)===normalize(quote))) return [];
      // An identifier or a bare offer contains no use condition.
      if (/^(?:(?:R\$|US\$|MX\$|\$|BRL|MXN|USD)\s*)?[\d.,\s]+(?:BRL|MXN|USD)?(?:\s+(?:no|via) Pix)?$/iu.test(quote) ||
          /^(?:报价\s*ID[：:]|ASIN[：:]|ML[BM]-?\d+$)/iu.test(quote)) return [];
      if(card.extracts.some(v=>v.includes(quote))) return [{productIdentity:card.identity,quote,source:card.source}];
      const theme=themeMap.get(s.reviewKey);
      if(!theme || theme.商品身份!==card.identity) return [];
      const hit=themeReviews(theme,originals).find(r=>r.text.includes(quote));
      return hit ? [{productIdentity:card.identity,reviewId:hit.id,quote,source:hit.source}] : [];
    });
    assert(sources.length && sources.length===n.sources.length,'场景「'+n.scene+'」须逐件引用实际出现的商品或评论原句。');
    needs.set(n.key,{scene:clean(n.scene),need:clean(n.need),sources});
  }
  const compared=new Set();
  for(const row of audit.analysis) {
    const card=byKey.get(row.productKey);
    const context=needs.get(row.sceneKey);
    assert(card && context?.sources.some(s=>s.productIdentity===card.identity),'比较行须指向该商品有原文依据的场景。');
    assert(!isPriceDimension(row.dimension) && !/^(?:参数|性能|产品性能|功能|产品参数|质量)$/u.test(clean(row.dimension)),
      '请写明影响该场景的具体参数、性能指标或使用条件，价格仅用于选品。');
    const source=Number.isInteger(row.peerExtract) ? card.extracts[row.peerExtract-1] : '';
    if (!clean(row.peerQuote) && source && source.length<=260 && !/^(?:未披露|未提供|未核实|未知|待核实)$/u.test(clean(row.competitorValue))) row.peerQuote=source;
    const quote=clean(row.peerQuote);
    assert(quote ? card.extracts.some(s=>normalize(s).includes(normalize(quote))) :
      /未披露|未提供|未核实|未知|待核实/u.test(row.competitorValue),
      '「'+card.title+'」的「'+row.dimension+'」原文引用无法定位：'+(quote.slice(0,140) || '缺少原句')+
      '。从该商品 extracts 原样选一个连续片段。短要点也可只填 peerExtract（首条为 1）并将 peerQuote 留空。');
    assert(!scooterWheelDimension(project.name,card.title,row.dimension),'滑板车整车不比较轮径，请改为影响该任务的其他参数。');
    assert(bundleEvidenceMatches(row.competitorValue,row.peerQuote),
      '「'+row.dimension+'」的引文只证明结构或适配时，不得断言随箱附带；请逐项比较并引用明确的装箱原文。');
    compared.add(card.key);
  }
  for(const product of products) {
    if(compared.has(product.key)) continue;
    const gap=audit.unresolved?.find(g=>g.productKey===product.key && clean(g.reason));
    assert(gap && ![...needs.values()].some(n=>n.sources.some(s=>s.productIdentity===product.identity)),
      '「'+product.title+'」缺少已核实场景的比较行；未采到使用场景时须在 unresolved 说明缺哪项证据。');
  }
  if (userValues.length) {
    const claims=audit.analysis.filter(row=>row.ownFactId).map(row=>row.ownValue);
    for (const claim of claims) verifySpecifications({text:claim},{facts:material,market:project.market,conflictsOnly:true});
  }
  return needs;
}

function supplierQuestionFits(question,row,card) {
  if (!question || !/[？?]$/u.test(question) || !/\p{Script=Han}/u.test(question) ||
      /[？?].+[？?]|竞品|竞争对手|其他卖家|两款|决策边界|购买决策|使用决策|适配边界/u.test(question)) return false;
  const topic=question+' '+row.dimension;
  if (/激光|出光/u.test(topic)) {
    const contexts=card.extracts.join(' ');
    const hand=/手持|hand.?held|port[aá]til|en la mano/iu, stand=/支架|三脚架|trip[oó]|suporte|bracket/iu;
    const spatial=/距离|量程|高度|对准|射出|在哪|朝向|哪个方向|哪一面|哪一侧|出光位置/u.test(question);
    if (spatial && hand.test(contexts) && stand.test(contexts) && !/手持|拿在手上|拿在手里|支架|三脚架|固定在/u.test(question)) return false;
    const outputs=[/水平线|horizontal/iu,/垂直线|vertical/iu,/测距|激光点|punto|ponto|distance/iu].filter(p=>p.test(contexts));
    if (spatial && /出光口|激光出口|激光孔/u.test(question) && outputs.length>1 &&
        !/测距用|测距的|用于测距|水平线|垂直线|激光点|打点/u.test(question)) return false;
  }
  return true;
}

export async function analyzeBook(book,{ask=askWorkbench,saveReviewBatches,progress}={}) {
  const [instructions,template]=await Promise.all([file('references/model-task.md'),file('templates/analysis.json')]);
  const cards=productCards(book),project=book.project;
  const material=listingFacts(book);
  const facts=material.filter(r=>clean(r.value)).map(({id,field,supplierQuestion,value,source})=>({id,field,supplierQuestion,value,source}));
  const userValues=userSpecifications(material);
  const byFact=new Map(facts.map(f=>[f.id,f]));
  const confirmed=new Set(material.filter(f=>!f.supplierQuestion).map(f=>normalize(f.field)));
  const answered=material.filter(f=>f.supplierQuestion && clean(f.value));

  const originals=indexReviews(batchRows(book,'评论原文'));
  const records=[];
  const unresolved=[];
  const questions=new Map();
  const questionIdsByText=new Map();
  // Each extraction reads the same input snapshot. Only the comparison needs all three.
  const extractions = await Promise.allSettled([
    analyzeReviews(batchRows(book,'评论原文'),project.batch,ask,{
      checkpoints:batchRows(book,'采集进度'),saveBatches:saveReviewBatches,progress
    }),
    mapLimit(facts,3,async fact=>{
      const excerpts=await evidenceExcerpts([fact.value],project.name+' · '+fact.field,ask,Math.max(300,Math.floor(6500/facts.length)));
      return excerpts.length ? {...fact,value:excerpts.join('\n')} : null;
    }),
    mapLimit(cards,3,async card=>{
      const extracts=await evidenceExcerpts(card.extracts,card.title,ask,4200);
      return {...card,extracts};
    })
  ]);
  const failure = extractions.find(result=>result.status==='rejected');
  if (failure) throw failure.reason;
  const [reviewRows,factRows,compactProducts] = extractions.map(result=>result.value);
  const compactFacts=factRows.filter(Boolean);
  const batches=packBySize(compactProducts,c=>JSON.stringify(c.extracts).length,6500,4);
  if (batches.length) await progress?.(`正在并发比较竞品参数与买家反馈（共 ${batches.length} 批）`);
  const batchOutputs=await mapLimit(batches, 3, async products => {
    const byKey=new Map(products.map(c=>[c.key,c]));
    const themeMap=new Map(reviewRows.filter(t=>products.some(c=>c.identity===t.商品身份)).map((t,i)=>['V'+(i+1),t]));
    const prompt=[instructions,'归纳竞品差异。按模板输出 JSON，缺项留空。',template,
      '输入证据：'+JSON.stringify({name:project.name,category:project.categoryName,facts:compactFacts,userSpecifications:userValues,
        knownNeeds:[],
        socialSceneLeads:project.socialSceneResearch?.batch===project.batch ? project.socialSceneResearch.scenes : [],
        products:products.map(({key,title,extracts})=>({key,title,extracts})),
        reviews:[...themeMap].map(([key,t])=>({key,productKey:products.find(c=>c.identity===t.商品身份).key,
          dimension:t.dimension,scene:t.scene,sentiment:t.sentiment,
          quotes:[...new Set(themeReviews(t,originals).map(r=>r.text))]}))})].join('\n');
    const batchContext={byKey,themeMap,originals,products,userValues,material,project};
    let audit=await ask(prompt),needs;
    try { needs=readNeeds(audit,batchContext); }
    catch (error) {
      audit=await ask('请修正本批比较结果。'+error.message+'\n'+prompt);
      needs=readNeeds(audit,batchContext);
    }
    const compared=new Map();
    const batchRecords=[];
    for (const line of audit.analysis) {
      const card=byKey.get(line.productKey),dimension=clean(line.dimension);
      const context=needs.get(line.sceneKey);
      assert(card && dimension && clean(line.finding) && clean(line.impact) && clean(line.competitorValue),'对比行缺少商品、维度、值、影响或结论。');
      assert(!line.ownFactId || byFact.has(line.ownFactId),'本品事实编号不存在。');
      const quote=clean(line.peerQuote);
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
      const row={...baseRow(book,card,dimension,context && JSON.stringify([context.scene,context.need])),ownValue:own?line.ownValue:'未提供',
        competitorValue:wrongValue?peerValueFromQuote(quote,dimension,locale):line.competitorValue,
        scene:context.scene,need:context.need,sceneEvidence:context.sources.filter(s=>s.productIdentity===card.identity),
        impact:rebuild ? '实际使用效果待核实' : line.impact,
        finding:rebuild ? (quote ? '竞品页面记载「'+quote+'」。' : '竞品页面未披露该项。') : line.finding,
        ownFactId:own?.id || '',peerQuote:quote,boundary:rebuild ? '按该商品该维度的资料重新核对判断。' : boundary,vocEvidence,
        reviewThemeIds:relevant.map(t=>t.id),reviewEvidence:citations,
        evidence:evidenceText({peerQuote:quote,链接:card.source},own,citations),question:''};
      const index=[line.productKey,normalize(dimension),line.sceneKey || ''].join('/');
      assert(!compared.has(index),'同一场景的商品和比较维度重复。');
      compared.set(index,row);batchRecords.push(row);
    }
    return {audit,needs,byKey,compared,batchRecords};
  });
  for (const {audit,needs,byKey,compared,batchRecords} of batchOutputs) {
    records.push(...batchRecords);
    for (const item of audit.missing) {
      const context=needs.get(item.sceneKey);
      if (!clean(item.supplierQuestion)) continue;
      const question=supplierQuestionText(item);
      const repeatedName=['这款','这台','这个'].map(prefix=>prefix+project.name).find(prefix=>question.startsWith(prefix));
      const supplierText=repeatedName ? question.slice(repeatedName.length).replace(/^的/u,'') : question;
      const reason=clean(item.decisionImpact);
      if (!context || !reason || !clean(item.field)) continue;
      const field=normalize(item.field);
      if (asksForTestConditions(item.field,supplierText) || confirmed.has(field) || answered.some(f=>normalize(f.supplierQuestion)===normalize(supplierText) ||
          (normalize(f.field)===field && normalize(f.scene)===normalize(context.scene) && normalize(f.need)===normalize(context.need)))) continue;
      const card=byKey.get(item.productKey);
      const row=compared.get([item.productKey,normalize(item.dimension),item.sceneKey].join('/'));
      if (!card || !row || (row.ownFactId && !/未提供|未说明|未明确|未披露|不明确|未知|待核实/u.test(row.ownValue)) ||
          !supplierQuestionFits(supplierText,row,card) ||
          scooterWheelDimension(project.name,card.title,supplierText+' '+item.field)) continue;
      const id=questionIdsByText.get(normalize(supplierText)) ||
        project.batch+'/question/'+digest(field,normalize(context.scene),normalize(context.need),normalize(item.dimension));
      questionIdsByText.set(normalize(supplierText),id);
      const q=questions.get(id) || {id,batch:project.batch,field:clean(item.field),supplierQuestion:supplierText,
        scene:context.scene,need:context.need,decisionImpact:reason,supplementQuestion:true,confirmed:false,reasons:new Set()};
      q.reasons.add([card.title,reason].join(' · '));
      questions.set(id,q);
      row.questionIds=[...new Set([...(row.questionIds || []),id])];
      row.questionId=row.questionIds[0];
      row.question=row.questionIds.map(id=>questions.get(id).supplierQuestion).join('\n');
    }
    for (const gap of audit.unresolved || []) {
      const card=byKey.get(gap.productKey);
      if (card && clean(gap.reason)) unresolved.push({productIdentity:card.identity,competitor:card.title,reason:clean(gap.reason)});
    }
  }
  return cleanComparisonLabels(book,{analysis:records.sort((a,b)=>a.dimension.localeCompare(b.dimension,'zh-CN') || a.competitor.localeCompare(b.competitor)),
    missing:[...questions.values()].map(({reasons,...q})=>({...q,evidence:[...reasons].join('\n')})),reviewThemes:reviewRows,unresolved});
}

export async function reviseAnswered(book,answers,ask) {
  const reviewRows=usableReviewThemes(batchRows(book,'评论原文'));
  const stored=batchRows(book,'竞品分析').filter(r=>r.kind==='comparison' && !r.superseded);
  const originals=indexReviews(batchRows(book,'评论原文'));
  const cards=productCards(book);
  const active=stored.map(row=>recheckStoredComparison(row,reviewRows,book,originals,cards));
  const corrected=new Set(active.filter((row,i)=>row!==stored[i]));
  const facts=new Map((book.sheets['本品资料'] || []).map(f=>[f.id,f]));
  const replies=row=>(row.questionIds || [row.questionId]).filter(Boolean).map(id=>{
    const fact=facts.get(id);
    return {id,question:fact?.supplierQuestion || fact?.field || row.question || row.dimension,
      answer:Object.hasOwn(answers,id) ? answers[id] : fact?.confirmed ? fact.value : ''};
  });
  const affected=active.filter(row=>!isPriceDimension(row.dimension) && replies(row).some(q=>Object.hasOwn(answers,q.id)));
  const updates=[...corrected].filter(row=>!affected.includes(row));
  const originalEvidence = row=>String(row.evidence || '').split(' · 用户确认：')[0];
  for (const row of affected.filter(r=>!replies(r).some(q=>q.answer))) {
    updates.push({...row,ownValue:'未提供',ownFactId:'',ownFactIds:[],question:replies(row).map(q=>q.question).join('\n'),
      scene:row.sceneEvidence?.length ? row.scene : '',impact:'待补本品资料后核对',finding:'本品该项尚待确认',boundary:'缺少本品依据',evidence:originalEvidence(row)});
  }
  const revisionGroups=chunks(affected.filter(r=>replies(r).some(q=>q.answer)),8);
  const revisedRows=await mapLimit(revisionGroups, 4, async group => {
    const response=await ask('根据用户刚确认的本品资料更新相关维度。输出 JSON {updates:[{id,ownValue,impact,finding,scene,boundary}]}。逐行保留输入 id，仅处理该行的场景和参数。'+
      'ownValue 只填这个参数的答案，省去无关的其他功能。impact、finding、boundary 各用一句简短中文，写实际用法、双方差别和仍未知的条件。引用和样本数由程序保存，不在结论里重复原话或长篇解释价差。未答的问题保留缺口。'+JSON.stringify(group.map(r=>({id:r.id,
        dimension:r.dimension,competitor:r.competitor,competitorValue:r.competitorValue,peerQuote:r.peerQuote,
        priceBand:r.priceBand,vocEvidence:r.vocEvidence,scene:r.scene,need:r.need,finding:r.finding,boundary:r.boundary,replies:replies(r)}))),{tier:'fast'});
    assert(Array.isArray(response?.updates) && response.updates.length===group.length,'补充资料后的对比更新不完整。');
    return group.map(row => {
      const v=response.updates.find(u=>u.id===row.id);
      assert(v && clean(v.ownValue) && clean(v.finding) && clean(v.impact),'补充后的比较行缺少结论。');
      const supplied=replies(row).filter(q=>q.answer);
      return {...row,ownValue:v.ownValue,impact:v.impact,finding:v.finding,scene:row.sceneEvidence?.length ? row.scene : clean(v.scene) || row.scene,
        boundary:clean(v.boundary),ownFactId:supplied[0].id,ownFactIds:supplied.map(q=>q.id),
        question:replies(row).filter(q=>!q.answer).map(q=>q.question).join('\n'),
        evidence:[originalEvidence(row),'用户确认：'+supplied.map(q=>q.question+' '+q.answer).join(' / ')].filter(Boolean).join(' · ')};
    });
  });
  updates.push(...revisedRows.flat());
  for (const row of stored.filter(r=>isPriceDimension(r.dimension))) updates.push({...row,superseded:true});
  return cleanComparisonLabels(book,{analysis:updates}).analysis;
}
