export function supplementQuestions(book) {
  const linked = new Set((book.sheets['竞品分析'] || []).filter(row=>row.batch===book.project.batch && !row.superseded).map(row=>row.questionId).filter(Boolean));
  return (book.sheets['本品资料'] || []).filter(row=>!row.superseded && (!row.batch || row.batch===book.project.batch) &&
    (row.supplementQuestion || row.confirmed===false || row.id?.includes('/question/') || linked.has(row.id) || (row.source==='用户补充确认' && row.evidence)));
}
