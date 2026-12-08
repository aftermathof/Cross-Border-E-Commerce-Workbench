import { evidenceLocale, listingNumericPattern, sourceNumber, validateListingNumbers } from './listing-numbers.js';
import { measurementUnit, measurementUnitPattern } from './listing-units.js';
import { ambiguousParameter, parameterAt } from './listing-parameters.js';
import { settingCounts } from './listing-counts.js';

const number = '([+−-]?' + listingNumericPattern + ')';
const range = '(?:' + number + '\\s*(?:[-–—~至到]|\\s+a\\s+)\\s*)?';
const measured = new RegExp('(?<![\\p{Script=Latin}\\d_/#])(?<![\\p{Script=Latin}\\d]-)(?<!\\d[.,])' +
  range + number + '\\s*(' + measurementUnitPattern + ')', 'giu');

function quantities(value, locale, field = '', source = '') {
  // Chinese clause punctuation directly before a new quantity is not its decimal mark.
  const text = String(value ?? '').replace(/(?<!\d)，(?=[+−-]?\d)/gu,'， ').normalize('NFKC')
    .replace(/(?<=\d)-(?=inch(?:es)?\b|hours?\b)/giu,' ')
    .replace(/(?:dB|分贝)\s*\(\s*([ACZ])\s*\)/giu, 'dB($1)')
    .replace(/°\s+([CF])\b/giu, '°$1')
    .replace(/(?<=\d)\s*[×x]\s*(?=\d)/giu, ' × ');
  const results = settingCounts(text, field, source, locale);
  const matches = [...text.matchAll(measured)];
  for (const [index, match] of matches.entries()) {
    const unit = measurementUnit(match[3]);
    // Portuguese and Spanish "de 3 a 5" uses a preposition, not amperes.
    if (match[3] === 'a' && /^\s*\d/u.test(text.slice(match.index + match[0].length))) continue;
    const previous = matches[index - 1];
    const before = text.slice(previous ? previous.index + previous[0].length : 0, match.index);
    const after = text.slice(match.index + match[0].length, matches[index + 1]?.index);
    const parameter = parameterAt(before, after, unit?.dimension, field, Boolean(previous));
    for (const token of [match[1], match[2]].filter(Boolean)) {
      const unsigned = sourceNumber(token.replace(/^[+−-]/u,''), locale);
      const amount = unsigned * (/^[−-]/u.test(token) ? -1 : 1) * unit?.scale;
      results.push({label: token + ' ' + match[3], unit, amount, ...parameter, field, source});
    }
  }
  return results;
}

function sameValue(a, b, preserveUnits) {
  if (!a.unit || !b.unit || a.unit.dimension !== b.unit.dimension ||
      (preserveUnits && a.unit.symbol !== b.unit.symbol)) return false;
  const tolerance = Number.EPSILON * Math.max(Math.abs(a.amount), Math.abs(b.amount));
  return Number.isFinite(a.amount) && Number.isFinite(b.amount) && Math.abs(a.amount - b.amount) <= tolerance;
}

const fieldDimensions = {voltage:/电压|tens[aã]o|volt(?:age|aje|agem)/iu,
  power:/功率|pot[eê]ncia|power/iu,current:/电流|corr(?:ente|iente)|current/iu,
  mass:/重量|净重|毛重|peso|weight/iu,length:/长度|宽度|高度|直径|线长|longitud|comprimento/iu};
function comparisonDimension(field) {
  const known = Object.entries(fieldDimensions).filter(([,pattern])=>pattern.test(field));
  return known.length===1 ? known[0][0] : '';
}

export function peerValueFromQuote(quote,field,locale) {
  const expected = comparisonDimension(field);
  const observed = quantities(quote,locale,field);
  return expected && observed.length && !observed.some(q=>q.unit?.dimension===expected) ? '未核实' : quote;
}

// A competitor has its own evidence and locale. Only compare measurements of
// the same kind. An equivalent SI unit can express the same quantity.
export function peerValueMatches(value, quote, field, locale) {
  const claims = quantities(value, /\p{Script=Han}/u.test(value) ? 'zh' : locale, field);
  const observed = quantities(quote, locale, field);
  const expected = comparisonDimension(field);
  if (claims.length && expected && !claims.some(claim=>claim.unit?.dimension===expected)) return false;
  if (!claims.every(claim => observed.some(q => sameValue(claim,q) &&
    (!claim.attribute || !q.attribute || claim.attribute === q.attribute)))) return false;
  if (!claims.length && /^\s*\d+(?:[.,]\d+)?\s*$/u.test(value)) {
    // A bare number borrows its unit from an explicitly labelled field.
    const symbol = /[（(]\s*([^()（）]+?)\s*[)）]/u.exec(field)?.[1];
    if (symbol && measurementUnit(symbol))
      return peerValueMatches(value+' '+symbol,quote,field,locale);
    if (expected) return observed.filter(q=>q.unit?.dimension===expected)
      .some(q=>sourceNumber(value.trim(),locale) * q.unit.scale === q.amount);
    const dimensions = new Set(observed.map(q=>q.unit?.dimension));
    if (dimensions.size === 1 && observed.every(q=>q.unit))
      return observed.some(q=>sourceNumber(value.trim(),locale) * q.unit.scale === q.amount);
    return !dimensions.size && (String(quote).match(/\d+(?:[.,]\d+)*/gu)?.includes(value.trim()) || false);
  }
  if (!claims.length && /\d/u.test(value)) {
    const tokens = text => String(text).normalize('NFKC').toLowerCase().match(/[\p{Script=Latin}\d]+(?:[.,/-][\p{Script=Latin}\d]+)*/gu) || [];
    const literals = new Set(tokens(quote));
    return tokens(value).filter(word=>/\d/u.test(word)).every(word=>literals.has(word));
  }
  return true;
}

