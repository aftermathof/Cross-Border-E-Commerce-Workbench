import { runCaseAction, highSalesGroup, leadingSalesBadge } from './case-library.js';
import { productIdentity } from './library-research.js';
import { rejectedBlueIds } from '../public/js/blue-selection.js';

const text = v => typeof v === 'string' ? v.trim() : '';
const list = v => Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.trim()) : text(v).split('\n').map(s => s.trim()).filter(Boolean);
const unknownPeriod = v => !text(v) || /未知|未显示|不详|unknown|n\/a/iu.test(v);
const normalizeId = id => String(id || '').replace(/-/gu,'').toUpperCase();
const market = p => String(p.market).toLowerCase();
const fromLibrary = row => row.collector ? row.collector === 'library' : row.来源 === '品类案例库' || Boolean(row.案例ID);

function preferredRow(candidate, previous) {
  if (!previous) return true;
  if (fromLibrary(candidate) !== fromLibrary(previous)) return !fromLibrary(candidate);
  const date = String(candidate.采集时间 || '').localeCompare(String(previous.采集时间 || ''));
  return date > 0 || (!date && String(candidate.id) > String(previous.id));
}

function referenceKey(row) {
  const platform = row.平台 === 'Amazon' || row.ASIN ? 'amazon' : 'mercado';
  return row.商品身份 || productIdentity(platform,row.链接,row.商品ID || row.ASIN) || row.链接 || row.id;
}

function stableLink(row, platform, site, id) {
  let u;
  try { u = new URL(row.链接); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const domain = platform === 'amazon-us' ? 'amazon.com' : site === 'br' ? 'mercadolivre.com.br' : 'mercadolibre.com.mx';
  if (u.hostname !== domain && !u.hostname.endsWith('.' + domain)) return false;
  return productIdentity(platform,u.href).split(':').at(-1) === id;
}

function count(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/u.test(text(value))) return null;
  return count(Number(value.replaceAll(',','')));
}

function listingDate(row) {
  const raw = text(row.上架日期);
  if (!raw) return '';
  const iso = /^\d{4}-\d{2}-\d{2}$/u.test(raw);
  if (!iso && !/^[a-z]+\s+\d{1,2},?\s+\d{4}$/iu.test(raw)) return '';
  const stamp = Date.parse(iso ? raw + 'T00:00:00Z' : raw + ' UTC');
  return Number.isFinite(stamp) ? new Date(stamp).toISOString().slice(0,10) : '';
}

function observedSales(row) {
  const value = count(row.销量);
  return {value,raw:row.销量原文 || '',period:row.销量周期 || '',scope:row.销量作用范围 || '',
    source:row.销量证据位置 || row.证据位置 || row.链接,
    unit:row.数值口径 || (value === null ? '' : row.销量原文?.includes('+') ? '下限' : '页面显示值'),
    origin:'官网',capturedAt:row.采集时间 || ''};
}

function isOffer(row) {
  if (row.商品身份) return row.商品身份 === 'mercado:offer:' + normalizeId(row.商品ID);
  return row.销量作用范围 === '商品链接' && !/\/p\//iu.test(new URL(row.链接).pathname);
}

function blueMeasurements(row, reference) {
  if (!reference || !isOffer(row)) return [];
  // A shared catalog page and a reseller offer have different sales denominators.
  if (reference.价格核对状态 !== '已核实' || !String(reference.官网核实字段 || '').includes('报价 ID')) return [];
  if (!reference.蓝鲸页面 || !(reference.蓝鲸页码 || reference.导出SHA256)) return [];
  const source = [reference.蓝鲸页面, '商品 ' + reference.商品ID,
    reference.蓝鲸页码 && '页 ' + reference.蓝鲸页码,reference.导出SHA256].filter(Boolean).join(' · ');
  return [7,30,60,90].flatMap(days => {
    const period = days + '天销量', v = reference[period], value = count(v);
    if (value === null) return [];
    return [{value,raw:period + ' ' + v,period,scope:'同一报价',unit:'蓝鲸参考值',origin:'蓝鲸',source,
      capturedAt:reference.采集时间,officialRaw:row.销量原文 || '',officialSource:row.销量证据位置 || row.证据位置 || row.链接}];
  });
}

