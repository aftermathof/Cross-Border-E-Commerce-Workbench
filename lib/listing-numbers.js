import { measurementUnitPattern } from './listing-units.js';

const formats = {
  br: { locale: 'pt-BR', decimal: ',', group: '.', sample: '1.200,5 kg、1,3 kg' },
  mx: { locale: 'es-MX', decimal: '.', group: ',', sample: '1,200.5 kg、1.3 kg' }
};

export function listingNumberGuide(market, {translation=false}={}) {
  const format = formats[String(market).toLowerCase()];
  if (!format) return '';
  return format.locale + ' 发布稿的数量、规格和金额使用千位符「' + format.group + '」、小数符「' + format.decimal +
    '」，例如 ' + format.sample + '。根据已核实的量值排版，保留原数值、精度和单位。型号、版本号、标识和原始证据按原样保存。' +
    (translation ? '中文稿以点作小数符，逐项按目标市场格式转换，不省略数值。' : '遇到千位与小数含义不明的来源，先核实或省略该数值。');
}

function numberInLocale(token, decimal, group, requireGrouping) {
  const parts = token.split(decimal);
  if (parts.length > 2 || (parts.length === 2 && !/^\d+$/u.test(parts[1]))) return;
  const chunks = parts[0].split(group);
  if (chunks.length > 1) {
    if (!/^[1-9]\d{0,2}$/u.test(chunks[0]) || chunks.slice(1).some(s => !/^\d{3}$/u.test(s))) return;
  } else if (!/^\d+$/u.test(chunks[0]) || (requireGrouping && chunks[0].length > 3)) return;
  return Number(chunks.join('') + (parts.length > 1 ? '.' + parts[1] : ''));
}

// Input evidence can use a different locale from the listing. Never grant both readings
// of a single ambiguous token (e.g. 1.234) as numerical evidence.
export function evidenceLocale(fact) {
  return fact.numberLocale || fact.locale || (typeof fact.value === 'number' || /\p{Script=Han}/u.test(fact.value) ? 'zh' : undefined);
}

export function sourceNumber(token, locale) {
  if (/^\d{1,3}(?: \d{3})+(?:[.,]\d+)?$/u.test(token)) token = token.replaceAll(' ', '');
  if (/^[.,]\d+$/u.test(token)) token = '0' + token;
  const br = numberInLocale(token, ',', '.', false);
  const mx = numberInLocale(token, '.', ',', false);
  if (br === mx || mx === undefined) return br;
  if (br === undefined) return mx;
  if (/^(br|pt(?:-br)?)$/iu.test(locale || '')) return br;
  if (/^(mx|es-mx|zh(?:-cn)?|en(?:-us)?)$/iu.test(locale || '')) return mx;
}

export const listingNumericPattern = '(?:\\d+(?:(?:[.,]\\d+)|(?: \\d{3}(?!\\d)))*|[.,]\\d+)';
const quantity = new RegExp('(?<![\\p{L}\\d._/#-])[-+−]?(' + listingNumericPattern + ')','gu');
const measuredUnit = new RegExp('^\\s*'+measurementUnitPattern, 'iu');
const unitOrCount = /^\s*(?:×|(?:x|a)\s+\d|[-–—~]\s*\d|(?:pesos?|reais|brl|mxn|usd|vezes|veces|unidades?|piezas?|peças?|níveis|niveles|velocidades?|modos?)(?![\p{L}\d]))/iu;
const currencyPrefix = /(?:R\$|MX\$|US\$|\$|\b(?:BRL|MXN|USD))\s*$/iu;
const identifierPrefix = /(?:\b(?:bluetooth|usb|wi-?fi|vers[aã]o|versi[oó]n|vers\.?|modelo|model|sku|asin|ip|android|ios|hdmi|displayport)|[#/])\s*$/iu;

export function validateListingNumbers(text, market) {
  const format = formats[String(market).toLowerCase()];
  if (!format) return;
  text = String(text || '').normalize('NFKC');
  for (const match of String(text || '').matchAll(quantity)) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (identifierPrefix.test(before)) continue;
    if (!currencyPrefix.test(before) && !unitOrCount.test(after) && !measuredUnit.test(after)) continue;
    if (numberInLocale(match[1], format.decimal, format.group, true) === undefined)
      throw Object.assign(Error('请核对数值「' + match[0] + '」的 ' + format.locale + ' 写法。' + listingNumberGuide(market)), {status:400});
  }
}
