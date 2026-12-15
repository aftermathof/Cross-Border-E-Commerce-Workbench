import { measurementUnitPattern } from '../../../lib/listing-units.js';
import { isMarketingModifier } from '../../../public/js/keyword-marketing.js';

const fold = text => String(text || '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().trim();
const glue = /^(?:(?:a|o|os|as|de|do|da|del|el|la|com|con|para|en|em|y|e)\s+)+/u;
const measured = new RegExp('^[+−-]?[\\d.,]+\\s*'+measurementUnitPattern+'$','iu');
// These claims distinguish a waterproof product from splash resistance.
// Other translated features use the independent evidence check below.
const waterproof = /\b(?:a (?:prova|prueba) (?:de |d[’'])?agua|impermeave(?:l|is)|impermeables?|waterproof)\b/u;
const waterFact = /防水|waterproof|imperme[aá]ve(?:l|is)|impermeables?|(?:prova|prueba) (?:de |d[’'])?[aá]gua/iu;
const exception = /(?:竞品|对手|买家提问|是否|能否|未知|待核实|待确认|不确定|并非|不具备|不支持|未验证|未测试|未达到|不含|不是|不防|无防|仅防泼溅|[?？]|\b(?:n[aã]o\s+(?:[eé]|tem|possui|inclui)|no\s+(?:es|tiene|incluye)|not|unknown)\b)/iu;
const falseValue = /^(?:否|无|不支持|不适用|未知|待核实|未确认|false|no|não|n\/a)$/iu;
const factsFor = (item,facts) => Array.isArray(item.factKeys) ?
  facts.filter(f=>item.factKeys.includes(f.key)) : facts;

function assertions(fact) {
  if (!fact || fact.confirmed===false || falseValue.test(String(fact.value).trim()) || exception.test(fact.field)) return [];
  return String(fact.value).split(/[\n；;。！!，]|(?<=[?？])|,(?!\d)/u).map(value=>value.trim()).filter(Boolean)
    .filter(value=>!exception.test(value)).map(value=>fact.field+'：'+value);
}

function fragmentOf(item) {
  const term=fold(item.term);
  // A market listing attests a phrase, but cannot attest this product's certification or grade.
  if (!isMarketingModifier(term) && /\b(?:profissiona[li]s?|profesional(?:es)?|professionals?|everyday|daily|diario|cotidiano)\b/u.test(term) &&
      /certifi|industria[l]|segur|safe|precis|exactitu|accuracy|waterproof|impermea|prote[cç]|garant|\d/u.test(term)) return term;
  if (item.origin==='组合拓展') {
    const anchor=fold(item.anchor);
    return anchor && term.includes(anchor) ? term.replace(anchor,' ').replace(/\s+/gu,' ').trim().replace(glue,'') : term;
  }
  return term.match(waterproof)?.[0] || '';
}

function supportsWater(assertion) {
  const [field,...rest]=assertion.split('：');
  const value=rest.join('：');
  if (/(?:防水(?:包|袋|套|罩|涂层|材料)|附件|外壳|包装|线缆|配件|袋|收纳包|\b(?:bolsa|funda|capa|estuche|embalagem|sem|sin|not)\b)/iu.test(assertion)) return false;
  return waterFact.test(value) || (waterFact.test(field) && /^(?:是|支持|有|具备|sim|s[ií]|yes|true)$/iu.test(value));
}

function containsLiteral(assertion, phrase) {
  const words = fold(assertion).split(/[^\p{L}\d.,’'-]+/u);
  const terms = phrase.split(/\s+/u);
  return words.some((word,start)=>word===terms[0] && !words.slice(0,start).some(w=>['sin','sem','not','nao'].includes(w))
    && terms.every((part,i)=>part===words[start+i]));
}

export function checkModifier(item,facts,review) {
  if (item.fit!=='可采用' || isMarketingModifier(item.term)) return;
  let fragment=fragmentOf(item);
  const cited=factsFor(item,facts);
  const statements=cited.flatMap(assertions);
  const water=fold(item.term).match(waterproof)?.[0];
  if (water) {
    if (!statements.some(supportsWater))
      throw Error('防水属性缺少已引用本品资料的肯定依据：'+item.term);
    fragment=fragment.replace(water,' ').replace(water.replace(glue,''),' ').trim().replace(glue,'');
  }
  if (!fragment || measured.test(fragment) || statements.some(s=>containsLiteral(s,fragment))) return;
  if (review?.fragment===fragment && review.quotes?.length && review.quotes.every(({factKey,quote})=>
    typeof quote==='string' && quote.trim() && assertions(cited.find(f=>f.key===factKey)).some(s=>
      s===quote.trim() || s.slice(s.indexOf('：')+1)===quote.trim()))) return;
  throw Object.assign(Error('新增修饰语缺少对应的本品依据：'+item.term),{fragment});
}

export async function reviewModifiers(items,facts,ask) {
  const pending=[];
  for (const item of items || []) {
    if (!item || typeof item.term!=='string') continue;
    try { checkModifier(item,facts); }
    catch (error) {
      const cited=factsFor(item,facts).filter(f=>assertions(f).length);
      if (error.fragment && cited.length) pending.push({term:item.term,fragment:error.fragment,
        facts:cited.map(({key,field,value})=>({key,field,value}))});
    }
  }
  if (!pending.length) return new Map();
  const result=await ask('独立核对当地词组新增含义。逐项判断 fragment 中每个属性、强度、适用对象和条件，'+
    '是否都由该项所列本品事实直接支持。不要使用词组自己的释义或生成理由作为证据。否定、仅有相近功能、材质推测、'+
    '竞品和提问均不足。仅对全部得到支持者返回 {supported:[{term,fragment,quotes:[{factKey,quote}]}]}。'+
    'quote 逐字引用足以证明属性的完整原句。\n'+JSON.stringify(pending), { tier: 'fast' });
  return new Map((Array.isArray(result?.supported)?result.supported:[]).filter(r=>r && typeof r.term==='string').map(r=>[r.term,r]));
}
