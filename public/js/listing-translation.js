import { rejectedBlueIds } from './blue-selection.js';

const summaryFields = ['标题', '页面要点'];
const listingFields = [...summaryFields, '详细描述'];

export function isAmazonListing(row) {
  const platform = String(row.平台 || row.platform || '');
  const url = URL.parse(row.链接 || row.url || '');
  return Boolean(/amazon|亚马逊/i.test(platform) || row.ASIN || row.collector==='amazon' ||
    String(row.商品身份 || '').startsWith('amazon:asin:') ||
    (url && /(?:^|\.)amazon\.com$/i.test(url.hostname)));
}

export function fieldsFor(row) {
  return isAmazonListing(row) ? summaryFields : listingFields;
}
const hasText = value => typeof value === 'string' && value.trim().length > 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hasChinese = value => hasText(value) && /\p{Script=Han}/u.test(value);

export function validTranslation(original, text) {
  if (Array.isArray(original)) {
    return original.length > 0 && Array.isArray(text) && text.length === original.length && text.every(hasChinese);
  }
  return hasText(original) && hasChinese(text);
}

export function isCurrentTranslation(original, translation) {
  return same(translation?.source, original) && validTranslation(original, translation?.text);
}


export function pendingFields(row) {
  return fieldsFor(row).filter(field => {
    const original = row[field];
    const hasOriginal = Array.isArray(original) ? original.some(hasText) : hasText(original);
    return hasOriginal && !isCurrentTranslation(original, row.中文译文?.[field]);
  });
}

export function translationListings(book) {
  const batch = book.project.batch;
  const rejected=rejectedBlueIds(book);
  const marks = (book.sheets.采集进度 || []).filter(r => r.batch === batch && !r.kind);
  const attempts = new Map(marks.map(r => [r.source,r.attempt || '']));
  return Object.fromEntries(['官网竞品','蓝鲸候选'].map(sheet => [
    sheet, (book.sheets[sheet] || []).filter(r => r.batch === batch && !r.superseded &&
      (sheet!=='蓝鲸候选' || !rejected.has(r.商品ID)) &&
      (!r.collector || (r.attempt || '') === (attempts.get(r.collector) || '')))
  ]));
}
