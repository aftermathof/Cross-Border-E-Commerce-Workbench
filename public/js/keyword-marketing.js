// Match the whole search term. A separate specification or certification in the
// phrase keeps its original evidence requirements.
const everyday = {zh:'日常使用',searchIntent:'买家想找平时使用的商品。',reason:'“日常使用”描述一般用途。'};
const professional = {zh:'专业用',searchIntent:'买家用“专业用”筛选商品。',reason:'“专业用”是描述使用人群的常见修饰词。'};

function marketingMeaning(term) {
  const phrase = String(term ?? '').normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
  if (/^(?:(?:para |de )?(?:uso )?(?:profissiona(?:l|is)|profesional(?:es)?)|(?:for )?professional use|professionals?|专业用|专业用途)$/u.test(phrase)) return professional;
  if (/^(?:(?:para |de )?uso (?:cotidiano|di[aá]rio)|(?:for )?(?:everyday|daily) use|日常使用|日常用途)$/u.test(phrase)) return everyday;
}

export function isMarketingModifier(term) {
  return Boolean(marketingMeaning(term));
}

export function normalizeMarketingKeyword(row) {
  const meaning = marketingMeaning(row?.term);
  if (!meaning) return row;
  const fields = {...meaning,intent:'用途场景',intentSecondary:'',layer:'补充词',fit:'可采用',
    active:row.fit==='可采用' ? (row.active ?? row.userSelected ?? true) : row.userSelected!==false};
  return Object.keys(fields).every(key=>fields[key]===row[key]) ? row : {...row,...fields};
}
