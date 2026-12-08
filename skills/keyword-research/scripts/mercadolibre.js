import { navigate, waitForSearchResult } from '../../../lib/browser.js';
import { currentOffer, inPriceBand } from '../../../lib/workbench-prices.js';
import { oneLine, terms } from '../../../lib/utils.js';

import { sites, marketplaceUrl, number, productDetails } from '../../../lib/mercado-page.js';
export function salesSignals(subtitle, badges) {
  const match = subtitle.match(/(\d+(?:[.,]\d+)?)\s*(mil|millones?|milh(?:ão|ões))?\s+vendid[oa]s/iu);
  const factor = !match?.[2] ? 1 : match[2].toLowerCase() === 'mil' ? 1000 : 1_000_000;
  const salesCount = match ? factor === 1 ? number(match[1]) : Number(match[1].replace(',', '.')) * factor : 0;
  const rank = Number(badges.match(/(\d+)\s*(?:º|°|\.º)?\s+(?:en|em)\s+/iu)?.[1]) || 0;
  return { salesCount, sold: match?.[0] || '', rank, bestSeller: /m[aá]s vendido|mais vendido/iu.test(badges) };
}

const cardSelector = '.ui-search-result__wrapper, li.ui-search-layout__item';
const fold = text => oneLine(text).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const stopWords = new Set(['de', 'da', 'do', 'del', 'para', 'con', 'com', 'la', 'el']);
const stem = word => word.replace(/ores$/u, 'or').replace(/s$/u, '');
const accessory = /^(?:suportes?|soportes?|pecas?|piezas?|repuestos?|refaccion(?:es)?|boquillas?|bocal|bocais|bicos?|difusor(?:es)?|filtros?|capas?|fundas?|carcasas?|mangueiras?|mangueras?|adaptador(?:es)?|acessorios?|accesorios?)$/u;

// After the category name, sellers may clarify that only a part is being sold.
function excludesMainProduct(words, head, product) {
  const articles = new Set(['o','a','os','as','el','la','los','las','um','uma','un','una']);
  const devices = new Set(['aparelho','equipo','aparato','maquina','dispositivo','unidade','unidad']);
  for (let i = head + 1; i < words.length; i++) {
    const previous = words[i - 1];
    const word = words[i];
    const only = ['somente','apenas','so','solo','solamente','unicamente'].includes(word);
    if (only && ['com','con','nao','no'].includes(previous)) continue;
    const excludes = ['sem','sin'].includes(word);
    const noDevice = ['nao','no'].includes(word) && ['inclui','incluye','acompanha','incluido','incluida'].includes(words[i + 1]);
    if (!only && !excludes && !noDevice) continue;
    let j = i + (noDevice ? 2 : 1);
    if (articles.has(words[j])) j++;
    if (only && accessory.test(words[j])) return true;
    if ((excludes || noDevice) && (stem(words[j] || '') === product || devices.has(words[j]))) return true;
  }
  return false;
}

export function suggestionQueries(query) {
  const words = oneLine(query).split(' ');
  const last = words.at(-1);
  const variants = [words.join(' ')];
  if (last.length >= 5) variants.push([...words.slice(0, -1), last.slice(0, -2)].join(' '));
  words.pop();
  while (words.length && stopWords.has(fold(words.at(-1)))) words.pop();
  if (words.length) variants.push(words.join(' '));
  return [...new Set(variants)];
}

export function sameCategory(term, query, typed) {
  const candidate = fold(term);
  const category = fold(query);
  if ([category, fold(typed)].includes(candidate)) return false;
  const unrelated = [
    /\b(pets?|mascotas?|perros?|gatos?|caes|cachorros?|animais|canin[oa]s?)\b/u,
    /\b(roupas?|ropa|manos|maos|unhas|unas|sapatos|zapatos)\b/u
  ];
  if (unrelated.some(group => group.test(candidate) && !group.test(category))) return false;
  const words = candidate.split(/[^\p{L}\p{N}]+/u);
  const tokens = words.map(stem);
  const core = category.split(/[^\p{L}\p{N}]+/u).filter(w => w && !stopWords.has(w)).map(stem);
  if (!core.length || !core.every(word => tokens.includes(word))) return false;
  const head = tokens.indexOf(core[0]);
  // A part before the requested product names what is for sale ("difusor para secador").
  if (words.slice(0,head).some(word => accessory.test(word))) return false;
  if (excludesMainProduct(words, head, core[0])) return false;
  if (accessory.test(words[head])) {
    const modifier=tokens.findIndex(word=>['com','con','para'].includes(word));
    if (modifier>=0 && head>modifier) return false;
  }
  return true;
}

const searchSelector = 'input[name="as_word"], input.nav-search-input';

async function inputSearch(page, text, submit = false) {
  if (page.inputSearch) return page.inputSearch(searchSelector, text, {submit});
  const field = page.locator(searchSelector).first();
  if (submit) {
    await field.fill(text);
    await field.press('Enter');
  } else {
    await field.fill('');
    await field.press('Escape');
    await field.pressSequentially(text, {delay:65});
  }
}

