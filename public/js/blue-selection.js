// Search-page decisions are committed with the source checkpoint. A restarted
// search gets a new attempt and must not inherit the previous exclusions.
export function rejectedBlueIds(book) {
  const marks = (book.sheets.采集进度 || []).filter(row=>row.batch===book.project.batch && row.source==='mercado');
  const attempt = marks.find(row=>!row.kind)?.attempt || '';
  const rejected = new Set();
  for (const mark of marks.filter(row=>(row.attempt || '')===attempt)) {
    let coverage=mark.coverage;
    if (typeof coverage==='string') {
      try { coverage=JSON.parse(coverage); } catch { continue; }
    }
    for (const id of coverage?.rejectedBlueIds || []) rejected.add(id);
  }
  return rejected;
}
