import { listingFacts, verifySpecifications } from '../../lib/listing-specifications.js';
import { sellingConfirmationFacts } from '../selling-point-candidates/scripts/extract.js';
import { verifiedTitleKeywordFacts } from '../keyword-research/scripts/terms.js';
import { validateTitle } from '../title-generation/engine.js';
import { identifierTerms } from '../../public/js/listing-identifiers.js';
import { evaluate as validatePoints } from '../five-point-writing/scripts/validate.js';
import { evaluate as validateDetails } from '../detailed-description/scripts/validate.js';

export function validateStoredCopy(book, stage, row) {
  const market = book.project.market.toLowerCase();
  const facts = listingFacts(book);
  const sheet = {title:'标题',points:'五点',description:'详细描述'}[stage];
  const version = book.sheets.版本记录?.findLast(event => event.reference === sheet + ':current' &&
    event.after?.text === row.text && event.after?.zh === row.zh && event.after?.version === row.version);
  const legacy = !version || version.source !== '外部 Excel' && !/^(?:Codex CLI|Antigravity CLI|本机模型) · 文案(?:生成|优化)$/u.test(version.source);
  const material = {market, facts, product:book.project, preserveUnits:true, checkTranslation:true, allowUnrecordedDimension:legacy};
  if (stage==='title' || stage==='points') material.identifiers = identifierTerms(book);
  if (stage === 'title') {
    facts.push(...verifiedTitleKeywordFacts((book.sheets.关键词 || []).filter(row=>row.batch === book.project.batch)));
    const title = validateTitle(row,book.project.categoryName,facts,market,material.identifiers);
    if (/[\r\n]/u.test(row.text)) throw Error('请用单行标题并核对最终字符数。');
    // The matching saved version distinguishes an accepted draft from later Excel edits.
    const fromConfirmedKeywords = version?.after?.generatedFrom === 'keywords' && version.source !== '外部 Excel';
    if (!fromConfirmedKeywords) verifySpecifications(title,material);
    return title;
  }
  facts.push(...sellingConfirmationFacts((book.sheets.卖点提取 || []).filter(r=>r.batch === book.project.batch && !r.superseded)));
  material.title = book.sheets.标题?.find(item=>item.id==='current');
  if (stage === 'description') {
    material.points = book.sheets.五点?.find(item=>item.id==='current');
    return validateDetails({text:row.text,zh:row.zh},material);
  }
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
  const result = validatePoints({points}, material);
  result.points = result.points.map((point,index)=>({...points[index],...point}));
  return result;
}