export async function collectSuggestions(page, project, query) {
  await navigate(page, sites[project.market].home);
  const search = page.locator(searchSelector).first();
  const attempts = [];
  for (const typed of suggestionQueries(query)) {
    await inputSearch(page, typed);
    const owner = await search.getAttribute('aria-controls') || await search.getAttribute('aria-owns');
    const list = owner && /^[\w-]+$/.test(owner) ? page.locator('#' + owner) : page;
    const options = list.locator('[role="option"]:visible, li:visible, .sb-suggestion:visible, .sb-suggestions__item:visible');
    const choices = list === page ? page.locator('[role="option"]:visible, .sb-suggestion:visible, .sb-suggestions__item:visible, .sb-suggestions li:visible') : options;
    try { await choices.first().waitFor({ timeout: 3500 }); }
    catch (error) { if (error.name !== 'TimeoutError' || page.isClosed()) throw error; }
    const observed = terms(await choices.allTextContents(), 30);
    const accepted = observed.filter(term => sameCategory(term, query, typed));
    attempts.push({ typed, observed, accepted });
    if (accepted.length) return { words: accepted, attempts };
  }
  return { words: [], attempts };
}

export function searchUrl(market,query) {
  return sites[market].listings + query.trim().toLowerCase().split(/\s+/u).map(encodeURIComponent).join('-');
}

const productLinks = 'a.poly-component__title, a.ui-search-link, a.ui-search-item__group__element, a.ui-recommendations-card__link, a[href*="/p/ML"], a[href*="/MLB-"], a[href*="/MLM-"]';
const cardTypes = '.poly-card, .ui-recommendations-card, .ui-recommendations-card-container, .ui-search-result__wrapper, li.ui-search-layout__item, .andes-card';

async function followMarketLink(page, link, domain, label) {
  await link.waitFor({state:'attached'});
  const url = await link.evaluate(node=>node.href);
  if (!marketplaceUrl(url,domain)) throw new Error(label+'的链接与目标市场不符。');
  await navigate(page,url);
  if (!marketplaceUrl(page.url(),domain)) throw new Error(label+'跳转到了其他站点。');
}

async function openLeafRanking(page, project, query) {
  const {home,domain} = sites[project.market];
  const categoryWords = value=>fold(value).split(/\s+/u)
    .filter(word=>word!=='a' && !stopWords.has(word)).map(word=>stem(word.replace(/eis$/u,'el'))).join(' ');
  await navigate(page,home);
  await inputSearch(page, query, true);
  const results = page.locator(cardSelector).locator(productLinks);
  await waitForSearchResult(page, results.first());
  const urls = await results.evaluateAll(links=>[...new Set(links.map(link=>link.href))]);
  let leaf;
  const wantedName = categoryWords(project.localName || query);
  for (const url of urls) {
    if (!marketplaceUrl(url,domain)) continue;
    try { await navigate(page,url); }
    catch (error) { if (/HTTP (404|410)\b/u.test(error.message)) continue; throw error; }
    const crumbs = page.locator('.andes-breadcrumb a[href], .ui-pdp-breadcrumb a[href], .ui-search-breadcrumb a[href], nav[aria-label*="breadcrumb" i] a[href]');
    try { await crumbs.first().waitFor({state:'attached',timeout:3500}); }
    catch (error) {
      if (error.name==='TimeoutError') continue;
      throw error;
    }
    const entries = (await crumbs.evaluateAll(nodes=>nodes.map(node=>({name:node.textContent.trim(),href:node.href}))))
      .filter(entry=>entry.name && marketplaceUrl(entry.href,domain)).reverse();
    // Some buyer pages append a free-text search link after the official category.
    leaf = entries.find(entry=>{
      const code = new URL(entry.href).pathname.match(/\bML[BM]\d+\b/i)?.[0];
      return code && project.categoryId ? code.toUpperCase()===project.categoryId : categoryWords(entry.name)===wantedName;
    });
    if (!leaf && !project.localName) {
      const compatible = entries.filter(entry=>{
        const code=new URL(entry.href).pathname.match(/\bML[BM]\d+\b/i)?.[0];
        return !project.categoryId || !code || code.toUpperCase()===project.categoryId;
      });
      leaf=compatible.find(entry=>new URL(entry.href).pathname.endsWith('/')) || compatible[0];
    }
    if (leaf) break;
  }
  if (!leaf) throw new Error('搜索首页商品未找到与项目匹配的末级品类面包屑。');
  const leafName = leaf.name;
  await navigate(page,leaf.href);
  if (!marketplaceUrl(page.url(),domain)) throw new Error('末级品类跳转到了其他站点。');
  await followMarketLink(page,page.locator(cardTypes).locator(productLinks).first(),domain,'末级品类第一件商品');

  const badges = page.locator('a[href]').filter({hasText:/(?:^|\s)(?:n[º°o]\.?\s*)?\d+\s*[º°ª.]?\s+(?:em|en)\s+/iu});
  await badges.first().waitFor({state:'attached'});
  for (const link of await badges.all()) {
    const label = oneLine(await link.innerText()).replace(/^.*?\b(?:em|en)\s+/iu,'');
    if (fold(label)!==fold(leafName)) continue;
    const href = await link.evaluate(a=>a.href);
    const code = new URL(href).pathname.match(/\bML[BM]\d+\b/i)?.[0];
    if (code && project.categoryId && code.toUpperCase()!==project.categoryId) continue;
    await followMarketLink(page,link,domain,'末级品类销量榜');
    return leafName;
  }
  throw new Error('首件商品未提供目标末级品类的销量排名链接。');
}

