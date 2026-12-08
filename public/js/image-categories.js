export const imageCategories = ['主图','产品展示','产品对比','用户体验'];

export function defaultSlotCategory(index) {
  if (index === 1) return '主图';
  if (index <= 3) return '产品展示';
  return index <= 6 ? '产品对比' : '用户体验';
}

export function referenceCategory(category) {
  if (imageCategories.includes(category)) return category;
  if (category === '产品对比图') return '产品对比';
  if (category === '模拟用户实际使用体验') return '用户体验';
  // The former combined cover/display bucket needs a new visual decision.
  return '';
}

export function slotCategory(category,index) {
  if (index === 1) return '主图';
  if (category === '主图与产品展示' || category === '主图') return '产品展示';
  return referenceCategory(category) || defaultSlotCategory(index);
}

export const isLibraryReference = ref => Boolean(ref.archive || ref.archived || ref.libraryOnly);

export function preferredReferences(refs,category) {
  const selected = refs.filter(ref => ref.category === category && ref.selected !== false);
  selected.sort((a,b) => Number(isLibraryReference(b)) - Number(isLibraryReference(a)));
  const seen = new Set();
  return selected.filter(ref => {
    const keys = [ref.id,ref.url,ref.archive?.sha256 || ref.archiveDigest].filter(Boolean);
    const duplicate = keys.some(key => seen.has(key));
    for (const key of keys) seen.add(key);
    return !duplicate;
  });
}
