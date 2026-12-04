import { validateListingNumbers } from '../../../lib/listing-numbers.js';
import { verifySpecifications } from '../../../lib/listing-specifications.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const MIN_WORDS = 200;
const text = (value) => (typeof value === 'string' ? value.replaceAll('\r\n', '\n').trim() : '');
const paragraphs = (value) =>
  text(value)
    .split(/\n\s*\n/u)
    .filter(Boolean);

// Grammatical words recur throughout prose. A single brand name or quoted expression
// should not change the language assigned to the entire listing.
const grammar = {
  br: new Set('os uma umas do da das na nas ao aos com em e ou seu seus sua suas pelo pelos pela pelas sem não você também quando onde até após isso esse essa são estão'.split(' ')),
  mx: new Set('el los las un una unas unos del al con en y sus su sin muy usted también cuando donde hasta después eso esa ese son están mientras hacia'.split(' '))
};

export function verifyDescriptionLanguage(text, market) {
  const expected = String(market || '').toLowerCase();
  if (expected !== 'br' && expected !== 'mx') return;
  const words = String(text).normalize('NFC').toLowerCase().match(/\p{L}+/gu) || [];
  const other = expected === 'br' ? 'mx' : 'br';
  const hits = words.filter(word => grammar[other].has(word));
  const expectedHits = words.filter(word => grammar[expected].has(word));
  // Short labels and bilingual names provide too little evidence for a language decision.
  if (new Set(hits).size >= 4 && hits.length >= 8 && hits.length > 2 * expectedHits.length) {
    throw Error(expected === 'mx' ? '墨西哥项目的详情正文须用西班牙语，当前正文有明显的葡萄牙语特征。'
      : '巴西项目的详情正文须用葡萄牙语，当前正文有明显的西班牙语特征。');
  }
}

export function evaluate(raw, material = {}) {
  let sections = raw.sections;
  if (sections === undefined) {
    const local = paragraphs(raw.text),
      zh = paragraphs(raw.zh);
    if (local.length !== zh.length) throw Error('详细描述和中文对照的段落数不同。');
    sections = local.map((value, index) => ({ text: value, zh: zh[index] }));
  }
  if (!Array.isArray(sections) || !sections.length) throw Error('需要明确的双语正文段落。');
  const seen = new Set();
  const checked = sections.map((part) => {
    const local = text(part?.text),
      chinese = text(part?.zh);
    if (
      !/\p{Script=Latin}/u.test(local) ||
      /\p{Script=Han}/u.test(local) ||
      !/\p{Script=Han}/u.test(chinese)
    ) {
      throw Error('请逐段填写当地语言正文和对应的中文。');
    }
    if ([local, chinese].some((v) => /<\/?[a-z][^>]*>|https?:\/\/|www\.|\[[^\]]+\]\([^)]*\)/iu.test(v))) {
      throw Error('详细描述应为可发布的纯文本，请移除 HTML、链接和编辑标记。');
    }
    if (paragraphs(local).length !== 1 || paragraphs(chinese).length !== 1)
      throw Error('每个结构项须对应一组双语段落。');
    validateListingNumbers(local, material.market);
    if (material.facts) verifySpecifications({text:local, zh:chinese}, {
      ...material, preserveUnits:true, checkTranslation:true
    });
    if (seen.has(local)) throw Error('详细描述存在重复段落。');
    seen.add(local);
    return { text: local, zh: chinese };
  });
  const local = checked.map((p) => p.text).join('\n\n');
  verifyDescriptionLanguage(local, material.market);
  const segmenter = new Intl.Segmenter(material.market?.toLowerCase() === 'mx' ? 'es-MX' : 'pt-BR', { granularity: 'word' });
  const words = [...segmenter.segment(local)].filter(({ segment, isWordLike }) =>
    isWordLike && /\p{L}/u.test(segment)).length;
  if (words < MIN_WORDS) throw Error('详细描述当地语言正文至少 ' + MIN_WORDS + ' 词，当前 ' + words + ' 词。');
  return { text: local, zh: checked.map((p) => p.zh).join('\n\n') };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const input = JSON.parse(
      Buffer.concat(chunks)
        .toString('utf8')
        .replace(/^\uFEFF/u, '')
    );
    console.log(JSON.stringify(evaluate(input.raw, input.material)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
