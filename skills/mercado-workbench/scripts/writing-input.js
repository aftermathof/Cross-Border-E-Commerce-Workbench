import { readWritingSections } from '../../competitor-analysis/scripts/listing-passages.js';
import { isPriceDimension } from '../../../public/js/price-fields.js';

// Keep full snapshots for the workbook and validators. Writers need the facts
// they may claim, the task a buyer is doing, and text from the current section.
export function sceneComparisons(rows, preferredIds = []) {
  const preferred = new Set(preferredIds);
  const decisions = rows.filter(row => row.kind !== 'missing' && !isPriceDimension(row.dimension));
  const selected = [...decisions.filter(row=>preferred.has(row.id)),...decisions.filter(row=>!preferred.has(row.id))];
  return selected.map(({id,scene,need,dimension,ownValue,competitorValue,ownFactId,impact,finding,boundary}) =>
    ({id,scene,need,dimension,ownValue,competitorValue,ownFactId,impact,finding,boundary}));
}

const copy = row => row ? {text:row.text,zh:row.zh} : row;

export async function writingInput(material, userSpecifications, ask) {
  const subject = material.points
    ? material.product.name + ' · 商品详情，保留本品品牌和完整型号、随附配件及数量、用途、规格以及说明书中操作注意事项和安全警示的原文'
    : material.product.name;
  const needs = (material.sellingCandidates || []).map(row => row.userQuestion || row.point).filter(Boolean);
  const focus = needs.length ? subject + ' · 围绕以下购买问题保留能回答结果、时长与使用条件的本品原文：' + needs.join('、') : subject;
  const facts=material.facts.map(({id,field,value,source,numberLocale,locale,supplierQuestion}) =>
    ({id,field,value,source,numberLocale,locale,supplierQuestion}));
  const input = {
    ...material,
    facts:await readWritingSections(facts,'value',focus,ask),
    userSpecifications,
    keywords:material.keywords.map(({id,term,zh,layer,searchIntent}) => ({id,term,zh,layer,searchIntent})),
    references:material.references.map(({id,caseId,text,scope}) => ({id,caseId,text,scope})),
    referenceSections:await readWritingSections(material.referenceSections,'excerpt',focus,ask),
    iterationMethods:material.iterationMethods.map(({id,suggestions,changes}) => ({id,suggestions,changes})),
    sellingCandidates:material.sellingCandidates?.map(({id,rank,point,feature,benefit,scenario,userQuestion,proof,factIds,manual}) =>
      ({id,rank,point,feature,benefit,scenario,userQuestion,proof,factIds,manual})),
    previous:copy(material.previous),
    title:copy(material.title),
    points:copy(material.points)
  };
  if (material.peerPassages) input.peerPassages=await readWritingSections(material.peerPassages,'excerpt',focus,ask);
  if (material.competitorTitles) {
    // Keep search intent and buyer language without passing competing specs as title material.
    input.analysis = material.analysis.map(({id,scene,need,dimension})=>({id,scene,need,dimension}));
    input.reviewThemes = material.reviewThemes.map(({id,theme,scene,excerpt})=>({id,theme,scene,excerpt}));
    input.competitorTitles=await readWritingSections(material.competitorTitles,'title',focus,ask);
  }
  return input;
}
