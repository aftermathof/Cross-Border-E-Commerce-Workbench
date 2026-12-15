import {archiveDisplayMessage,archiveStages,receiptIssues} from './review-receipt.js';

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
    return detail;
  }
  const project = book.project;
  const category = [...new Set([project.localName, project.categoryName, project.categoryId].filter(Boolean))].join(' · ');
  group('品类', el('p', category));
  group('价格', el('p', project.price + ' ' + project.currency));
  const bullets = el('ol');
  for (const item of lines(listing.points)) bullets.append(el('li', item));
  const label = el('label','商品链接');
  label.append(el('br'), '（可选）');
  const url = el('input');
  url.id = 'own-product-url';
  label.htmlFor = url.id;
  url.type = 'url';
  url.value = existingOwnUrl(book);
  group(label, url);
  const records = (book.sheets.案例引用 || []).filter(row => row.kind === 'own' && row.status === '已入库');
  for (const [index,stage] of Object.keys(archiveStages).entries()) {
    const name = archiveStages[stage];
    const key = stage === 'bullets' ? 'points' : stage;
    const detail = group(name,stage === 'bullets' ? bullets : el('p',listing[key]));
    const controls = confirmationRow(detail);
    controls.classList.add('own-archive-actions');
    const record = records.findLast(row => row.stage === stage || (!row.stage && (!row.activeStages || row.activeStages.includes(stage))));
    const sheet = {title:'标题',bullets:'五点',description:'详细描述'}[stage];
    const current = book.sheets[sheet].find(row => row.id === 'current');
    const version = (current.version || key)+'@'+book.stages[key].revision;
    const value = stage === 'bullets' ? lines(listing.points) : listing[key].trim();
    if (record && (record.stage ? record.copyVersion : record.copyVersion?.split('/')[index]) === version &&
        JSON.stringify(record.finalListing?.[stage]) === JSON.stringify(value) &&
        record.price === project.price && record.priceCurrency === project.currency &&
        record.market === project.market.toLowerCase() && record.categoryId === project.categoryId) {
      const saved = el('span','本版已入库');
      saved.className = 'own-archive-notice';
      controls.append(saved);
      const checkLink = () => { saved.hidden = url.value.trim() !== (record.url || ''); };
      checkLink();
      url.addEventListener('input',checkLink);
    }
    btn(controls, name+'入库', () => action('caseArchiveOwn', {
      stage,confirmed:true,url:url.value.trim(),expectedRevision:book.revision
    }), true).dataset.archiveOwn = 'caseArchiveOwn::'+stage;
  }
  for (const record of records) {
    const issues = receiptIssues(record, book.sheets.本品复盘);
    if (issues.size) {
      panel.append(el('h3', (archiveStages[record.stage] || '上次')+'入库复盘'));
      for (const message of issues.values()) panel.append(el('p', archiveDisplayMessage(message,true)));
      btn(panel, '重试复盘', () => action('caseReviewOwn', {recordId:record.id, failedOnly:true}))
        .dataset.archiveOwn = 'caseReviewOwn:'+record.id+':';
    }
  }
}
