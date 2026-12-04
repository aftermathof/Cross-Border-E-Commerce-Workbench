import { countChars, fail, json, normalized, oneLine } from '../../lib/utils.js';
import { validateListingNumbers } from '../../lib/listing-numbers.js';

export const settings = await json(new URL('./config.json', import.meta.url));

function translatedPhrases(text, rows) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).flatMap(row => {
    const term = oneLine(row?.term);
    const zh = oneLine(row?.zh);
    const key = normalized(term);
    if (!key || seen.has(key) || !normalized(text).includes(key) || !/[\p{Script=Han}]/u.test(zh) ||
        /^(?:待核对|de|do|da|a|o|e|para|con|com|el|la|y|\d+(?:[.,]\d+)?)$/iu.test(term)) return [];
    seen.add(key);
    return [{ term, zh }];
  });
}

// Compare full identifiers, ignoring case, accents, spaces and model-code separators.
function rejectListingIdentifiers(raw, facts) {
  const identifiers = new Set(['Cozechic', 'Supersonic']);
  const fieldsIn = value => String(value || '').split(/[\r\n;；]+/u).map(line => {
    const match = /^\s*(.+?)\s*(?:[:：=]|\s[—–-]\s)\s*(.+)$/u.exec(line);
    return match ? {field:match[1], value:match[2]} : {};
  });
  const rows = Array.isArray(facts) ? facts.filter(row => row.confirmed !== false)
    .flatMap(row => [row, ...fieldsIn(row.value)]) : fieldsIn(facts);
  for (const {field, value} of rows) {
    if (!/^(?:产品|商品|本品)?(?:品牌(?:名|名称)?|型号(?:名称)?|系列(?:名|名称)?)$|^(?:brand(?: name)?|marca|modelo|model(?: name| number)?|s[eé]rie|series)$/iu.test(String(field || '').trim())) continue;
    for (const term of String(value || '').split(/[,，;；、/|]/u)) {
      if (term.trim() && !/^(?:无|未知|通用|无品牌|不适用|generic|gen[eé]ric[oa]|sem marca|sin marca|unknown)$/iu.test(term.trim())) identifiers.add(term.trim());
    }
  }
  const fold = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const outputs = [raw.text, raw.zh, ...(Array.isArray(raw.roles) ? raw.roles.flatMap(row => [row?.term, row?.zh]) : [])].map(fold);
  for (const id of identifiers) {
    const pieces = fold(id).match(/[\p{L}\p{N}]+/gu);
    if (!pieces) continue;
    const pattern = pieces.join('[\\s._–—-]*');
    const latin = '[\\p{Script=Latin}\\p{N}]';
    const start = /^[\p{Script=Latin}\p{N}]/u.test(pieces[0]) ? '(?<!' + latin + ')' : '';
    const end = /[\p{Script=Latin}\p{N}]$/u.test(pieces.at(-1)) ? '(?!' + latin + ')' : '';
    if (outputs.some(text => new RegExp(start + pattern + end, 'u').test(text)))
      fail(400, '标题不得使用品牌或型号「' + id + '」。请改用买家会检索的品类、用途或有依据的规格，并同步中文和词组释义。');
  }
}

export function validateTitle(raw, category, facts, market) {
  const text = oneLine(raw?.text);
  const zh = oneLine(raw?.zh);
  if (!text || !/[\p{Script=Han}]/u.test(zh) || countChars(text) < settings.minChars || countChars(text) > settings.maxChars || /[\p{Script=Han}]/u.test(text)) {
    fail(400, '请填写目标语言标题和中文对照，目标语言标题须为 195–200 字符。');
  }
  if (/\b(?:cabo|fio|cable|cord[oó]n)\s+(?:(?:de|com|con)\s+)?\d+(?:[.,]\d+)?\s*(?:cm|mm|m)\b|\b(?:peso|pesa)\s+(?:(?:de|do produto|del producto|líquido|neto)\s+)*\d+(?:[.,]\d+)?\s*(?:kg|g)\b/iu.test(text)) {
    fail(400, '请将线长、自重移至五点描述，标题优先写买家需求。');
  }
  validateListingNumbers(text, market);
  rejectListingIdentifiers(raw, facts);
  return { text, zh, count: countChars(text), limit: settings.maxChars, roles: translatedPhrases(text, raw.roles) };
}