function rankEvidence(row, project, platform) {
  const raw = [text(row.畅销标记), text(row.销量排名原文)].filter(Boolean).join(' · ');
  if (!leadingSalesBadge(raw)) return null;
  const localLeaf = String(project.localPath || '').split(/[›>]/u).at(-1)?.trim();
  const categoryNames = [project.categoryName,project.localName,localLeaf,row.已核实同类榜单名称].map(text).filter(Boolean);
  const labeledCategory = text(row.榜单类目ID);
  if (labeledCategory ? labeledCategory !== project.categoryId : !categoryNames.some(name => raw.toLowerCase().includes(name.toLowerCase()))) return null;
  const period = '官方细类榜单（平台展示时点）';
  const source = row.榜单证据位置 || row.证据位置 || row.链接;
  return {type:'platform-ranking', period, raw, source, scope:'平台官网细类榜单',capturedAt:row.采集时间,
    officialRaw:row.销量原文 || '',officialSource:row.销量证据位置 || row.链接,rankingCategoryId:project.categoryId,
    comparison:{platform,market:platform === 'amazon-us'?'us':market(project),categoryId:project.categoryId,
      period,basis:'官网同细类畅销标识或销量前列排名：' + raw + '。证据 ' + source}};
}

function competitorItems(book, rows, blue) {
  const project = book.project, site = market(project);
  const refs = new Map(blue.filter(r => (!r.batch || r.batch === project.batch)
    && r.查询类目ID === project.categoryId && (!r.真实类目ID || r.真实类目ID === project.categoryId)
    && String(r.站点).toUpperCase() === (site === 'br'?'MLB':'MLM')).map(r => [normalizeId(r.商品ID),r]));
  const items = new Map();
  for (const row of rows) {
    if ((row.batch && row.batch !== project.batch) || (row.类目ID && row.类目ID !== project.categoryId) ||
      !text(row.标题)) continue;
    const platform = row.平台 === 'Amazon' ? 'amazon-us' : row.平台 === '美客多' ? 'mercadolibre' : '';
    const productId = normalizeId(row.商品ID || row.ASIN);
    if (!platform || !productId || row.站点?.toLowerCase() !== (platform === 'amazon-us'?'us':site) || !stableLink(row,platform,site,productId)) continue;
    const id = platform + ':' + productId;
    if (!preferredRow(row,items.get(id)?.row)) continue;
    const catalogSalesOnOffer = platform === 'mercadolibre' && isOffer(row) && row.销量作用范围 === '目录商品页';
    const observed = observedSales(row);
    const official = !catalogSalesOnOffer && observed.value !== null && observed.raw && observed.scope &&
      !unknownPeriod(observed.period) ? observed : null;
    const measurements = official ? [official] : [];
    if (platform === 'mercadolibre') {
      const canonicalPeriod = value => String(value).trim().replace(/^近/u,'').replace(/(?:天销量|日销量|天|日|d)$/iu,'d');
      measurements.push(...blueMeasurements(row,refs.get(productId)).filter(m =>
        !official || canonicalPeriod(m.period) !== canonicalPeriod(official.period)));
    }
    items.set(id,{id,platform,productId,row,observed,measurements,evidence:rankEvidence(row,project,platform),listed:listingDate(row)});
  }
  const cohorts = new Map();
  for (const item of items.values()) {
    for (const sale of item.measurements) {
      const key = JSON.stringify([item.platform,sale.origin,sale.period,sale.scope,sale.unit]);
      if (!cohorts.has(key)) cohorts.set(key,[]);
      cohorts.get(key).push({item,...sale});
    }
  }
  for (const group of cohorts.values()) {
    const peers = group.map(({item,raw,value,source}) => ({productId:item.productId,raw,value,source}));
    for (const {item,...sale} of highSalesGroup(group)) {
      if (item.evidence) continue;
      const rank = 1 + peers.filter(other => other.value > sale.value).length;
      item.evidence = {...sale,comparison:{platform:item.platform,market:item.platform === 'amazon-us' ? 'us' : site,
        categoryId:project.categoryId,period:sale.period,peers,
        basis:sale.origin+'同细类、同周期、同作用范围的 '+peers.length+' 个商品中，按'+sale.unit+'列第 '+rank+
          '，进入本批前 20%（含并列）。商品及数值 '+peers.map(r=>r.productId+' '+r.value).join('、')}};
    }
  }
  return [...items.values()];
}

function snapshot(project, item) {
  const {row,platform,productId} = item;
  const bullets = list(row.页面要点), gallery = list(row.主图及轮播图), details = list(row.详情图);
  const gaps = {};
  const gap = label => label + '，见项目官网竞品快照 ' + row.id + (row.详情覆盖 ? ' · '+row.详情覆盖 : '');
  if (!bullets.length) gaps.bullets = gap('未采到页面要点');
  if (!text(row.详细描述)) gaps.description = gap('未采到详细描述');
  if (!gallery.length) gaps.images = gap('未采到主图或轮播图');
  if (!details.length) gaps.detailImages = gap('未采到详情图');
  return {kind:'competitor',market:market(project),categoryId:project.categoryId,categoryName:project.categoryName,localName:project.localName,
    platform,productId,url:row.链接,title:row.标题,bullets,description:row.详细描述 || '',gaps,
    parameters:list(row.商品参数),functions:list(row.功能),uses:list(row.用途),
    images:[...gallery.map(url=>({url,role:'gallery'})),...details.map(url=>({url,role:'detail'}))],
    listingDate:item.listed,listingDateSource:item.listed ? [row.上架日期原文 || row.上架日期,row.证据位置 || row.链接].join(' · ') : '',
    price:row.折后价, priceType:row.价格核对状态 === '已核实' ? 'current':'unverified',priceCurrency:row.币种,priceSource:row.价格依据,
    ...(platform === 'mercadolibre' && row.榜单证据位置 && row.榜单证据位置 === row.价格证据位置 &&
      {priceRanking:{url:row.榜单证据位置,categoryId:row.榜单类目ID,rank:Number(row.排名)}}),
    priceUrl:row.价格证据位置 || row.链接,selectedVariants:list(row.所选规格),offerId:text(row.报价ID),
    sourceEvidence:[row.证据位置 || row.链接,row.id,row.采集时间,row.匹配依据].filter(Boolean).join(' · '),
    salesEvidence:item.observed,salesComparisonEvidence:item.evidence};
}

