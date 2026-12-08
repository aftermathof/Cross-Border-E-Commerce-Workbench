import { navigate } from '../../../lib/browser.js';
import { marketplaceUrl } from '../../../lib/mercado-page.js';

const starNames = ['one_star','two_star','three_star','four_star','five_star'];
const bodies = '[data-hook="review-body"], .ui-review-capability-comments__comment__content';
const nextLink = 'li.andes-pagination__button--next a, a[rel="next"], a[title="Siguiente"], a[title="Seguinte"], .a-pagination .a-last:not(.a-disabled) a';

async function readPage(page) {
  await page.locator(bodies).first().waitFor({state:'attached',timeout:3000}).catch(()=>{});
  return page.evaluate(({bodies,nextLink})=>{
    const reviews = [];
    for (const node of document.querySelectorAll(bodies)) {
      const text=(node.innerText || node.textContent || '').replace(/\s+/gu,' ').trim();
      if (!text) continue;
      const card=node.closest('[data-hook="review"],[data-review-id],article,.ui-review-capability-comments__comment');
      const rating=card?.querySelector('[data-hook="review-star-rating"],[data-hook="cmps-review-star-rating"],.ui-review-capability-comments__review__rating,[itemprop="ratingValue"],[aria-label*=" de 5"],[aria-label*=" out of 5"]');
      const label=rating?.getAttribute('content') || rating?.getAttribute('aria-label') ||
        rating?.querySelector('[aria-label]')?.getAttribute('aria-label') || rating?.textContent || '';
      const parsed=label.trim().match(/(?:^|[^\d.,])([1-5])(?:[.,]0+)?\s*(?:out of|de|estrelas?|estrellas?|stars?|\/)/iu) || label.trim().match(/^([1-5])$/u);
      const filled=rating?.querySelectorAll('svg.ui-review-capability-comments__review__star:not([class*="empty"]):not([class*="outline"])').length;
      const stars=parsed ? Number(parsed[1]) : filled>=1 && filled<=5 ? filled : null;
      reviews.push({text,stars});
    }
    return {reviews,filters:[...document.querySelectorAll('a[href]')].map(a=>a.href).filter(h=>/[?&](?:filterByStar|rating|stars)=/i.test(h)),
      next:document.querySelector(nextLink)?.href, empty:/no reviews match|no customer reviews|nenhuma avalia[çc][aã]o|n[aã]o h[aá] (?:opini[oõ]es|avalia[çc][oõ]es)|no hay (?:opiniones|reseñas)/iu.test(document.body.innerText)};
  },{bodies,nextLink});
}

