export const sites = {
  mx: { home: 'https://www.mercadolibre.com.mx/', listings: 'https://listado.mercadolibre.com.mx/', domain: 'mercadolibre.com.mx' },
  br: { home: 'https://www.mercadolivre.com.br/', listings: 'https://lista.mercadolivre.com.br/', domain: 'mercadolivre.com.br' }
};

export function marketplaceUrl(value, domain) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && (url.hostname === domain || url.hostname.endsWith('.' + domain))) {
      url.hash = '';
      return url.href;
    }
  } catch {}
  return '';
}

export function number(value) {
  return Number(String(value ?? '').replace(/\D/gu, '')) || 0;
}

export async function productDetails(page) {
  return page.evaluate(() => {
    const txt = selector => document.querySelector(selector)?.textContent?.trim() || '';
    const badge = Array.from(document.querySelectorAll('.ui-pdp-highlight, .ui-pdp-promotions-pill-label')).map(el => el.textContent.trim()).join(' ');
    return {
      subtitle: txt('.ui-pdp-subtitle'), badge,
      reviews: txt('.ui-pdp-review__amount'),
      rating: txt('.ui-pdp-review__rating')
    };
  });
}

