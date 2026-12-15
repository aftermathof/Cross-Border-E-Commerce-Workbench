import { countChars, fail, json, oneLine } from '../../../lib/utils.js';
import { validateListingNumbers } from '../../../lib/listing-numbers.js';
import { assertNoListingIdentifiers } from '../../../public/js/listing-identifiers.js';

import { containsSellingAside } from '../../../public/js/selling-selection.js';

export const settings = await json(new URL('./config.json', import.meta.url));

export function validateDescription(raw, count, market, identifiers) {
  if (!Array.isArray(raw?.points) || raw.points.length < settings.minPoints || raw.points.length > settings.maxPoints || (count !== undefined && raw.points.length !== count))
    fail(400, '请填写 ' + (count ?? '5–7') + ' 条描述。');
  const points = raw.points.map((point, index) => {
    const text = oneLine(point?.text);
    const zh = oneLine(point?.zh);
    const type = point?.type;
    if (!text || !/[\p{Script=Han}]/u.test(zh) || /[\p{Script=Han}]/u.test(text) || !settings.pointTypes.includes(type)) {
      fail(400, '每条描述须填写类型、目标语言和中文对照。');
    }
    if ([text, zh].some(containsSellingAside)) fail(400, '五点只写产品功能与实际使用价值。请去掉括号注释、核实提醒和避免买错之类的购买建议。');
    validateListingNumbers(text, market);
    assertNoListingIdentifiers([text,zh],identifiers,'五点描述');
    const length = countChars(text);
    if (length < settings.minCharsPerPoint || length > settings.maxCharsPerPoint) {
      fail(400, '五点描述第 ' + (index + 1) + ' 条当地语言正文实测 ' + length + ' 字符，应为 ' +
        settings.minCharsPerPoint + '–' + settings.maxCharsPerPoint + ' 字符。');
    }
    return { text, zh, type, count: length, limit: settings.maxCharsPerPoint };
  });
  if (points.filter(point => point.type === '场景').length > 1) {
    fail(400, '只有确有特殊使用条件时才写场景，最多一条。');
  }
  return { points };
}
