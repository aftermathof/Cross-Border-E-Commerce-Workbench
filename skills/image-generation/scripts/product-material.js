import { userSpecifications } from '../../../lib/listing-specifications.js';
import { selectedSellingCandidates, sellingProductFacts } from '../../selling-point-candidates/scripts/extract.js';

export function imageProductMaterial(book) {
  const rows = sellingProductFacts(book).filter(row => !row.superseded);
  const candidates = (book.sheets.卖点提取 || []).filter(row =>
    row.batch === book.project.batch && !row.superseded);
  return {
    facts:rows.map(({id,field,value,source,supplierQuestion}) => ({id,field,value,source,supplierQuestion})),
    userSpecifications:userSpecifications(rows),
    sellingPoints:selectedSellingCandidates(candidates,rows).map(
      ({point,benefit,scenario,imageModule,proof,factIds}) => ({point,benefit,scenario,imageModule,proof,factIds}))
  };
}
