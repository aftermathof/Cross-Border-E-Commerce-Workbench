import { listingFacts, verifySpecifications } from '../../lib/listing-specifications.js';
import { sellingConfirmationFacts } from '../selling-point-candidates/scripts/extract.js';
import { validateTitle } from '../title-generation/engine.js';
import { evaluate as validatePoints } from '../five-point-writing/scripts/validate.js';
import { evaluate as validateDetails } from '../detailed-description/scripts/validate.js';

export function validateStoredCopy(book, stage, row) {
  const market = book.project.market.toLowerCase();
  const facts = listingFacts(book);
  const sheet = {title:'标题',points:'五点',description:'详细描述'}[stage];
  const version = book.sheets.版本记录?.findLast(event => event.reference === sheet + ':current' &&
    event.after?.text === row.text && event.after?.zh === row.zh && event.after?.version === row.version);
  const legacy = !version || !['外部 Excel','Codex CLI · 文案生成','Codex CLI · 文案优化'].includes(version.source);
  const material = {market, facts, product:book.project, preserveUnits:true, checkTranslation:true, allowUnrecordedDimension:legacy};
  if (stage === 'title') {
    const title = validateTitle(row,book.project.categoryName,facts,market);
    if (/[\r\n]/u.test(row.text)) throw Error('请用单行标题并核对最终字符数。');
    verifySpecifications(title,material);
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