function evidenceForParameter(claim, candidates) {
  const needsLabel = () => {
    throw Error('请复核规格 ' + claim.label + '。请在当地语言与中文写清该数值对应的本品参数。');
  };
  if (claim.attribute === ambiguousParameter) needsLabel();
  if (['speedSettings','heatSettings'].includes(claim.unit?.dimension) &&
    new Set(candidates.map(q=>q.amount)).size > 1) needsLabel();
  const groups = new Set(candidates.map(q => q.attribute || q.source));
  const named = claim.attribute ? candidates.filter(q => q.attribute === claim.attribute) : [];
  // Preserve unknown field names as separate identities. A literal label can
  // resolve those fields without teaching the validator a new translation.
  const pool = named.length ? named : candidates;
  const literal = pool.filter(q => q.field && claim.context?.includes(q.field) &&
    (!claim.attribute || !q.attribute || claim.attribute === q.attribute));
  if (literal.length && new Set(literal.map(q=>q.field)).size === 1) return literal;
  const fields = new Set(pool.map(q => q.field).filter(Boolean));
  if (fields.size > 1 && new Set(pool.map(q => q.amount)).size > 1) needsLabel();
  if (named.length) return named;
  if (groups.size > 1 || groups.has(ambiguousParameter)) needsLabel();
  if (claim.attribute && candidates.some(q => q.attribute)) return [];
  return candidates;
}

function factQuantities(fact, index) {
  if (!fact || fact.confirmed === false) return [];
  const locale = evidenceLocale(fact);
  const fieldUnit = String(fact.field || '').normalize('NFKC').match(/\((.+)\)\s*$/u)?.[1]?.trim();
  const value = fieldUnit && measurementUnit(fieldUnit) && /^[\s\d.,+−–—~至到-]+$/u.test(fact.value)
    ? String(fact.value) + ' ' + fieldUnit : fact.value;
  const field = String(fact.field || '').normalize('NFKC').replace(/\([^()]+\)\s*$/u, '').trim();
  if (/(?:用户|买家|客户|消费者|购前)(?:提问|问题)|Q\s*&\s*A/iu.test(field)) return [];
  // Scope negations, examples and corrections to their own clause. Values
  // in buyer questions or competitor comparisons are not product evidence.
  return String(value ?? '').split(/[\n；;。！？!?，]|,(?!\d)/u).flatMap((clause,position,clauses)=>{
    const parts = clause.split(/(?:而是|改为|改成|更正为|实为)/u);
    const assertion = parts.at(-1);
    if (/(?:买家|用户|客户|消费者|购前)(?:提问|问题)|(?:竞品|对手|旧稿)(?:示例)?|(?:是否|能否)|待(?:核实|确认)|不确定/u.test(assertion)) return [];
    const positive = assertion.split(/(?:并非|不是|不支持|不含有|误写为)/u)[0];
    const context = parts.length > 1 ? parts[0] || clauses[position-1] : '';
    return quantities(positive, locale, context || field, field || 'fact-' + index).map(q=>({...q,field}));
  });
}

const userSource = fact => /^(?:用户输入|用户补充(?:确认)?|用户更正|外部 Excel)$/u.test(fact?.source || '');
const valueKey = q => JSON.stringify([q.unit?.dimension,String(q.attribute || ''),q.amount]);

