import { askCodex } from './codex-model.js';
import { runCaseAction } from './case-library.js';
import { marketplaceUrl } from './mercado-page.js';
import { inPriceBand } from './workbench-prices.js';
import { listingFacts, userSpecifications } from './listing-specifications.js';

const mlId = value => /^(ML[BM])-?(\d+)$/i.exec(String(value || '').trim())?.slice(1).join('').toUpperCase();
const asin = value => /^[A-Z0-9]{10}$/i.test(value || '') ? value.toUpperCase() : '';
const marketCurrency = {br:'BRL',mx:'MXN'};
const text = value => typeof value==='string' ? value.trim() : '';

export const AMAZON_REFERENCE_LIMIT = 5;
export const BLUEWHALE_TARGET = 15;
export const MERCADO_SEARCH_LIMIT = 5;
export function amazonReferenceKey(row) {
  if (row.平台 !== 'Amazon' && !row.ASIN && !row.商品身份?.startsWith('amazon:asin:')) return '';
  return productIdentity('amazon',row.链接,row.ASIN || row.商品身份?.split(':').at(-1) || row.商品ID);
}

export function selectLibraryCompetitors(rows, sampleLimit) {
  const local = rows.filter(row => !amazonReferenceKey(row));
  const references = rows.filter(row => amazonReferenceKey(row));
  if (!sampleLimit) return local.concat(references);
  const referenceSlots = sampleLimit - Math.ceil(sampleLimit * 0.6);
  return local.concat(references.slice(0, referenceSlots)).slice(0, sampleLimit);
}

// A catalog URL with a seller filter identifies one offer. Catalog-only pages,
// other sellers and the catalog's own sales scope are separate identities.
export function productIdentity(platform,rawUrl,productId) {
  let url;
  try { url=new URL(rawUrl); } catch {}
  if (['amazon','amazon-us'].includes(platform)) {
    if(url && !/^(?:www\.)?amazon\.com$/i.test(url.hostname)) return '';
    const value=asin(url?.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([a-z\d]{10})(?:\/|$)/i)?.[1]) || asin(productId);
    return value ? 'amazon:asin:'+value : '';
  }
  if(!['mercado','mercadolibre','bluewhale'].includes(platform)) return '';
  if(url && !/(?:^|\.)(?:mercadolivre\.com\.br|mercadolibre\.com\.mx)$/i.test(url.hostname)) return '';
  if(url) {
    const query=url.searchParams;
    const fragment=new URLSearchParams(url.hash.slice(1));
    const scoped=mlId(query.get('pdp_filters')?.match(/(?:^|[|,;\s])item_id\s*:\s*(ML[BM]-?\d+)(?![\da-z])/i)?.[1])
      || mlId(query.get('item_id')) || mlId(query.get('itemId')) || mlId(query.get('wid')) || mlId(fragment.get('wid'));
    if(scoped) return 'mercado:offer:'+scoped;
    const catalog=mlId(url.pathname.match(/\/p\/(ML[BM]-?\d+)(?:\/|$)/i)?.[1]);
    if(catalog) return 'mercado:catalog:'+catalog;
    const listing=mlId(url.pathname.match(/(?:^|\/)(ML[BM]-?\d+)(?=[/_-]|$)/i)?.[1]);
    if(listing) return 'mercado:offer:'+listing;
  }
  const stable=mlId(productId);
  return stable ? 'mercado:'+(platform==='bluewhale'?'offer:':'id:')+stable : '';
}

export function mercadoOfferUrl(raw,domain) {
  const cleaned=marketplaceUrl(raw,domain);
  if(!cleaned) return '';
  const key=productIdentity('mercado',raw);
  if(key.startsWith('mercado:offer:') && productIdentity('mercado',cleaned).startsWith('mercado:catalog:')) {
    const url=new URL(cleaned);
    const filter=url.searchParams.get('pdp_filters');
    url.searchParams.set('pdp_filters',(filter?filter+'|':'')+'item_id:'+key.split(':').at(-1));
    return url.href;
  }
  return cleaned;
}

function legacyKey(key) {
  if(typeof key!=='string') return '';
  if(/^(?:mercado:(?:offer|catalog|id):ML[BM]\d+|amazon:asin:[0-9A-Z]{10})$/.test(key)) return key;
  const [platform,id]=key.split(':');
  return productIdentity(platform,null,id);
}

export function knownProduct(knownIds,key) {
  if(!key || !knownIds?.length) return false;
  if(knownIds.includes(key)) return true;
  return key.startsWith('mercado:') && knownIds.includes('mercado:id:'+key.split(':')[2]);
}

