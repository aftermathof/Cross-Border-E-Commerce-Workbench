import { measurementUnit, measurementUnitPattern } from '../../../lib/listing-units.js';
import { reviewProduct } from '../../review-analysis/scripts/themes.js';
import { reviewPassages } from '../../review-analysis/scripts/passages.js';

const fold = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().trim();
const measured = new RegExp('\\d\\s*('+measurementUnitPattern+')','giu');
// Common unambiguous cues also let older comparisons recover missing citations offline.
// Other attributes use the comparison model's source-language passage.
const attributes = {
  voltage:/电压|供电兼容|双电压|\b(?:tensao|voltagem|voltaje|voltage|bivolt(?:agem)?|bivoltaje)\b/u,
  power:/功率|\b(?:potencia|wattage|power)\b/u,
  mass:/重量|净重|毛重|\b(?:peso|leve|liger[oa]|pesad[oa])\b/u,
  noise:/噪声|噪音|静音|\b(?:ruido|barulh\w*|ruidos\w*|silencios\w*)\b/u,
  diffuser:/风罩|扩散罩|\bdifusor(?:es)?\b/u,
  packaging:/包装|纸盒|\b(?:caja|caixa|embalagem|embalaje|empaque)\b/u
};
const role = value => /输入|\b(?:entrada|input)\b/u.test(value) ? 'input' :
  /输出|\b(?:salida|saida|output)\b/u.test(value) ? 'output' : '';
const otherModel = /其他型号|另一型号|\b(?:otr[oa]|outr[oa]|antigu[oa]|antig[oa])\s+modelo\b|\bmodelo\s+(?:anterior|antigo|antiguo)\b/u;
const damaged = /压扁|压坏|破损|\b(?:aplastad|amassad|danificad|danad|golpead|abollad|machucad|rot)[oa]s?\b/u;
const shipping = /到货|物流|配送|运输|快递|\b(?:entrega|envio|transporte)\b/u;

function cues(value) {
  const normalized=fold(value);
  const result=new Set(Object.keys(attributes).filter(k=>attributes[k].test(normalized)));
  for (const match of value.matchAll(measured)) result.add(measurementUnit(match[1])?.dimension);
  return result;
}

export function indexReviews(rows) {
  return new Map(rows.filter(r=>r.id && !r.kind && !r.superseded && (r.评论原文 || r.text))
    .map(r=>[r.id,{product:reviewProduct(r),text:r.评论原文 || r.text,source:r.证据位置 || r.链接 || ''}]));
}

export function themeReviews(theme, originals) {
  return [...new Set(theme.reviewIds || [])].flatMap(id=>{
    const r=originals.get(id);
    if (!r || r.product!==theme.商品身份) return [];
    const allowed=reviewPassages(r.text);
    const passages=Array.isArray(theme.passages) ? theme.passages.filter(p=>p.reviewId===id && allowed.some(s=>s.includes(p.quote))).map(p=>p.quote) :
      allowed.filter(p=>allowed.length===1 || theme.excerpt===p);
    return [...new Set(passages)].map(text=>({...r,id,text}));
  });
}

export function reviewCitations(themes, originals, identity, dimension, proposed=[]) {
  const target=cues(dimension), targetRole=role(fold(dimension));
  const citations=[];
  for (const theme of themes.filter(t=>t.商品身份===identity)) {
    const topic=cues(theme.dimension || ''), sameLabel=fold(theme.dimension)===fold(dimension);
    const sameAttribute=sameLabel || (target.size===1 && topic.size===1 && topic.has([...target][0]));
    const themeRole=role(fold(theme.dimension));
    if (targetRole && themeRole && targetRole!==themeRole) continue;
    for (const review of themeReviews(theme, originals)) {
      const proposals=proposed.filter(p=>p.themeId===theme.id && p.dimension===dimension && (!p.reviewId || p.reviewId===review.id));
      const parts=review.text.split(/(?<=[!?。！？])\s*|(?<=\.)\s+|\r?\n|[,;]?\s+(?=(?:pero|mas|porém|sin embargo|no entanto)\b)/giu);
      for (const part of parts) {
        const context=fold(part);
        if (otherModel.test(context)) continue;
        const passage=proposals.find(p=>typeof p.quote==='string' && p.quote.trim() && part.includes(p.quote));
        const quote=part.trim(), found=cues(quote), quoteRole=role(context);
        if (targetRole && quoteRole && quoteRole!==targetRole) continue;
        if (!target.has('packaging') && !shipping.test(fold(dimension)) && attributes.packaging.test(context) && damaged.test(context)) continue;
        if (![...target].every(c=>found.has(c))) continue;
        if (!passage && !(target.size && sameAttribute)) continue;
        citations.push({dimension,themeId:theme.id,reviewId:review.id,quote,source:review.source});
        break;
      }
    }
  }
  return citations;
}

export function citedThemes(themes, citations) {
  return themes.flatMap(t=>{
    const quotes=citations.filter(q=>q.themeId===t.id);
    return quotes.length ? [{...t,sampleCount:new Set(quotes.map(q=>q.reviewId)).size,excerpt:quotes[0].quote}] : [];
  });
}
