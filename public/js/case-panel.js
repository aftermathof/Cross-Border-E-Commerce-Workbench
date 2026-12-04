import {receiptIssues} from './review-receipt.js';

const lines = value => String(value || '').split(/\r\n?|\n/u).map(v => v.trim()).filter(Boolean);

function ownLink(value, market) {
  try {
    const url = new URL(value);
    const domain = market === 'br' ? 'mercadolivre.com.br' : 'mercadolibre.com.mx';
    if (!['https:', 'http:'].includes(url.protocol) || !(url.hostname === domain || url.hostname.endsWith('.' + domain))) return;
    const offerIds = [url.searchParams.get('item_id'), url.searchParams.get('itemId'), url.searchParams.get('wid'),
      url.searchParams.get('pdp_filters')?.match(/(?:^|[|,;\s])item_id:(ML[BM]-?\d+)\b/iu)?.[1]]
      .filter(v => /^ML[BM]-?\d+$/iu.test(v || '')).map(v => v.replace('-', '').toUpperCase());
    if (offerIds.length) {
      if (new Set(offerIds).size === 1 && offerIds[0].startsWith(market === 'br' ? 'MLB' : 'MLM'))
        return url.href;
      return;
    }
    const ids = [...new Set([...decodeURIComponent(url.pathname + url.search + url.hash)
      .matchAll(/(?<![a-z0-9])(ML[BM])-?(\d+)(?![a-z0-9])/igu)].map(m => m[1].toUpperCase() + m[2]))];
    if (ids.length === 1 && ids[0].startsWith(market === 'br' ? 'MLB' : 'MLM')) return url.href;
  } catch { /* A partial or ambiguous link stays available for manual entry. */ }
}

export function confirmedOwnListing(book) {
  if (book.project.flow !== 'complete' || book.pendingChanges || book.externalDirty) return null;
  const listing = {};
  for (const [stage, sheet] of [['title','标题'], ['points','五点'], ['description','详细描述']]) {
    const row = (book.sheets[sheet] || []).find(item => item.id === 'current');
    if (book.stages[stage]?.status !== 'confirmed' || !row?.text?.trim()) return null;
    listing[stage] = row.text;
  }
  return listing;
}

export function matchesArchivedCopy(listing, snapshot) {
  if (snapshot?.title !== listing.title.trim() || snapshot.description !== listing.description.trim()) return false;
  const bullets = lines(listing.points);
  return Array.isArray(snapshot.bullets) && snapshot.bullets.length === bullets.length &&
    bullets.every((bullet, index) => bullet === snapshot.bullets[index]);
}

function existingOwnUrl(book) {
  const record = (book.sheets.案例引用 || []).findLast(row => row.kind === 'own' && row.status === '已入库');
  if (record) return record.url ?? record.finalListing?.url ?? '';
  const project = book.project;
  const market = project.market.toLowerCase();
  const candidates = [project.url, project.productUrl, project.listingUrl, project.sourceUrl];
  const ownLabel = /(?:本品|本产品|自家商品)(?:商品|上线|在售|销售)?(?:链接|URL)|实际在售链接/iu;
  for (const row of book.sheets.本品资料 || []) {
    if (row.confirmed === false) continue;
    for (const line of lines(row.value)) {
      const value = ownLabel.test(row.field) ? line : line.match(/(?:本品(?:在售)?链接|自家商品链接)\s*[：:]?\s*(https?:\/\/[^\s，。；]+)/iu)?.[1];
      candidates.push(value);
    }
  }
  const urls = [...new Set(candidates.map(value => ownLink(value, market)).filter(Boolean))];
  return urls.length === 1 ? urls[0] : '';
}

export function archivePanel({book, listing, content, action, el, btn, box, confirmationRow}) {
  const panel = box(content, '本品入库');
  const groups = el('dl');
  groups.className = 'product-sections';
  panel.append(groups);
  function group(label, value) {
    const row = el('div');
    const detail = el('dd');
    detail.append(value);
    const term = el('dt');
    term.append(label);
    row.append(term, detail);
    groups.append(row);
  }
  const project = book.project;
  const category = [...new Set([project.localName, project.categoryName, project.categoryId].filter(Boolean))].join(' · ');
  group('品类', el('p', category));
  group('价格', el('p', project.price + ' ' + project.currency));
  group('标题', el('p', listing.title));
  const bullets = el('ol');
  for (const item of lines(listing.points)) bullets.append(el('li', item));
  group('五点描述', bullets);
  group('详细描述', el('p', listing.description));
  const label = el('label','商品链接');
  label.append(el('br'), '（可选）');
  const url = el('input');
  url.id = 'own-product-url';
  label.htmlFor = url.id;
  url.type = 'url';
  url.value = existingOwnUrl(book);
  group(label, url);
  const controls = confirmationRow(panel);
  const record = (book.sheets.案例引用 || []).findLast(row => row.kind === 'own' && row.status === '已入库');
  const copyVersion = [['title','标题'], ['points','五点'], ['description','详细描述']].map(([stage,sheet]) =>
    ((book.sheets[sheet] || []).find(row => row.id === 'current')?.version || stage) + '@' + book.stages[stage].revision
  ).join('/');
  if (record) {
    const issues = receiptIssues(record, book.sheets.本品复盘);
    if (issues.size) {
      panel.append(el('h3', '上次入库复盘'));
      for (const message of issues.values()) panel.append(el('p', message));
      btn(panel, '重试复盘', () => action('caseReviewOwn', {recordId:record.id, failedOnly:true}));
    }
    const notice = el('div');
    notice.className = 'own-archive-notice';
    if (record.copyVersion === copyVersion && matchesArchivedCopy(listing, record.finalListing) &&
        record.price === project.price && record.priceCurrency === project.currency &&
        record.categoryId === project.categoryId && record.market === project.market.toLowerCase()) {
      const saved = el('p','本项目曾将此稿入库');
      notice.append(saved);
      const checkLink = () => { saved.hidden = url.value.trim() !== (record.url || ''); };
      checkLink();
      url.addEventListener('input', checkLink);
    }
    notice.append(el('p', '再次确认入库会用上方定稿更新品类库中的商品页。'));
    content.append(notice);
  }
  btn(controls, '确认本品入库', () => action('caseArchiveOwn', {
    confirmed:true, url:url.value.trim(), expectedRevision:book.revision
  }), true);
}
