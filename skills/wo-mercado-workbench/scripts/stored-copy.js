import { listingFacts } from '../../../lib/listing-specifications.js';
import { sellingConfirmationFacts, sellingProductFacts } from '../../selling-point-candidates/scripts/extract.js';
import { validateTitle } from '../../title-generation/scripts/engine.js';
import { identifierTerms } from '../../../public/js/listing-identifiers.js';
import { evaluate as validatePoints } from '../../five-point-writing/scripts/validate.js';
import { evaluate as validateDetails } from '../../detailed-description/scripts/validate.js';

export function validateStoredCopy(book, stage, row) {
  const market = book.project.market.toLowerCase();
  if (stage === 'description') return validateDetails({text:row.text,zh:row.zh},{market});
  const facts = stage === 'title' ? listingFacts(book) : sellingProductFacts(book);
  const material = {market, facts, product:book.project};
  if (stage==='title' || stage==='points') material.identifiers = identifierTerms(book);
  if (stage === 'title') {
    if (/[\r\n]/u.test(row.text)) throw Error('请用单行标题并核对最终字符数。');
    return validateTitle(row,book.project.categoryName,facts,market,material.identifiers);
  }
  facts.push(...sellingConfirmationFacts((book.sheets.卖点提取 || []).filter(r=>r.batch === book.project.batch && !r.superseded)));
  // Excel and legacy projects store visible copy in two newline-delimited cells.
  // Keep proof only for an identical bilingual point, including after reordering.
  const lines = value => String(value ?? '').trim().split(/\r\n?|\n/u).map(line=>line.trim());
  const local = lines(row.text), chinese = lines(row.zh);
  if (local.length !== chinese.length) throw Error('五点描述的当地语言与中文条数须相同。');
  const savedPoints = Array.isArray(row.points) ? row.points : [];
  const points = local.map((text,index) => {
    const zh = chinese[index];
    const saved = savedPoints.find(point=>point?.text === text && point.zh === zh);
    return {...saved,text,zh,type:saved?.type || '卖点'};
  });
  const result = validatePoints({points}, material, {specificationsConfirmed:true});
  result.points = result.points.map((point,index)=>({...points[index],...point}));
  return result;
}
