export function priceBand(price) {
  const cents = Math.round(Number(price) * 100);
  return {minPrice:Math.ceil(cents / 2) / 100, maxPrice:Math.floor(3 * cents / 2) / 100};
}

export function inPriceBand(value, price) {
  const {minPrice,maxPrice} = priceBand(price);
  return value > 0 && value >= minPrice && value <= maxPrice;
}

export async function currentOffer(page, market) {
  const price = await page.evaluate(amazon => {
    if (amazon) {
      const panel = document.querySelector('#corePriceDisplay_desktop_feature_div, #corePrice_feature_div');
      const shown = panel?.querySelector('.priceToPay:not(.a-text-price) .a-offscreen, .a-price:not(.a-text-price) .a-offscreen');
      return {raw:shown?.textContent || '', context:panel?.innerText?.trim().slice(0,450) || '', ids:[]};
    }
    const panel = document.querySelector('.ui-pdp-price');
    const previous = 'del, s, strike, [class*="--previous"], [class*="original-price"], .ui-pdp-price__original-value, .ui-pdp-price__first-line, .ui-pdp-price__installments';
    const currentNodes = (root, selector) => [...(root?.querySelectorAll(selector) || [])].filter(node => !node.closest(previous));
    const line = panel?.querySelector('.ui-pdp-price__second-line') || panel;
    const values = [...new Set(currentNodes(line,'meta[itemprop="price"]').map(node => node.content))];
    const amounts = currentNodes(line,'.andes-money-amount');
    const current = amounts.length === 1 ? amounts[0] : null;
    const whole = current?.querySelector('.andes-money-amount__fraction')?.textContent?.trim();
    const cents = current?.querySelector('.andes-money-amount__cents')?.textContent?.trim() || '00';
    const visiblePrice = /^\d+(?:[.,]\d{3})*$/.test(whole || '') && /^\d{2}$/.test(cents)
      ? whole.replace(/[.,]/g,'')+'.'+cents : undefined;
    const value = visiblePrice ?? (values.length === 1 ? values[0] : undefined);
    const labels = selector => [...document.querySelectorAll(selector)].map(node =>
      (node.getAttribute?.('aria-label') || node.innerText || node.textContent || '').trim()).filter(Boolean);
    const selected = labels('.ui-pdp-variations__selected, .ui-pdp-variations__label b, .ui-pdp-variations [aria-checked="true"], .ui-pdp-variations [aria-selected="true"], .ui-pdp-variations option:checked');
    return {value,raw:current?.getAttribute('aria-label') || current?.innerText || '',
      symbol:current?.querySelector('.andes-money-amount__currency-symbol')?.innerText || line?.innerText?.trim().match(/^(R?\$)/)?.[1],
      selected:[...new Set(selected)],
      context:panel?.innerText?.trim().slice(0,500) || '',
      ids:[...new Set([...document.querySelectorAll('input[name="item_id"]')].map(n=>n.value).filter(Boolean))]};
  }, market==='us');
  const domain = new URL(page.url()).hostname;
  const site = market === 'us' ? 'amazon.com' : market === 'br' ? 'mercadolivre.com.br' : 'mercadolibre.com.mx';
  if (domain !== site && !domain.endsWith('.'+site)) return null;
  const symbol = market === 'br' ? 'R$' : '$';
  const currency = market === 'br' ? 'BRL' : market === 'mx' ? 'MXN' : 'USD';
  let value;
  if (market === 'us') {
    const match = price.raw.match(/^\s*\$\s*([\d,]+(?:\.\d{2})?)\s*$/);
    if (match) value = Number(match[1].replaceAll(',',''));
  } else if (price.symbol === symbol && /^\d+(?:\.\d+)?$/.test(price.value || '')) value=Number(price.value);
  if (!(value > 0)) return null;
  return {value,currency,raw:price.context,url:page.url(),offerIds:price.ids,selectedVariants:price.selected || []};
}