export function activeResearchRows(book, sheet) {
  const attempt = source => (book.sheets.采集进度 || []).find(row =>
    row.batch === book.project.batch && row.source === source && row.kind !== 'page')?.attempt || '';
  return (book.sheets[sheet] || []).filter(row =>
    (!row.batch || row.batch === book.project.batch) && !row.superseded &&
    (!row.collector || (row.attempt || '') === attempt(row.collector)));
}

export function competitorReferences(book) {
  const official = activeResearchRows(book, '官网竞品');
  const blue = activeResearchRows(book, '蓝鲸候选');
  const items = competitorItems(book, official, blue);
  const candidateIds = new Set(items.map(item => item.row.id));
  const keys = new Set(official.map(referenceKey));
  const rejected = rejectedBlueIds(book);
  const blueOnly = blue.filter(row => row.匹配依据 && !rejected.has(row.商品ID) && !keys.has(referenceKey(row)));
  const rows = new Map();
  for (const row of [...official, ...blueOnly]) {
    const item = referenceKey(row);
    const prior = rows.get(item);
    if (!prior || (candidateIds.has(row.id) !== candidateIds.has(prior.id)
      ? candidateIds.has(row.id) : preferredRow(row,prior))) rows.set(item, row);
  }
  return [...rows.values()].map(row => {
    const platform = row.平台 === 'Amazon' || row.ASIN ? 'amazon-us' : 'mercadolibre';
    const productId = normalizeId(row.商品ID || row.ASIN);
    return { row, id: productId ? platform + ':' + productId : '', available: candidateIds.has(row.id), reused:fromLibrary(row) };
  });
}

export async function competitorInventory(book, entries, cases) {
  const {market,categoryId} = book.project;
  const {cases:items} = await cases('list',{market:market.toLowerCase(),categoryId});
  const ids = new Map(items.flatMap(item =>
    [item.id, item.platform + ':' + item.productId, ...(item.aliases || [])].map(id => [id,item.id])));
  return entries.map(entry => {
    const match = (entry.reused && ids.get(entry.row.案例ID)) || ids.get(entry.id);
    return {...entry,id:match || entry.id,archived:Boolean(match)};
  });
}

export async function archiveCompetitor({book,data,cases = runCaseAction,save}) {
  const {project} = book;
  const check = (ok, message) => { if (!ok) throw Object.assign(new Error(message), {status:422}); };
  check(data.batch === project.batch, '调研批次已更新，请从当前批次选择商品。');
  const selected = competitorReferences(book).find(item => item.row.id === data.rowId);
  if (selected?.reused) {
    const [entry] = await competitorInventory(book,[selected],cases);
    check(entry.archived, '该品类库快照的原商品已从品类库移除。');
    return {id:entry.id,duplicate:true,book};
  }
  check(selected?.available, '请选择本项目已保存且来源与商品身份可核实的竞品。');
  const selectedRow = selected.row;
  const items = competitorItems(book, activeResearchRows(book, '官网竞品'), activeResearchRows(book, '蓝鲸候选'));
  const item = items.find(entry => entry.row.id === selectedRow.id);
  const payload = snapshot(project,item);
  const result = await cases('archiveCompetitor',payload);
  const record = {id:'case-manual:'+project.batch+':'+item.id,batch:project.batch,kind:'competitor',
    archiveMode:'manual',caseId:result.id,market:payload.market,categoryId:project.categoryId,
    platform:item.platform,productId:item.productId,title:item.row.标题,url:item.row.链接,
    evidence:payload.salesComparisonEvidence || payload.salesEvidence,status:'已入库',workbookPath:result.workbookPath,sheet:result.sheet,
    time:new Date().toISOString()};
  const saved = await save({append:{'案例引用':[record]}});
  check(!saved?.pendingChanges, '商品已写入案例库，项目条件有待确认。确认后可重试同步。');
  return {...result, book:saved};
}