function ownIds(book) {
  const project=book.project || {}, out=new Set();
  function scan(value) {
    for (const raw of String(value || '').match(/https?:\/\/[^\s<>"'，。；、）】]+/g)||[]) {
      for(const platform of ['mercadolibre','amazon-us']) {
        const key=productIdentity(platform,raw);
        if(key) out.add(key);
      }
    }
  }
  const sourceId=project.productId || project.itemId || project.asin;
  if(sourceId) {
    const platform=project.platform || (mlId(sourceId)?'mercadolibre':'amazon-us');
    const key=productIdentity(platform,project.url || project.sourceUrl || project.productUrl,sourceId);
    if(key) out.add(key);
  }
  for(const value of [project.url,project.sourceUrl,project.productUrl,project.listingUrl]) scan(value);
  for(const row of book.sheets?.['本品资料'] || []) {
    if(row.confirmed===false || /竞品|案例|对照商品/.test(row.field || '')) continue;
    scan(row.source);
    for(const line of String(row.value || '').split(/\r?\n/)){
      if(!/竞品|案例链接|参考链接/.test(line)) scan(line);
    }
    if(/^(?:本品|商品)?(?:ID|ASIN|报价ID)$/i.test(row.field || '')) {
      const key=productIdentity(mlId(row.value)?'mercadolibre':'amazon-us',null,row.value);
      if(key) out.add(key);
    }
  }
  return [...out];
}

function caseKey(c) {
  return productIdentity(c.platform,c.url,c.productId) || legacyKey(c.id);
}

export function libraryKnownIds(result,book) {
  const known=new Set(ownIds(book));
  for(const c of result.cases || []){
    const key=caseKey(c);
    if(key) known.add(key);
  }
  return [...known].sort();
}

function eligiblePrice(c,project) {
  const value=c.price;
  return c.priceStatus==='已核实' && ['discounted','current'].includes(c.priceType) &&
    Number.isFinite(value) && value>0 && text(c.priceSource) && text(c.priceUrl) &&
    productIdentity(c.platform,c.priceUrl)===caseKey(c) &&
    c.priceCurrency===marketCurrency[String(project.market).toLowerCase()] &&
    inPriceBand(value,project.price);
}

function researchRow(c,reason) {
  const key=caseKey(c),amazon=c.platform==='amazon-us';
  const productId=key.split(':').at(-1),source=amazon?'amazon':'mercado';
  const sales=c.salesEvidence || {};
  const images=(c.images||[]).filter(i=>/^https?:\/\//i.test(i.source||i.url));
  return {id:source+':'+productId,平台:amazon?'Amazon':'美客多',站点:amazon?'US':c.market.toUpperCase(),商品ID:productId,
    商品身份:key,类目ID:c.categoryId,ASIN:amazon?productId:'',标题:c.title,链接:c.url,来源:'品类案例库',案例ID:c.id,
    折后价:c.price,价格:c.price,币种:c.priceCurrency,价格依据:c.priceSource,价格证据位置:c.priceUrl,
    价格核对状态:'已核实',所选规格:c.selectedVariants || [],报价ID:c.offerId || '',证据位置:c.url,
    原始快照证据:c.sourceEvidence,案例确认时间:c.confirmedAt || c.archivedAt || '',
    匹配依据:reason,页面要点:c.bullets || [],详细描述:amazon ? '' : c.description || '',商品参数:c.parameters || [],
    功能:c.functions || [],用途:c.uses || [],主图及轮播图:images.filter(i=>i.role==='gallery').map(i=>i.source||i.url),
    详情图:amazon ? [] : images.filter(i=>i.role==='detail').map(i=>i.source||i.url),上架日期:c.listingDate || '',上架日期证据:c.listingDateSource || '',
    销量:sales.value ?? '',销量原文:sales.raw || '',销量周期:sales.period || '',销量证据位置:sales.source || '',
    销量作用范围:sales.scope || '',数值口径:sales.unit || '',采集时间:sales.capturedAt || '',
    详情覆盖:c.gaps || {},评论覆盖:'复用品类库商品快照，未取得本批评论原文'};
}

export async function prepareLibraryResearch({book,cases=runCaseAction,ask=askCodex}) {
  const project=book.project,market=String(project.market).toLowerCase();
  const result=await cases('list',{market,categoryId:project.categoryId});
  const knownIds=libraryKnownIds(result,book);
  const own=libraryKnownIds({cases:[]},book);
  const candidates=new Map();
  for(const c of result.cases || []){
    const key=caseKey(c);
    if(!key || knownProduct(own,key) || c.market!==market || c.categoryId!==project.categoryId || !eligiblePrice(c,project)) continue;
    if(!c.title || !c.sourceEvidence) continue;
    candidates.set(key,c);
  }
  const rows=[];
  const acceptedFacts=book.sheets ? listingFacts(book) : [];
  const inputs=acceptedFacts.map(({id,field,value,source})=>({id,field,value,source}));
  const userValues=userSpecifications(acceptedFacts);
  const pool=[...candidates.values()];
  // Bound model input without silently dropping a large category.
  for(let i=0;i<pool.length;i+=25){
    const chunk=pool.slice(i,i+25);
    const response=await ask('检索已确认的细分类目案例。只选与本品主体、用途、工作原理、关键参数和功能有可核实对应的直接竞品。'+
      '价格已按同币种±50%筛过。排除本品自己、配件、原理不同或证据不足者，规格差异可在理由中说明。'+
      '同一本品参数有冲突时，按用户手填或更正的值判断。userSpecifications 列出已识别的用户量值。'+
      '只使用给出的案例身份，返回 JSON {"matches":[{"id":"输入的 key","reason":"具体匹配依据"}]}。\n'+
      JSON.stringify({product:project.name,category:project.categoryName,facts:inputs,userSpecifications:userValues,
        candidates:chunk.map(c=>({key:caseKey(c),title:c.title,functions:c.functions,uses:c.uses,
          bullets:c.bullets,parameters:c.parameters,selectedVariants:c.selectedVariants,offerId:c.offerId,
          description:text(c.description).slice(0,1800),kind:c.kind}))}));
    if(!Array.isArray(response?.matches)) throw Error('Codex 未返回可用的库内竞品匹配结果。');
    const allowed=new Map(chunk.map(c=>[caseKey(c),c]));
    for(const m of response.matches) {
      if(!allowed.has(m?.id) || !text(m.reason)) continue;
      rows.push(researchRow(allowed.get(m.id),text(m.reason)));
      allowed.delete(m.id);
    }
  }
  return {knownIds,rows,methods:result.methods || []};
}

