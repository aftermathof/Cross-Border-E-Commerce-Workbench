import { normalizeMarketingKeyword } from './keyword-marketing.js';

import { keywordHasIdentifier } from './listing-identifiers.js';

export function canUseInListing(row) {
  return !keywordHasIdentifier(row) && !['待核实','不适用'].includes(normalizeMarketingKeyword(row).fit);
}

export function verifiedTitleKeywordFacts(rows) {
  return rows.filter(row => row.active !== false && !row.superseded && row.userVerification &&
    row.userVerification.term === row.term && row.userVerification.zh === row.zh && canUseInListing(reviewedKeyword(row)))
    .map(row => ({id:row.id, field:'用户核实的关键词', value:row.zh, source:'关键词勾选确认'}));
}

export function confirmedKeywordFacts(book) {
  if (book.stages?.keywords?.status !== 'confirmed') return [];
  return verifiedTitleKeywordFacts((book.sheets.关键词 || []).filter(row => row.batch === book.project.batch));
}

// A verification belongs to the precise bilingual claim the user saw.
export function reviewedKeyword(row) {
  const checked = row.userVerification;
  if (!checked || row.fit === '不适用') return row;
  if (checked.term !== row.term || checked.zh !== row.zh)
    return {...row, userVerification:null, fit:'待核实', reason:'词组或释义已修改', active:false};
  return {...row, fit:'可采用', reason:'用户已核实该关键词适用于此商品'};
}

export function keywordCandidateChecked(row) {
  row = normalizeMarketingKeyword(reviewedKeyword(row));
  return (row.active ?? row.userSelected) !== false && !['待核实', '不适用'].includes(row.fit);
}

// Two phrases can share a representative only when an actual, less inflected
// form is present. Keep word order, numbers, units and other modifiers intact.
const words = term => term.normalize('NFC').trim().toLowerCase().match(/[\p{L}\p{M}\d]+|[^\s]/gu) || [];
const br = [['ões','ão'],['ães','ão'],['ãos','ão'],['ais','al'],['éis','el'],['eis','el'],['óis','ol'],['uis','ul'],['is','il'],['ns','m']];
const mx = [['ces','z'],['iones','ión'],['anes','án'],['enes','én'],['ines','ín'],['ones','ón'],['eses','és']];

function pluralOf(plural, singular, portuguese) {
  if (!/^[\p{L}\p{M}]+$/u.test(singular) || !plural.endsWith('s')) return false;
  if (/[aeiouáéíóúãõ]$/u.test(singular) && plural === singular+'s') return true;
  if (/[rzsndl]$/u.test(singular) && plural === singular+'es') return true;
  return (portuguese ? br : mx).some(([ending,base]) =>
    plural.endsWith(ending) && plural.slice(0,-ending.length)+base === singular);
}

export function keywordRepresentatives(terms, market) {
  const unique = [...new Set(terms)];
  const entries = unique.map(term=>({term, tokens:words(term)}));
  // Choose the shortest attested form first, keeping source order on ties.
  const candidates = [...entries].sort((a,b)=>a.tokens.join('').length-b.tokens.join('').length);
  const result = new Map();
  for (const entry of entries) {
    const best = candidates.find(({tokens}) => tokens.length===entry.tokens.length &&
      tokens.every((token,i)=>token===entry.tokens[i] ||
        pluralOf(entry.tokens[i],token,String(market).toLowerCase()==='br')));
    result.set(entry.term,best.term);
  }
  return result;
}