export async function rankedReviews(page,domain,entry,resume,{asin,alreadySaved=()=>false}={}) {
  const limit=Math.max(0,15-(resume?.ids?.length || 0));
  const state=resume?.ranked;
  const visited=new Set(state?.visited || []);
  const queue=state?.queue.map(item=>({...item})) || [{url:entry,star:0}];
  const completed=new Set(state?.completed || []);
  const mismatched=new Set(state?.mismatched || []);
  let pool=state?.pool || [], pagesRead=state?.pagesRead || 0, incomplete=state?.incomplete || '';
  function safe(url) {
    const href=marketplaceUrl(url,domain);
    if (!href || !asin) return href;
    const path=new URL(href).pathname;
    return path.split('/').includes(asin) ? href : '';
  }
  const key=(url,turn=0)=>turn ? url+'#review-page-'+turn : url;
  let loaded='';
  const more=page.getByRole('button',{name:/^(?:mostrar (?:mais|más)(?: (?:opiniones|avaliações|comentários|comentarios|opiniões))?|ver (?:más opiniones|mais avaliações)|carregar mais|load more(?: reviews)?|next page|siguiente|seguinte|próxima página)$/iu}).first();
  async function advance() {
    const before=await page.locator(bodies).allTextContents();
    await more.click({timeout:5000});
    await page.waitForFunction(({selector,before})=>[...document.querySelectorAll(selector)].some((n,i)=>n.textContent!==before[i]),{selector:bodies,before},{timeout:6000});
  }
  function add(url,star,turn=0) {
    const href=safe(url);
    if (href && !visited.has(key(href,turn)) && !queue.some(item=>item.url===href && (item.turn || 0)===turn)) queue.push({url:href,star,turn});
  }
  function tier(url) {
    const params=new URL(url).searchParams;
    const named=starNames.indexOf(params.get('filterByStar'))+1;
    const numeric=Number(params.get('rating') || params.get('stars'));
    return named || (Number.isInteger(numeric) && numeric>=1 && numeric<=5 ? numeric : 0);
  }
  while (limit && queue.length) {
    const current=queue[0];
    try {
      if (!safe(current.url)) throw Error('评论链接与目标商品或站点不符');
      const turn=current.turn || 0;
      if (turn && loaded===key(current.url,turn-1)) await advance();
      else {
        if (page.url()!==current.url || turn || loaded && loaded!==current.url) await navigate(page,current.url);
        for (let i=0;i<turn;i++) await advance();
      }
      loaded=key(current.url,turn);
      if (!safe(page.url())) throw Error('评论页跳转后与目标商品或站点不符');
      const data=await readPage(page);
      if (!data.reviews.length && !data.empty && !data.filters.length && (current.url!==entry || /reviews?|opinion/iu.test(new URL(entry).pathname)))
        throw Error('评论页未读取到正文');
      const url=page.url();
      const candidates=new Map(pool.map(row=>[row.text,row]));
      for (const row of data.reviews) {
        if (!row.stars || alreadySaved(row.text)) continue;
        const prev=candidates.get(row.text);
        if (!prev || row.stars<prev.stars) candidates.set(row.text,{...row,url,page:pagesRead+1});
      }
      pool=[...candidates.values()].sort((a,b)=>a.stars-b.stars).slice(0,limit);
      const hasMore=!data.next && await more.isVisible() && await more.isEnabled();
      pagesRead++;
      visited.add(key(current.url,turn));
      visited.add(key(url,turn));
      queue.shift();
      if (!current.star) for (const link of data.filters) {
        const star=tier(link);
        if (star && !completed.has(star) && (new URL(link).pathname===new URL(url).pathname || /review|opini|avalia/iu.test(new URL(link).pathname))) add(link,star);
      }
      const next=safe(data.next);
      const repeated=next && visited.has(next);
      if (repeated) incomplete='评论分页重复';
      if (next && !repeated) add(next,current.star);
      if (hasMore) add(current.url,current.star,turn+1);
      // Trust completion of a star filter only when the site kept that tier throughout.
      if (current.star && (tier(url)!==current.star || data.reviews.some(row=>row.stars!==current.star))) mismatched.add(current.star);
      if (current.star && !data.next && !hasMore && !mismatched.has(current.star)) completed.add(current.star);
      queue.sort((a,b)=>(a.star || 6)-(b.star || 6));
      if (pool.length===limit && Array.from({length:pool.at(-1).stars-1},(_,i)=>i+1).every(star=>completed.has(star))) break;
    } catch (error) {
      return {comments:[],pages:[],pagesRead,complete:false,reason:error.message.split('\n')[0],
        retry:{nextUrl:current.url,ranked:{queue,visited:[...visited],completed:[...completed],mismatched:[...mismatched],pool,pagesRead,incomplete}}};
    }
  }
  const reason=pool.length<limit ? [incomplete,'已读完可访问的评论，带星级的去重正文不足 15 条'].filter(Boolean).join('；') : incomplete;
  return {comments:pool.map(row=>row.text),pages:pool.map(row=>({url:row.url,page:row.page,stars:row.stars,comments:[row.text]})),
    pagesRead,complete:!reason,reason};
}