// Excel records old and new raw rows. Only the quantities the user actually
// changed gain the revision's precedence, even when editing a whole report cell.
export function listingFacts(book) {
  const revisions = new Map();
  for (const event of book.sheets['版本记录'] || []) {
    if (!event.reference?.startsWith('本品资料:') || !event.after?.id) continue;
    const {before,after} = event;
    if (event.source === '建档' && after.inheritedUserValues) {
      revisions.set(after.id,new Map(Object.entries(after.inheritedUserValues)));
      continue;
    }
    const edited = event.source === '外部 Excel' || userSource(after) ||
      (before?.confirmed === false && after.confirmed === true && after.id.includes('/question/'));
    if (!edited && !revisions.has(after.id)) continue;
    const prior = revisions.get(after.id) || new Map();
    const previous = new Set(factQuantities(before).map(valueKey));
    const current = new Map();
    for (const q of factQuantities(after)) {
      const key = valueKey(q);
      const revision = previous.has(key) ? prior.get(key) : edited ? event.version : undefined;
      if (revision) current.set(key,revision);
    }
    revisions.set(after.id,current);
  }
  return (book.sheets['本品资料'] || []).filter(f=>f.confirmed!==false).map(fact=>{
    const revision = revisions.get(fact.id);
    return revision ? {...fact,userValueRevisions:Object.fromEntries(revision)} : fact;
  });
}

// A new category project starts a fresh revision counter. Preserve the order
// of inherited user edits below its first local revision.
export function inheritedUserValues(book) {
  const rows = listingFacts(book).filter(row=>row.userValueRevisions);
  const versions = [...new Set(rows.flatMap(row=>Object.values(row.userValueRevisions)))].sort((a,b)=>a-b);
  const ranks = new Map(versions.map((version,i)=>[version,(i+1)/(versions.length+1)]));
  return Object.fromEntries(rows.map(row=>[row.id,Object.fromEntries(
    Object.entries(row.userValueRevisions).map(([key,version])=>[key,ranks.get(version)]))]));
}

function preferredQuantities(rows) {
  const byParameter = new Map();
  for (const [i,fact] of rows.entries()) for (const q of factQuantities(fact,i)) {
    // Preserve distinct named fields where the parser cannot identify a more
    // specific parameter, including separate ports measured in the same unit.
    const generic = /^(?:本品资料|产品资料|上传报告|产品报告|用户输入)?$/u.test(q.field);
    const parameter = JSON.stringify([q.unit?.dimension,String(q.attribute || (generic ? '' : q.field))]);
    const revision = fact.userValueRevisions ? fact.userValueRevisions[valueKey(q)] || 0 : Number(userSource(fact));
    let group = byParameter.get(parameter);
    if (!group || revision > group.revision) {
      group = {revision,quantities:[]};
      byParameter.set(parameter,group);
    }
    if (revision === group.revision) group.quantities.push({...q,factId:fact.id ?? fact.key,userRevision:revision});
  }
  return [...byParameter.values()].flatMap(group=>group.quantities);
}

export function userSpecifications(facts) {
  return preferredQuantities(facts).filter(q=>q.userRevision).map(q=>({
    factId:q.factId,parameter:q.attribute || q.field || q.unit?.dimension,value:q.label
  }));
}

export function verifySpecifications(output, material) {
  const facts = preferredQuantities(material.facts || []);
  const upstream = quantities(material.product?.name, material.market);
  for (const item of [material.title, material.points].filter(Boolean)) {
    upstream.push(...quantities(item.text, material.market), ...quantities(item.zh, 'zh'));
  }
  const knownDimensions = new Set(facts.map(q => q.unit?.dimension).filter(Boolean));
  const relevant = q => !material.conflictsOnly || knownDimensions.has(q.unit?.dimension);
  const local = quantities(output.text, material.market).filter(relevant);
  const chinese = quantities(output.zh, 'zh').filter(relevant);
  for (const claim of [...local,...chinese]) {
    const direct = facts.filter(f => f.unit && f.unit.dimension === claim.unit?.dimension);
    const candidates = direct.length ? direct : upstream.filter(f => f.unit?.dimension === claim.unit?.dimension);
    if (material.allowUnrecordedDimension && !candidates.length) continue;
    let evidence = evidenceForParameter(claim, candidates);
    if (material.citedFactIds) evidence = evidence.filter(q=>material.citedFactIds.includes(q.factId));
    if (!evidence.some(f => sameValue(claim, f, material.preserveUnits))) {
      const expected = [...new Set(evidence.map(f => [f.field, f.label].filter(Boolean).join(' ')))].join('、');
      throw Error('请复核规格 ' + claim.label + '。' + (expected ? '本品资料记载 ' + expected + '。' :
        '在已确认本品资料或已确认上游文案中没有匹配量值。'));
    }
  }
  if (material.checkTranslation) {
    for (const [claims, translations] of [[local,chinese],[chinese,local]]) {
      for (const claim of claims) {
        const translated = translations.filter(q => q.unit.dimension === claim.unit.dimension);
        if (!translated.some(q => (!claim.attribute || !q.attribute || claim.attribute === q.attribute) &&
          sameValue(claim,q,material.preserveUnits)))
          throw Error('请复核规格 ' + claim.label + '，当地语言与中文对照都须包含对应参数及相同量值。');
      }
    }
  }
}

export function verifyStoredSpecifications(book, row) {
  validateListingNumbers(row.text, book.project.market);
  verifySpecifications(row, {
    market:book.project.market, facts:listingFacts(book), conflictsOnly:true, checkTranslation:true
  });
}
