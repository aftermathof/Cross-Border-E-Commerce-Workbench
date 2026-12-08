import { navigate } from '../../../lib/browser.js';
import { oneLine } from '../../../lib/utils.js';

import { rankedReviews } from './ranked-reviews.js';
import { marketplaceUrl } from '../../../lib/mercado-page.js';
const reviewSelector = '.ui-review-capability-comments__comment__content, .ui-review-capability-comments__comment__content p';

export async function getReviews(page, domain, reviewCount, resume, options={}) {
  const comments = new Set();
  const pages = [];
  const visited = new Set(resume?.visited || []);
  const ranked = reviewCount > 15;
  let pagesRead = resume?.pagesRead || 0;
  let reason = '';
  let reachedLast = false;
  const frame = page.locator('iframe[src*="/review"], iframe[src*="opinion"]').first();
  let entry = '';
  if (resume && !ranked) {
    entry = marketplaceUrl(resume.nextUrl,domain);
    if (!entry) throw Error('评论断点链接与目标市场不符。');
  } else if (!options.asin && await frame.count()) entry = marketplaceUrl(await frame.evaluate(el => el.src), domain);
  if ((!resume || ranked) && !entry) {
    const link = page.locator(options.asin ? '[data-hook="see-all-reviews-link-foot"], a[href*="/product-reviews/'+options.asin+'"]:not([href*="filterByStar"])' :
      'a[href*="/reviews"], a[href*="opinion"], a[href*="avaliac"]').first();
    if (await link.count()) entry = marketplaceUrl(await link.evaluate(el => el.href), domain);
  }
  let target = entry || page.url();
  if (ranked) return rankedReviews(page,domain,target,resume,options);
  while (true) {
    try {
      if (target !== page.url()) await navigate(page,target);
      if (visited.has(page.url())) { reason = '分页返回已读取页面'; break; }
      const nodes = page.locator(reviewSelector);
      await nodes.first().waitFor({state:'attached', timeout:4000}).catch(() => {});
      const lines = (await nodes.allTextContents()).map(oneLine).filter(Boolean);
      if (!lines.length) {
        if (entry || pagesRead) throw Error('评论页未读取到正文');
        reason = '商品页未展示评论正文';
        break;
      }
      pages.push({ page:pagesRead+1, url:page.url(), comments:[...new Set(lines)] });
      for (const line of lines) comments.add(line);
      const link = page.locator('li.andes-pagination__button--next a, a[rel="next"], a[title="Siguiente"], a[title="Seguinte"]').first();
      const next = await link.count() ? marketplaceUrl(await link.evaluate(el => el.href), domain) : '';
      pagesRead++;
      visited.add(target);
      visited.add(page.url());
      if (!next) {
        reachedLast = true;
        if (!resume && comments.size < reviewCount) reason = '已到可见末页，正文数少于页面标注的评论数';
        break;
      }
      if (visited.has(next)) { reason = '下一页链接重复'; break; }
      target = next;
    } catch (error) {
      reason = error.message.split('\n')[0];
      return {comments:[...comments],complete:false,pagesRead,pages,reason,
        retry:{nextUrl:target,pagesRead,visited:[...visited]}};
    }
  }
  return { comments:[...comments], complete:!reason, pagesRead, pages, reason, reachedLast };
}
