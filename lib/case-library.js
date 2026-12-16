import { imageCategories } from '../public/js/image-categories.js';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runWorkbookPython } from './project-workbook.js';
import { productIdentity, matchesRankingPrice } from './product-identity.js';
import { inPriceBand } from './workbench-prices.js';
import { archiveStages, hasMethod } from '../public/js/review-receipt.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const script = join(root, 'skills', 'case-library', 'scripts', 'workbook.py');
export const caseLibraryDirectory = () => resolve(process.env.WORKBENCH_CASES_DIR || join(root, '案例库'));
const markets = { br: '巴西', mx: '墨西哥' };
const currencies = {br:'BRL', mx:'MXN'};
const stages = new Set(['title', 'images', 'bullets', 'description']);

function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { code: 'INVALID_CASE', status: 400 });
}

function text(value) { return typeof value === 'string' ? value.trim() : ''; }
function strings(values) {
  check(values == null || (Array.isArray(values) && values.every(v => typeof v === 'string')), '内容列表格式无效');
  return [...new Set((values || []).map(text).filter(Boolean))];
}

function category(p, needsName) {
  check(Object.hasOwn(markets, p.market), '请选择巴西或墨西哥');
  check(/^[A-Za-z0-9-]{1,80}$/u.test(text(p.categoryId)), '缺少有效的末级类目 ID');
  if (needsName) check(text(p.categoryName), '缺少末级类目的中文名称');
}

function points(rows) {
  check(Array.isArray(rows), '请提供借鉴点列表');
  const reserved = new Set(rows.map(row => text(row?.id)).filter(Boolean));
  let next = 1;
  const result = rows.map(row => {
    check(row && typeof row === 'object', '借鉴点格式无效');
    const parts = strings(row.stages);
    check(text(row.text) && text(row.scope) && parts.length && parts.every(s => stages.has(s)),
      '每项借鉴点需包含写法、适用范围及使用环节');
    while (reserved.has('P' + next)) next++;
    const point = { id: text(row.id) || 'P' + next++, text: text(row.text), scope: text(row.scope), stages: parts };
    if (row.functions?.length) point.functions = strings(row.functions);
    if (row.uses?.length) point.uses = strings(row.uses);
    return point;
  });
  check(new Set(result.map(row => row.id)).size === result.length, '借鉴点编号重复');
  return result;
}

function checkLink(p, mismatch = '商品链接与稳定商品 ID 不符') {
  let url;
  try { url = new URL(p.url); } catch { throw new Error('需要实际在售的商品链接'); }
  check(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password, '商品链接无效');
  const id = text(p.productId).replace('-', '').toUpperCase();
  const amazon = p.platform === 'amazon-us';
  check(amazon || p.platform === 'mercadolibre', '请选择美客多或 Amazon 美国站');
  const domain = amazon ? 'amazon.com' : p.market === 'br' ? 'mercadolivre.com.br' : 'mercadolibre.com.mx';
  check(url.hostname === domain || url.hostname.endsWith('.' + domain), '商品链接与来源站点不符');
  const linked = productIdentity(p.platform,url.href).split(':').at(-1);
  check(id && linked === id && (amazon || id.startsWith(p.market === 'br' ? 'MLB' : 'MLM')), mismatch);
  return id;
}

function casePrice(p) {
  const priceSource = text(p.priceSource), priceUrl = text(p.priceUrl) || p.url;
  const priceCurrency = text(p.priceCurrency).toUpperCase();
  const verified = ['discounted','current'].includes(p.priceType) && Number.isFinite(p.price)
    && p.price > 0 && priceSource && ['BRL','MXN','USD'].includes(priceCurrency);
  if (p.kind === 'own') {
    check(verified && priceCurrency === currencies[p.market], '请核对项目工作簿中的本品价格与市场币种');
  } else if (verified && p.priceRanking) {
    check(matchesRankingPrice(p), '榜单价格依据与商品市场、末级类目或排名不符');
  } else if (verified) {
    checkLink({...p, url:priceUrl}, '价格证据链接与所选商品 ID 不符');
  }
  return {price:verified ? p.price : null, priceType:verified ? p.priceType : 'unverified',
    priceStatus:verified ? '已核实' : '价格待核实', priceCurrency, priceSource, priceUrl,
    ...(verified && p.kind === 'competitor' && p.priceRanking && {priceRanking:p.priceRanking})};
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value || '')) return false;
  const stamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
}

