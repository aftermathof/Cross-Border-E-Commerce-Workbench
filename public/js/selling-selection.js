// Earlier drafts stored every fresh candidate as unchecked. An explicit choice takes precedence.
export function sellingCandidateChecked(row) {
  if (row.status === '可写' && row.userSelected === undefined &&
      (row.active == null || (row.active === false && row.baseline?.active === false))) return true;
  return row.active === true;
}
