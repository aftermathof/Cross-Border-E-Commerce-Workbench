// Consult the model only for titles that lack complete structured identifiers.
// Retain the exact title with each answer so changed or removed sources cannot
// introduce a stale brand into future projects.
export async function discoverTitleIdentifiers(project,candidates,ask) {
  const titles = [...new Set(candidates.map(row=>row.标题).filter(Boolean))];
  const previous = project.listingIdentifiers?.sources || [];
  const retained = previous.filter(row=>titles.includes(row.title));
  const missing = titles.filter(title=>!retained.some(row=>row.title===title));
  if (!missing.length) return {sources:retained};
  const response = await ask([
    '识别商品标题中实际出现的商业品牌、产品系列品牌或型号代码。排除普通名词、颜色、规格、功能词和通用技术标准。标题第一个词也可能是普通形容词，不确定则跳过。只返回 JSON {identified:[{index,terms:[]}]}。terms 每项必须是原文中连续的完整标识。没有标识则填空数组，不翻译、不猜测。',
    JSON.stringify({category:project.localName || project.name,titles:missing.map((title,index)=>({index,title}))})
  ].join('\n'));
  const discovered = [];
  for (const item of response?.identified || []) {
    if (!Number.isInteger(item?.index) || !missing[item.index] || !Array.isArray(item.terms)) continue;
    const title = missing[item.index];
    const terms=item.terms.filter(term=>typeof term==='string' && term.trim().length>=2 && title.includes(term.trim()));
    discovered.push({title,terms:[...new Set(terms.map(term=>term.trim()))]});
  }
  return {sources:[...retained,...discovered]};
}