export function highSalesGroup(peers) {
  const ranked = [...peers].sort((a,b) => b.value - a.value);
  if (ranked.length < 2 || ranked[0].value === ranked.at(-1).value) return [];
  const cutoff = ranked[Math.ceil(ranked.length / 5) - 1].value;
  return ranked.filter(row => row.value >= cutoff && row.value > ranked.at(-1).value);
}

export function leadingSalesBadge(raw) {
  if (!/(?:best[\s-]*sellers?|m[aá]s vendidos?|mais vendidos?|ventas m[aá]s altas|畅销|销售排名|销量排名)/iu.test(raw || '')) return false;
  const position = String(raw).match(/(?:#|第\s*|\bn[oº°]\.?\s*|\brank(?:ed)?\s*[:：]?|排名\s*[:：]?)\s*(\d[\d,.]*)|(\d+)\s*(?:[º°]|\.\s*º|位|名|(?:en|em)\s)/iu);
  if (!position) return !/(?:\brank\b|排名)/iu.test(raw);
  const value = Number((position[1] || position[2]).replace(/[.,]/gu,''));
  return value >= 1 && value <= 10;
}

function verifyOwn(p, snapshot) {
  check(p.platform === 'mercadolibre', '本品案例须对应目标市场');
  check(text(p.projectId) && Number.isSafeInteger(p.projectRevision) && p.projectRevision >= 0, '缺少本品工作簿或版本');
  const v = p.ownVersion || {};
  check(v.confirmed === true && text(v.id), '需要项目工作簿中的最终确认版本');
  for (const stage of p.stage ? [p.stage] : Object.keys(archiveStages)) {
    const matches = stage === 'bullets' ? JSON.stringify((v.bullets || []).map(text)) === JSON.stringify(snapshot.bullets) :
      text(v[stage]) === snapshot[stage];
    check(matches, '入库文案与项目最终确认稿不匹配');
  }
}

function prepareSnapshot(p, imageOnly = false) {
  category(p, true);
  check(['competitor', 'own'].includes(p.kind), '请选择竞品或自家案例');
  check(p.bullets == null || (Array.isArray(p.bullets) && p.bullets.every(v => typeof v === 'string')), '官网要点需逐条填写');
  check(p.gaps == null || (typeof p.gaps === 'object' && !Array.isArray(p.gaps)
    && Object.values(p.gaps).every(v => text(v))), '快照缺项需逐字段说明实际原因');
  const own = p.kind === 'own';
  const stage = p.stage;
  if (stage != null) {
    check(Object.hasOwn(archiveStages,stage), '请选择标题、五点或详细描述入库');
    check(stage !== 'description' || p.platform !== 'amazon-us', 'Amazon 美国站参考不采详细描述');
  }
  const url = text(p.url);
  const projectId = own && text(p.projectId);
  const legacyId = projectId && /^(?:mercadolibre:ML[BM]\d+|own:[a-f0-9]{32})$/u.test(p.previousCaseId || '') ? p.previousCaseId : '';
  const projectUid = own && text(p.projectUid);
  check(!projectUid || /^[a-f0-9]{32}$/u.test(projectUid), '本品项目的持久标识无效');
  const projectKey = projectUid || (projectId ? createHash('sha256').update(projectId).digest('hex').slice(0, 32) : '');
  const productId = url || !own ? checkLink(p) : projectId;
  check(productId, '缺少本品项目标识');
  const id = legacyId || (projectKey ? 'own:' + projectKey : p.platform + ':' + productId);
  const snapshot = { kind: p.kind, platform: p.platform, productId, id,
    market: p.market, categoryId: p.categoryId, categoryName: text(p.categoryName), localName:text(p.localName), title: text(p.title),
    url, sourceEvidence: text(p.sourceEvidence) || (own ? '项目最终确认稿' : ''), bullets: (p.bullets || []).map(text).filter(Boolean),
    description: text(p.description), gaps: p.gaps || {}, images: p.images || [],
    parameters: strings(p.parameters), functions: strings(p.functions), uses: strings(p.uses), ...casePrice(p) };
  if (!imageOnly) check(snapshot.sourceEvidence && (stage ? snapshot[stage]?.length : snapshot.title), '缺少所选栏目的原文或来源证据');
  check(Array.isArray(snapshot.images) && snapshot.images.every(i => ['gallery', 'detail'].includes(i.role)
    && (text(i.path) || text(i.url))), '每张图需注明来源及主轮播图或详情图类型');
  const amazonCompetitor = p.kind === 'competitor' && p.platform === 'amazon-us';
  if (amazonCompetitor) {
    snapshot.images = snapshot.images.filter(i => i.role === 'gallery');
    snapshot.description = '';
  }
  for (const key of stage || imageOnly ? [] : amazonCompetitor ? ['bullets'] : ['bullets','description']) {
    check(snapshot[key].length || text(snapshot.gaps[key]), '快照缺少 ' + key + '，请说明原页缺项或采集失败原因');
  }
  if (p.listingDate) {
    check(validDate(p.listingDate) && text(p.listingDateSource), '上架日期需提供链接上架时间及来源');
    snapshot.listingDate = p.listingDate; snapshot.listingDateSource = text(p.listingDateSource);
  }
  if (p.kind === 'own') {
    if (imageOnly) {
      check(p.platform === 'mercadolibre' && projectId, '本品图片缺少项目标识');
    } else {
      verifyOwn(p, snapshot);
      snapshot.versionId = p.ownVersion.id;
      snapshot.projectRevision = p.projectRevision;
    }
    snapshot.projectId = projectId;
    if (projectUid) snapshot.projectUid = projectUid;
  } else {
    if (p.salesEvidence?.raw && p.salesEvidence?.source) snapshot.salesEvidence = p.salesEvidence;
    if (p.salesComparisonEvidence?.raw && p.salesComparisonEvidence?.source)
      snapshot.salesComparisonEvidence = p.salesComparisonEvidence;
    if (p.selectedVariants?.length) snapshot.selectedVariants = strings(p.selectedVariants);
    if (text(p.offerId)) snapshot.offerId = text(p.offerId);
  }
  snapshot.sourceLabel = own && !url ? '项目最终确认稿' : p.platform === 'amazon-us' ? 'Amazon 美国站参考' : '美客多' + markets[p.market];
  const proposed = p.kind === 'own' ? p.points : [];
  snapshot.points = points(proposed || []).flatMap(point => {
    const applicableStages = point.stages.filter(stage => stage !== 'description' || snapshot.description);
    return applicableStages.length ? [{ ...point, stages: applicableStages }] : [];
  });
  if (stage) {
    for (const key of Object.keys(archiveStages)) if (key !== stage) delete snapshot[key];
    snapshot.gaps = {};
    snapshot.points = snapshot.points.filter(point => point.stages.includes(stage)).map(point => ({...point,stages:[stage]}));
  }
  if (imageOnly) {
    for (const key of Object.keys(archiveStages)) delete snapshot[key];
    snapshot.archivedStages = [];
    snapshot.gaps = {};
    snapshot.points = [];
    snapshot.sourceEvidence = text(p.sourceEvidence) || (own ? '本品确认图' : url);
  }
  return snapshot;
}

export function caseSectionForStage(snapshot, stage) {
  if (stage === 'title') return { section: '商品标题', excerpt: text(snapshot.title) };
  if (stage === 'bullets') return { section: '页面要点', excerpt: (snapshot.bullets || []).join('\n') };
  if (stage === 'description') {
    if (snapshot.kind === 'competitor' && snapshot.platform === 'amazon-us') return {};
    const section = snapshot.platform === 'amazon-us' ? 'Product Description / A+' :
      snapshot.market === 'mx' ? 'Descripción' : 'Descrição';
    return { section, excerpt: text(snapshot.description) };
  }
  return {};
}

export function referencePoints(c, stage) {
  if (!stage || (c.kind === 'own' && (c.points || []).some(point => point.stages?.includes(stage)))) return c.points || [];
  const {section,excerpt} = caseSectionForStage(c,stage);
  if (!excerpt) return [];
  return [{id:'source-'+stage,text:section+'原文',scope:'使用时结合本品分析',stages:[stage]}];
}

export function selectCases(cases, p) {
  check(!p.stage || stages.has(p.stage), '案例使用环节无效');
  const explicit = p.selectedIds !== undefined;
  const ids = explicit ? strings(p.selectedIds) : [];
  const uses = strings(p.uses), functions = strings(p.functions);
  function fits(a, b) {
    const norm = s => s.toLocaleLowerCase().trim();
    return !a.length || !b.length || a.some(x => b.some(y => norm(x).includes(norm(y)) || norm(y).includes(norm(x))));
  }
  return cases.flatMap(c => {
    if (c.archivedImages?.length && !Object.keys(archiveStages).some(stage=>c[stage]?.length) && p.stage !== 'images') return [];
    if (p.stage && Object.hasOwn(archiveStages,p.stage) && !caseSectionForStage(c, p.stage).excerpt) return [];
    const unpublishedLegacy = p.stage && c.kind === 'own' && !c.url && c.price == null;
    if (explicit ? ![c.id,...(c.aliases || [])].some(id => ids.includes(id)) : !fits(uses, c.uses) || !fits(functions, c.functions)
      || (p.price > 0 && !unpublishedLegacy && (c.priceStatus !== '已核实' || !c.priceSource || (c.kind !== 'own' && !c.priceUrl) ||
        c.priceCurrency !== currencies[p.market] || !inPriceBand(c.price,p.price)))) return [];
    const relevant = referencePoints(c,p.stage).filter(pt => (!p.stage || pt.stages.includes(p.stage))
      && (explicit || (fits(functions, pt.functions || []) && fits(uses, pt.uses || []))));
    return relevant.length || !p.stage ? [{ ...c, points: relevant }] : [];
  });
}

export async function runCaseAction(action, p = {}, options = {}) {
  const casesDir = resolve(options.casesDir || caseLibraryDirectory());
  const invoke = (body, op = action) => runWorkbookPython(script, [op], { ...body, casesDir });
  if (action === 'readCaseImage') {
    category(p, false);
    check(text(p.caseId) && text(p.imageKey), '请选择库内商品及图片');
    return invoke({market:p.market,categoryId:p.categoryId,caseId:p.caseId,imageKey:p.imageKey});
  }
  if (action === 'setCaseImage' || action === 'caseImageStatus') {
    const snapshot = prepareSnapshot({...p,stage:undefined,images:[],points:[],gaps:{},bullets:[]},true);
    const request = {market:snapshot.market, categoryId:snapshot.categoryId, snapshot};
    if (action === 'caseImageStatus') return invoke(request);
    const imageKey = text(p.imageKey);
    check(imageKey && imageKey.length <= 512 && typeof p.present === 'boolean', '请指定图片标识和入库或出库操作');
    const imageData = Buffer.isBuffer(p.imageData) ? p.imageData.toString('base64') : p.imageData;
    if (p.present) check(typeof imageData === 'string' && imageData.length, '缺少所选图片文件');
    const location = {};
    if (p.position != null) {
      check(Number.isSafeInteger(p.position) && p.position>=1,'目标图位应为正整数');
      location.position = p.position;
    }
    if (p.galleryPosition != null) {
      check(Number.isSafeInteger(p.galleryPosition) && p.galleryPosition>=1,'竞品图序应为正整数');
      location.galleryPosition = p.galleryPosition;
    }
    if (p.imageCategory != null) {
      check(imageCategories.includes(p.imageCategory),'请选择有效的图片类型');
      location.imageCategory = p.imageCategory;
    }
    return invoke({...request,imageKey,present:p.present,
      ...(!p.present && text(p.sha256) ? {sha256:text(p.sha256)} : {}),
      ...(p.present && {
        imageData,...location,caption:text(p.caption),source:text(p.source),prompt:text(p.prompt)
      })
    });
  }
  if (action === 'workbookPath') {
    category(p, false);
    return invoke({ market: p.market, categoryId: p.categoryId });
  }
  if (action === 'methodMigrate') {
    category(p, false);
    return invoke({market:p.market,categoryId:p.categoryId,sources:p.sources || []});
  }
  if (action === 'list' || action === 'ownArchive' || action === 'select') {
    category(p, false);
    const result = await invoke({ market: p.market, categoryId: p.categoryId });
    return action === 'select' ? {
      cases:selectCases(result.cases, p),
      methods:(result.methods || []).filter(method => hasMethod(method) && (!p.stage || method.stage === p.stage))
    } : result;
  }
  if (['methodList','methodUpsert','methodPruneEmpty'].includes(action)) {
    category(p, false);
    if (action === 'methodList') {
      check(!p.stage || ['title','bullets','description'].includes(p.stage), '请选择有效的复盘栏目');
      return invoke({market:p.market, categoryId:p.categoryId, stage:p.stage});
    }
    return invoke({market:p.market, categoryId:p.categoryId, categoryName:p.categoryName,
      localName:p.localName, method:p.method});
  }
  if (['remove','removeCompetitorSection','removeOwnSection'].includes(action)) {
    category(p, false);
    check(/^(?:amazon-us:[A-Z0-9]{10}|mercadolibre:ML[BM]\d+|own:[a-f0-9]{32})$/u.test(p.id || ''), '请选择一个库内商品');
    if (action !== 'remove') check(Object.hasOwn(archiveStages,p.stage), '请选择具体出库栏目');
    if (action === 'removeOwnSection') check(text(p.projectId), '缺少本品项目标识');
    return invoke({market:p.market, categoryId:p.categoryId, id:p.id,...(action !== 'remove' && {stage:p.stage}),
      ...(action === 'removeOwnSection' && {projectId:p.projectId,projectUid:p.projectUid})});
  }
  if (action === 'archiveCompetitor') {
    category(p, true);
    check(p.kind === 'competitor', '此操作仅用于竞品');
    const snapshot = prepareSnapshot(p);
    snapshot.images = snapshot.images.map(i => ({role:i.role,source:i.url || basename(i.path)}));
    return invoke({market:p.market,categoryId:p.categoryId,snapshot,stage:p.stage,onlyIfAbsent:p.onlyIfAbsent === true});
  }
  if (action === 'archiveOwn') {
    check(p.kind === 'own', '此操作仅用于本品');
    const snapshot = prepareSnapshot({...p,images:[]});
    return invoke({market:snapshot.market,categoryId:snapshot.categoryId,snapshot,stage:p.stage});
  }
  throw new Error('案例库操作无效');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    check(!['archiveCompetitor','archiveOwn','setCaseImage'].includes(process.argv[2]), '请从项目工作台确认入库');
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/u, '');
    console.log(JSON.stringify(await runCaseAction(process.argv[2], JSON.parse(raw || '{}'))));
  } catch (error) {
    console.error(JSON.stringify({ error: { code: error.code || 'CASE_ERROR', message: error.message } }));
    process.exitCode = 1;
  }
}