export async function collectMarketplace(page, project, query, {identify,skip,normalizeUrl=marketplaceUrl} = {}) {
  const leafName = await openLeafRanking(page,project,query);
  const rankingUrl = page.url();
  const cards = page.locator(cardTypes);
  await cards.locator(productLinks).first().waitFor({state:'attached'});
  const entries = await cards.evaluateAll((nodes,selector) => {
    // Nested layout wrappers can represent the same product position.
    const matches = nodes.filter(node=>node.querySelector(selector));
    return matches.filter(node=>!matches.some(other=>other!==node && node.contains(other))).slice(0,20).map(node=>{
      const title = node.querySelector('.poly-component__title, .ui-recommendations-card__title, .ui-search-item__title');
      const link = title?.closest('a[href]') || node.querySelector(selector);
      const current = node.querySelector('.poly-price__current, .ui-search-price__second-line, .ui-recommendations-card__price-block');
      const amount = [...(current || node).querySelectorAll('.andes-money-amount')].find(el=>!el.closest('s, del, .andes-money-amount--previous, .poly-price__installments, .ui-recommendations-card__installments'));
      const read = sel => amount?.querySelector(sel)?.textContent.trim();
      const badge = node.querySelector('.poly-component__highlight, .ui-recommendations-card__highlight, .ui-search-item__highlight-label__text');
      return {title:(title?.textContent || link?.getAttribute('title') || link?.textContent || '').trim(),
        url:link?.href, price:read('.andes-money-amount__fraction'), cents:read('.andes-money-amount__cents'),
        symbol:read('.andes-money-amount__currency-symbol'), badge:badge?.textContent.trim() || '', cardText:node.innerText};
    });
  },productLinks);
  if (!entries.length) throw new Error('末级品类销量榜未读到商品。');
  const products=[], seen=new Set();
  for (const [index,card] of entries.entries()) {
    const rank=Number(card.badge.match(/^\s*(\d+)\s*[º°ª.]/u)?.[1]) || index+1;
    if (rank>20) continue;
    const url=normalizeUrl(card.url,sites[project.market].domain);
    const key=url && (identify ? identify(url) : url);
    if (!key || !card.title || seen.has(key) || skip?.(key)) continue;
    seen.add(key);
    let price=number(card.price)+number(card.cents)/100, priceSourceUrl=rankingUrl;
    if (card.symbol && card.symbol!==(project.market==='br'?'R$':'$')) continue;
    if (!price) {
      try { await navigate(page,url); }
      catch (error) { if (/HTTP (404|410)\b/u.test(error.message)) continue; throw error; }
      price=(await currentOffer(page,project.market))?.value;
      priceSourceUrl=page.url();
    }
    if (!inPriceBand(price,project.price)) continue;
    const salesRaw=card.cardText.match(/\+?\s*[\d.,]+\s*(?:mil(?:h(?:ão|ões)|l[oó]n(?:es)?)?|millones?)?\s*\+?\s*vendid[oa]s/iu)?.[0]?.trim() || '';
    products.push({title:card.title,url,price,priceSourceUrl,badge:card.badge,rank,rankingUrl,leafName,
      salesRaw,salesSourceUrl:rankingUrl,salesScope:'末级品类销量榜商品卡片'});
  }
  return {products,keywords:titleKeywords(products),notes:['已从「'+leafName+'」官方销量榜前 '+entries.length+' 个位置按价格带筛选。']};
}

export function titleKeywords(products) {
  const counts = new Map();
  const stop = new Set(['de', 'da', 'do', 'del', 'para', 'com', 'con', 'los', 'las', 'por', 'em']);
  for (const item of products) {
    for (const word of new Set((item.title.toLowerCase().match(/\d+(?:[.,]\d+)?\s*(?:kw|watts?|w|volts?|v|mah|ah|wh|kg|mg|g|cm|mm|ml|litros?|l|hz|rpm|psi|m\/s|m)(?![\p{L}\p{N}])|[\p{L}\p{N}-]{3,}/gu) || [])
      .filter(token => !/^\d+$/u.test(token)).map(token => token.replace(/^(\d+(?:[.,]\d+)?)\s*(\D+)$/u, '$1 $2')))) {
      if (!stop.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
    }
  }
  return [...counts].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([word]) => word);
}
