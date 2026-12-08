import { factExcerpts } from '../competitor-analysis/scripts/evidence-packets.js';
import { isPriceDimension } from '../../public/js/price-fields.js';

// Keep full snapshots for the workbook and validators. Writers need the facts
// they may claim, the task a buyer is doing, and text from the current section.
export function sceneComparisons(rows, preferredIds = []) {
  const preferred = new Set(preferredIds);
  const decisions = rows.filter(row => row.kind !== 'missing' && !isPriceDimension(row.dimension));
  const grouped = Map.groupBy(decisions, row => row.scene || row.dimension || '');
  const selected = decisions.filter(row => preferred.has(row.id));
  for (let i = 0; selected.length < 24; i++) {
    let found = false;
    for (const group of grouped.values()) {
      const row = group[i];
      if (!row) continue;
      found = true;
      if (!preferred.has(row.id)) selected.push(row);
      if (selected.length >= 24) break;
    }
    if (!found) break;
  }
  return selected.map(({id,scene,need,dimension,ownValue,competitorValue,ownFactId,impact,finding,boundary}) =>
    ({id,scene,need,dimension,ownValue,competitorValue,ownFactId,impact,finding,boundary}));
}

const copy = row => row ? {text:row.text,zh:row.zh} : row;

export async function writingInput(material, userSpecifications, ask) {
  const subject = material.points
    ? material.product.name + ' · 商品详情，保留本品品牌和完整型号、随附配件及数量、用途、规格以及说明书中操作注意事项和安全警示的原文'
    : material.product.name;
  const facts = await factExcerpts(material.facts, subject, ask);
  const excerptBudget = Math.max(120, Math.floor(6000 / Math.max(1, material.referenceSections.length)));
  return {
    ...material,
    facts:facts.map(({id,field,value,source,numberLocale,locale,supplierQuestion}) => ({id,field,value,source,numberLocale,locale,supplierQuestion})),
    userSpecifications,
    keywords:material.keywords.map(({id,term,zh,layer,searchIntent}) => ({id,term,zh,layer,searchIntent})),
    references:material.references.map(({id,caseId,text,scope}) => ({id,caseId,text,scope})),
    referenceSections:material.referenceSections.map(section => ({...section,excerpt:section.excerpt.slice(0,excerptBudget)})),
    iterationMethods:material.iterationMethods.map(({id,suggestions,changes}) => ({id,suggestions,changes:changes?.slice(-1)})),
    earlierFeedback:material.earlierFeedback.slice(-3),
    sellingCandidates:material.sellingCandidates?.map(({id,rank,point,feature,benefit,scenario,userQuestion,proof,factIds,manual}) =>
      ({id,rank,point,feature,benefit,scenario,userQuestion,proof,factIds,manual})),
    previous:copy(material.previous),
    title:copy(material.title),
    points:copy(material.points)
  };
}
