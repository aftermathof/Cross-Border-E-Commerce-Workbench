export const mlId = value => /^(ML[BM])-?(\d+)$/i.exec(String(value || '').trim())?.slice(1).join('').toUpperCase();
const asin = value => /^[A-Z0-9]{10}$/i.test(value || '') ? value.toUpperCase() : '';

// A catalog URL with a seller filter identifies one offer. Catalog-only pages,
// other sellers and the catalog's own sales scope are separate identities.
export function productIdentity(platform,rawUrl,productId) {
  let url;
  try { url=new URL(rawUrl); } catch {}
  if (['amazon','amazon-us'].includes(platform)) {
    if(url && !/^(?:www\.)?amazon\.com$/i.test(url.hostname)) return '';
    const value=asin(url?.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([a-z\d]{10})(?:\/|$)/i)?.[1]) || asin(productId);
    return value ? 'amazon:asin:'+value : '';
  }
  if(!['mercado','mercadolibre','bluewhale'].includes(platform)) return '';
  if(url && !/(?:^|\.)(?:mercadolivre\.com\.br|mercadolibre\.com\.mx)$/i.test(url.hostname)) return '';
  if(url) {
    if (/^\/(?:mais-vendidos|mas-vendidos)(?:\/|$)/i.test(url.pathname)) return '';
    const query=url.searchParams;
    const fragment=new URLSearchParams(url.hash.slice(1));
    const scoped=mlId(query.get('pdp_filters')?.match(/(?:^|[|,;\s])item_id\s*:\s*(ML[BM]-?\d+)(?![\da-z])/i)?.[1])
      || mlId(query.get('item_id')) || mlId(query.get('itemId')) || mlId(query.get('wid')) || mlId(fragment.get('wid'));
    if(scoped) return 'mercado:offer:'+scoped;
    const catalog=mlId(url.pathname.match(/\/p\/(ML[BM]-?\d+)(?:\/|$)/i)?.[1]);
    if(catalog) return 'mercado:catalog:'+catalog;
    const listing=mlId(url.pathname.match(/(?:^|\/)(ML[BM]-?\d+)(?=[/_-]|$)/i)?.[1]);
    if(listing) return 'mercado:offer:'+listing;
  }
  const stable=mlId(productId);
  return stable ? 'mercado:'+(platform==='bluewhale'?'offer:':'id:')+stable : '';
}

// A seller offer owns its price and sales evidence. Group catalog listings only
// for product selection, keeping the representative offer and its evidence intact.
export function catalogSelectionKey(row) {
  let url;
  try { url = new URL(row.链接 || row.url); } catch { return ''; }
  if (!/(?:^|\.)(?:mercadolivre\.com\.br|mercadolibre\.com\.mx)$/iu.test(url.hostname)) return '';
  const catalog = mlId(url.pathname.match(/\/p\/(ML[BM]-?\d+)(?:\/|$)/iu)?.[1]);
  const normalize = value => String(value ?? '').trim().toLowerCase().replace(/\s+/gu,' ');
  const title = normalize(row.标题 || row.title);
  if (!catalog || !title) return '';
  const filters = [];
  for (const [key,value] of url.searchParams) {
    if (key === 'pdp_filters') filters.push(...value.split(/[|;,]/u).map(normalize).filter(x=>x && !/^item_id\s*:/u.test(x)));
    else if (/variat|attribut|^quantity$/iu.test(key)) filters.push(normalize(key+'='+value));
  }
  const selected = row.所选规格 || row.officialOffer?.selectedVariants || [];
  const variants = [selected].flat().map(normalize).filter(Boolean).sort();
  return 'mercado:selection:'+JSON.stringify([catalog,title,variants,filters.sort()]);
}

export function distinctCatalogProducts(items, rowOf = item => item, priority = () => 0) {
  const chosen = new Map();
  for (const item of items) {
    const key = catalogSelectionKey(rowOf(item)) || item;
    if (!chosen.has(key) || priority(item) > priority(chosen.get(key))) chosen.set(key,item);
  }
  return [...chosen.values()];
}

// A ranking price belongs to the selected product card in a specific leaf category.
export function matchesRankingPrice(p) {
  const card = p.priceRanking;
  if (!card || p.platform !== 'mercadolibre' || card.url !== p.priceUrl ||
      card.categoryId !== p.categoryId || !Number.isInteger(card.rank) || card.rank < 1 || card.rank > 20) return false;
  const site = {br:['mercadolivre.com.br','mais-vendidos','MLB','BRL'],mx:['mercadolibre.com.mx','mas-vendidos','MLM','MXN']}[p.market];
  if (!site || !mlId(p.categoryId)?.startsWith(site[2]) || p.priceCurrency !== site[3]) return false;
  let url;
  try { url = new URL(card.url); } catch { return false; }
  return url.protocol === 'https:' && !url.username && !url.password &&
    (url.hostname === site[0] || url.hostname.endsWith('.' + site[0])) &&
    url.pathname.replace(/\/$/u,'') === '/' + site[1] + '/' + p.categoryId &&
    productIdentity(p.platform,p.url).split(':').at(-1) === mlId(p.productId);
}
