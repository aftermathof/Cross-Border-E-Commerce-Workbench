const fold = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().trim();
const label = /^(?:(?:本品|产品|商品|出货)?(?:品牌(?:名|名称)?|商标|型号(?:代码|名称)?|系列(?:名|名称)?)|brand(?: name)?|marca|model(?:o)?(?: name| number| no\.?| alfanumerico)?|series?|serie)$/u;
const absent = /^(?:无|未知|通用|无品牌|不适用|未提供|未标注|generic[oa]?|generica?|unbranded|sem marca|sin marca|no brand|not applicable|unknown|n\/a|oem|nenhum[ao]?)$/u;
const genericCode = /^(?:ip[x\d]{2,3}[a-z]?|[23458][dk]|[248]g|[a-c]\d|e\d{2}|m\d{1,2}(?:x\d+)?|[ut]hs-?[ivx]+|usb-?[abc\d.]*|wi-?fi[\d.]*|rj-?\d+|hdmi[\d.]*|h\.?26[45]|h1[0-4]|[chno]2|co2|h2o|cr\d{4}|b1[25]|[pth]\d{1,2}|[a-z]?\d+(?:[.,]\d+)?(?:mm|cm|km|m|kg|g|mg|ml|l|ah|mah|v|kv|w|kw|mw|hz|khz|mhz|ghz|db|rpm|ft|in|lm|nm|kpa|mpa|gb|tb|gbps|bit)|\d+x\d+(?:x\d+)?|\d{1,3}x|\d+p|\d{4,5})$/iu;
const common = /^(?:de|a|al|do|da|del|con|com|e|y|para|nivel|niveis|niveles|laser|level|\d*(?:lines?|linhas?|lineas?)|professional|profissional|profesional|generico|azul|verde|red|green|blue|black|preto|negro|rotativo|horizontal|vertical|digital|autonivelante|tripe|tripode|baterias?|标准|通用|无刷|蓝色|绿色|黑色|红色|白色)$/u;
const defaultTerms = ['Cozechic','Supersonic','超音速'];
const commonSpecification = /^(?:usb(?:[ -]?[abc])?|type[ -]?c|bluetooth|wi[ -]?fi|hdmi|abs|eva|tpr|bpa[ -]?free|led|lcd|rgb|compact[oa]?|port[aá]til|portable|wireless|cordless|self[ -]?level(?:l)?ing|stainless steel|不锈钢|蓝牙|无线|便携|塑料|充电式)$/iu;
const tokenPattern = /[\p{L}\p{N}]+/gu;
const letters = '[\\p{Script=Latin}\\p{N}]';
// Human-reviewed manufacturer names from unstructured listings. Activate only
// when a listing contains the name immediately before its actual search term.
const namedTitleBrands = new Set(['alloyman','huepar','weiddw']);

// Values in marketplace "model" fields can simply repeat the category and specifications.
function genericValue(text, project) {
  const words = fold(text).match(tokenPattern) || [];
  const category = fold([project?.localName,project?.categoryName,project?.name].join(' ')).match(tokenPattern) || [];
  return !words.length || genericCode.test(text) || commonSpecification.test(text) || /^[\d\s.,/+×°-]+$/u.test(text) ||
    (!text.includes('-') && words.every(word=>category.includes(word) || common.test(word) || genericCode.test(word) || /^\d+$/.test(word)));
}

export function identifierTerms(book = {}) {
  const project = book.project || {};
  const terms = new Set(defaultTerms);
  function add(field,value) {
    if (!label.test(fold(field)) || typeof value !== 'string') return;
    for (const fragment of value.split(/[,，;；、|()（）]|\s+\/\s*|\s*\/\s+|(?<=\p{Script=Han})\/(?=[a-z])|(?<=[a-z])\/(?=\p{Script=Han})/iu)) {
      const text = fragment.trim().replace(/^["'“‘]+|["'”’]+$/gu,'');
      if (text.length < 2 || text.length > 100 || absent.test(fold(text)) || genericValue(text,project)) continue;
      terms.add(text);
    }
  }
  function fields(source) {
    if (!source) return;
    if (Array.isArray(source)) { for (const item of source) fields(item); return; }
    if (typeof source === 'object') {
      add(source.field || source.name || source.key,source.value);
      for (const [key,value] of Object.entries(source)) add(key,value);
      return;
    }
    const lines = String(source).split(/[\r\n;；]+/u).map(line=>line.trim());
    for (const [i,line] of lines.entries()) {
      const m = /^(.{1,32}?)\s*(?:[:：=\t]|\s[—–-]\s)\s*(.+)$/u.exec(line);
      if (m) add(m[1],m[2]);
      else if (label.test(fold(line))) add(line,lines[i+1]);
    }
  }
  fields(project);
  const sheets = book.sheets || {};
  for (const fact of sheets.本品资料 || []) { fields(fact); fields(fact.value); }
  for (const row of [...(sheets.官网竞品 || []),...(sheets.蓝鲸候选 || [])]) {
    fields(row); fields(row.商品参数); fields(row.原始字段);
    const prefix = /^([\p{L}]+)\s+(.+)$/u.exec(String(row.标题 || '').trim());
    if (prefix && namedTitleBrands.has(fold(prefix[1])) && row.搜索词 && fold(prefix[2]).startsWith(fold(row.搜索词))) add('品牌',prefix[1]);
    for (const record of project.listingIdentifiers?.sources || []) {
      if (record.title !== row.标题) continue;
      for (const value of record.terms || []) if (fold(row.标题).includes(fold(value))) add('品牌',value);
    }
  }
  for (const row of sheets.关键词 || []) {
    if (row.intent==='品牌型号' && row.term && !/\s/u.test(row.term)) add('型号',row.term);
  }
  return [...terms];
}

export function listingIdentifier(text, terms = defaultTerms) {
  const value = fold(text);
  for (const id of terms) {
    const pieces = fold(id).match(tokenPattern);
    if (!pieces) continue;
    const start = /^[\p{Script=Latin}\p{N}]/u.test(pieces[0]) ? '(?<!'+letters+')' : '';
    const end = /[\p{Script=Latin}\p{N}]$/u.test(pieces.at(-1)) ? '(?!'+letters+')' : '';
    if (new RegExp(start+pieces.join('[\\s._–—/-]*')+end,'u').test(value)) return id;
  }
  // A compact SKU with mixed letters and digits can appear without a model label.
  for (const match of value.matchAll(/(?<![a-z\d])([a-z]{1,10}-?\d+[a-z\d]*(?:-[a-z\d]+)*)(?![a-z\d])/gu)) {
    if (!genericCode.test(match[1]) && !/^(?:iso|din|en|iec|abnt|ansi|sae|astm|aisi|sus|ss|hrc|bs|cat|sds|usb|bluetooth|wifi|hdr|pcie|ddr|sata|hepa|spf)-?\d/iu.test(match[1])) return match[1];
  }
  return '';
}

export function keywordHasIdentifier(row, terms) {
  return [row?.intent,row?.intentSecondary].includes('品牌型号') ||
    /品牌(?:名|词|$)|型号(?:名|代码|$)/u.test(row?.zh || '') ||
    Boolean(listingIdentifier(row?.term,terms) || listingIdentifier(row?.zh,terms));
}

export function assertNoListingIdentifiers(texts, terms, section='发布文案') {
  for (const value of Array.isArray(texts) ? texts : [texts]) {
    const id = listingIdentifier(value,terms);
    if (id) throw Object.assign(Error(section+'不得使用品牌或型号「'+id+'」。请改用品类、用途或已确认的通用规格。'),{status:400});
  }
}
