import { userSpecifications } from '../../../lib/listing-specifications.js';
import { selectedSellingCandidates, sellingProductFacts } from '../../selling-point-candidates/scripts/extract.js';
import { keywordCandidateChecked } from '../../../public/js/keyword-number.js';
import { activeResearchRows } from '../../../lib/competitor-archive.js';
import { usableComparisons, usableReviewThemes } from '../../review-analysis/scripts/passages.js';
import { sceneComparisons } from '../../wo-mercado-workbench/scripts/writing-input.js';

export const listingFields = {title:'标题',points:'五点',description:'详细描述'};

export function imageProductMaterial(book) {
  const rows = sellingProductFacts(book).filter(row => !row.superseded);
  const {batch,socialSceneResearch,sceneTaskGroups} = book.project;
  const candidates = activeResearchRows(book,'卖点提取').filter(row=>row.batch===batch);
  const listingCopy = {};
  for (const [stage,sheet] of Object.entries(listingFields)) {
    const row = (book.sheets[sheet] || []).find(row=>row.id==='current' && !row.superseded && (!row.batch || row.batch===batch));
    if (book.stages?.[stage]?.status==='confirmed' && typeof row?.text==='string' && row.text.trim()) {
      listingCopy[stage] = {text:row.text,zh:row.zh};
    }
  }
  const reviewThemes = usableReviewThemes(activeResearchRows(book,'评论原文'));
  const comparisons = usableComparisons(activeResearchRows(book,'竞品分析'),reviewThemes);
  return {
    listingCopy,
    facts:rows.map(({id,field,value,source,supplierQuestion}) => ({id,field,value,source,supplierQuestion})),
    userSpecifications:userSpecifications(rows),
    sellingPoints:selectedSellingCandidates(candidates,rows).map(
      ({id,rank,point,buyer,userQuestion,feature,benefit,scenario,imageModule,proof,factIds,analysisIds,reviewIds},i) =>
        ({number:i+1,id,rank,point,buyer,userQuestion,feature,benefit,scenario,imageModule,proof,factIds,analysisIds,reviewIds})),
    research:{
      // Keep task evidence, not historical estimates of this product's specifications.
      comparisons:sceneComparisons(comparisons).map(({id,scene,need,dimension})=>({id,scene,need,dimension})),
      reviewThemes:reviewThemes.map(({id,theme,scene})=>({id,theme,scene})),
      socialScenes:socialSceneResearch?.batch===batch ? (socialSceneResearch.scenes || []).map(
        ({scene,audience,sourceMarket})=>({scene,audience,sourceMarket,local:sourceMarket===book.project.market}))
        .sort((a,b)=>Number(b.local)-Number(a.local)) : [],
      sceneGroups:sceneTaskGroups?.batch===batch ? sceneTaskGroups.groups : [],
      keywords:activeResearchRows(book,'关键词').filter(row=>row.term && keywordCandidateChecked(row))
        .map(({term,zh,searchIntent})=>({term,zh,searchIntent}))
    }
  };
}
