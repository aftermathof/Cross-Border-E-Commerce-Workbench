import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { settings, validateTitle } from './engine.js';
import { verifySpecifications } from '../../../lib/listing-specifications.js';
import { countChars, oneLine } from '../../../lib/utils.js';
import { canUseInListing } from '../../keyword-research/scripts/terms.js';

const present = row => row.confirmed!==false && row.value!=null && String(row.value).trim() &&
  !/^(?:未知|不清楚|未确认|未提供|待核实|未核实|未证实|unknown|n\/a)(?:$|[，。；：、 ])/iu.test(String(row.value).trim());

function knownParameter({field='',value=''}) {
  // Cable length and net weight have their own writing rule reserving them for the bullets.
  if (/线长|电源线长度|自重|重量|peso|weight|comprimento do cabo|longitud del cable/iu.test(field)) return false;
  if (/规格|尺寸|材质|容量|电压|功率|档位|温度|风速|颜色|数量|配件|voltagem|tens[aã]o|voltaje|pot[eê]ncia|capaci[dt]a|velocida|temperatura|material|dimens|colou?r|^cor$/iu.test(field)) return true;
  return /\d\s*(?:[kKmM]?[wWvV]|[kK]?[hH][zZ]|[mM]?[aA][hH]|[mM]?[lL]|瓦|伏|升|档|挡|档位)(?![a-z])/u.test(value);
}

export function evaluate(raw, material = {}, {fromConfirmedKeywords = false} = {}) {
  const count = countChars(oneLine(raw?.text));
  if (count < settings.minChars || count > settings.maxChars)
    throw Error(`标题实测 ${count} 个字符，需要 ${settings.minChars}–${settings.maxChars}；请按差额调整有依据的搜索词组并同步中文。`);
  const knownPhrases = Array.isArray(raw.roles) && raw.roles.length ? raw.roles : material.keywords || [];
  const result = validateTitle({ ...raw, roles: knownPhrases }, material.product?.category, material.facts, material.market, material.identifiers);
  if (!result.roles.length) throw Error('请填写标题中的连续原文词组和对应的中文释义。');
  if (material.product || raw.coverage) {
    // Coverage applies to newly generated drafts.
    const coverage=raw.coverage || {};
    const required=['product','need'];
    const available=(material.keywords || []).filter(k=>k.active!==false && canUseInListing(k));
    const facts=(material.facts || []).filter(present);
    if (facts.some(knownParameter) || available.some(k=>k.layer==='属性' || k.intent==='规格属性'))
      required.push('parameter');
    const lowerText = result.text.toLocaleLowerCase();
    for (const field of ['product','parameter','need','scene']) {
      let phrase=oneLine(coverage[field]);
      if (phrase && !lowerText.includes(phrase.toLocaleLowerCase())) {
        // Recover cleanly when the model joins multiple real title fragments with commas/slashes.
        const matched = phrase.split(/[,，;；/、]+/u).map(oneLine).find(part => part && lowerText.includes(part.toLocaleLowerCase()));
        if (matched) phrase = matched;
      }
      if ((required.includes(field) && !phrase) || (phrase && !lowerText.includes(phrase.toLocaleLowerCase()))) {
        throw Error('请在 coverage.'+field+' 填写标题中对应的连续原文，并覆盖本品事实及可用标题词支持的购买意图。');
      }
    }
  }
  const position = (term) => result.text.toLocaleLowerCase().indexOf(term.toLocaleLowerCase());
  result.roles.sort((a, b) => position(a.term) - position(b.term));
  if (material.facts && !fromConfirmedKeywords) {
    const evidence = { ...material, preserveUnits:true, checkTranslation:true };
    verifySpecifications(result, evidence);
    for (const role of result.roles) {
      const verified = material.keywords?.some(row=>row.active !== false && canUseInListing(row) &&
        row.term === role.term && row.zh === role.zh &&
        row.userVerification?.term === role.term && row.userVerification.zh === role.zh);
      if (!verified) verifySpecifications({text:role.term,zh:role.zh}, evidence);
    }
  }
  return result;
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
