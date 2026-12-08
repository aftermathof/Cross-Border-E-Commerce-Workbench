import { navigate } from '../../../lib/browser.js';
import { oneLine } from '../../../lib/utils.js';

export async function collectAmazon(page, englishQuery, skipAsin = () => false) {
  if (!englishQuery) return {titles:[], products:[]};
  const url = new URL('https://www.amazon.com/s');
  url.searchParams.set('k', englishQuery);
  await navigate(page, url);
  const cards = page.locator('[data-component-type="s-search-result"][data-asin]');
  await cards.first().waitFor({ state: 'visible' });
  const items = await cards.evaluateAll(rows => rows.map(row => ({
    title: [...row.querySelectorAll('h2')].map(h => h.textContent.trim()).join(' ').replace(/\s+/g, ' '),
    asin: row.dataset.asin, salesRaw: row.innerText.match(/[\d,.]+\s*[KM]?\+?\s+bought in (?:the )?past month/i)?.[0] || ''
  })));
  const products = [];
  for (const item of items) {
    const title = oneLine(item.title);
    if (!title || !/^[A-Z0-9]{10}$/.test(item.asin) || skipAsin(item.asin) || products.some(row=>row.asin===item.asin)) continue;
    products.push({title,asin:item.asin,...(item.salesRaw ? {salesRaw:item.salesRaw} : {})});
    if (products.length === 12) break;
  }
  return {titles:[...new Set(products.map(row=>row.title))],products};
}
