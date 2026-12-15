import { identifierTerms, assertNoListingIdentifiers } from '../../../public/js/listing-identifiers.js';
import { normalizeMarketingKeyword } from '../../../public/js/keyword-marketing.js';
import { countChars, fail, json, normalized, oneLine } from '../../../lib/utils.js';
import { containsEvidenceNote } from '../../../public/js/selling-selection.js';
import { validateListingNumbers } from '../../../lib/listing-numbers.js';

export const settings = await json(new URL('./config.json', import.meta.url));

function translatedPhrases(text, rows) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).flatMap(row => {
    const term = oneLine(row?.term);
    const zh = oneLine(normalizeMarketingKeyword(row)?.zh);
    const key = normalized(term);
    if (!key || seen.has(key) || !normalized(text).includes(key) || !/[\p{Script=Han}]/u.test(zh) ||
        /^(?:待核对|de|do|da|a|o|e|para|con|com|el|la|y|\d+(?:[.,]\d+)?)$/iu.test(term)) return [];
    seen.add(key);
    return [{ term, zh }];
  });
}

export function validateTitle(raw, category, facts, market, identifiers) {
  const text = oneLine(raw?.text);
  const zh = oneLine(raw?.zh);
  if (!text || !/[\p{Script=Han}]/u.test(zh) || countChars(text) < settings.minChars || countChars(text) > settings.maxChars || /[\p{Script=Han}]/u.test(text)) {
    fail(400, `请填写目标语言标题和中文对照，目标语言标题须为 ${settings.minChars}–${settings.maxChars} 字符。`);
  }
  if (/\b(?:cabo|fio|cable|cord[oó]n)\s+(?:(?:de|com|con)\s+)?\d+(?:[.,]\d+)?\s*(?:cm|mm|m)\b|\b(?:peso|pesa)\s+(?:(?:de|do produto|del producto|líquido|neto)\s+)*\d+(?:[.,]\d+)?\s*(?:kg|g)\b/iu.test(text)) {
    fail(400, '请将线长、自重移至五点描述，标题优先写买家需求。');
  }
  if ([text, zh].some(containsEvidenceNote)) throw Error('发布稿请直接写有依据的规格和使用结果，将资料缺口留在内部底稿。');
  validateListingNumbers(text, market);
  const terms = identifiers || identifierTerms({project:{categoryName:category},sheets:{本品资料:Array.isArray(facts) ? facts : [{value:facts}]}});
  const phrases = Array.isArray(raw.roles) ? raw.roles.flatMap(row=>[row?.term,row?.zh]) : [];
  assertNoListingIdentifiers([text,zh,...phrases],terms,'标题');
  return { text, zh, count: countChars(text), limit: settings.maxChars, roles: translatedPhrases(text, raw.roles) };
}
