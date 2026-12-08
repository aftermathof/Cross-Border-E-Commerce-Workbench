import test from 'node:test';
import assert from 'node:assert/strict';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { getReviews } from '../skills/review-analysis/scripts/collect.js';

test('6 到 15 条评论读取全部可见分页，并记录正文不足', {skip:process.env.WORKBENCH_EGO_TEST !== '1'}, async () => {
  const browser = await launchEgoTestBrowser();
  try {
    const page = await browser.newPage();
    const domain = 'www.mercadolivre.com.br';
    let lastPage = 4;
    const visited = [];
    await page.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      visited.push(path);
      const pageNumber = Number(path.split('/').at(-1));
      const lines = Array.from({length:pageNumber === 4 ? 2 : 4}, (_, i) =>
        '<p class="ui-review-capability-comments__comment__content">' + pageNumber + '-' + i + '</p>').join('');
      return route.fulfill({contentType:'text/html', body:path === '/item' ?
        '<a href="/reviews/1">Avaliações</a>' : lines + (pageNumber < lastPage ? '<a rel="next" href="/reviews/' + (pageNumber + 1) + '">Seguinte</a>' : '')});
    });
    for (const [total, pages, count, complete] of [[14,4,14,true],[15,4,14,false],[14,2,8,false]]) {
      lastPage = pages;
      visited.length = 0;
      await page.goto('https://' + domain + '/item');
      const result = await getReviews(page, domain, total);
      assert.deepEqual([result.pagesRead,result.comments.length,result.complete],[pages,count,complete]);
      assert.equal(visited.length, pages + 1);
    }
  } finally { await browser.close(); }
});

for (const amazon of [false,true]) {
  test((amazon?'Amazon':'美客多')+' 跨页筛选低星，同正文去重，失败后可接续', {skip:process.env.WORKBENCH_EGO_TEST !== '1'}, async()=>{
    const browser=await launchEgoTestBrowser();
    try {
      const page=await browser.newPage();
      const domain=amazon?'amazon.com':'mercadolivre.com.br', asin=amazon?'B012345678':undefined;
      const base='https://www.'+domain, item=amazon?'/dp/'+asin:'/item', hub=amazon?'/product-reviews/'+asin:'/reviews';
      const seen=[];let fail=true;
      function review(text,star) {
        return amazon ? '<article data-hook="review"><i data-hook="review-star-rating">'+star+'.0 out of 5 stars</i><span data-hook="review-body">'+text+'</span></article>' :
          '<article><span class="ui-review-capability-comments__review__rating" aria-label="Avaliação '+star+' de 5"></span><p class="ui-review-capability-comments__comment__content">'+text+'</p></article>';
      }
      await page.route('**/*',route=>{
        const u=new URL(route.request().url());
        if (u.pathname===item) return route.fulfill({contentType:'text/html',body:'<a data-hook="see-all-reviews-link-foot" href="'+hub+'">Reviews</a>'});
        const n=Number(u.searchParams.get('p') || 1);seen.push(n);
        if(n===3 && fail) return route.fulfill({status:503,body:'unavailable'});
        const rows=n===1?Array.from({length:20},(_,i)=>['high '+i,5]):n===2?[['repeat',2],['repeat',2],['four',4]]:
          n===3?[['repeat',2],['one',1],['three',3]]:Array.from({length:12},(_,i)=>['two '+i,2]);
        return route.fulfill({contentType:'text/html',body:rows.map(([text,star])=>review(text,star)).join('')+(n<4?'<a rel="next" href="'+hub+'?p='+(n+1)+'">Next</a>':'')});
      });
      await page.goto(base+item);
      const first=await getReviews(page,domain,60,null,{asin});
      assert.match(first.reason,/503/);
      assert.equal(first.pages.length,0);
      fail=false;
      await page.goto(base+item);
      const done=await getReviews(page,domain,60,first.retry,{asin});
      assert.deepEqual(seen,[1,2,3,3,4]);
      assert.equal(done.complete,true);
      assert.equal(new Set(done.comments).size,15);
      assert.deepEqual(done.pages.map(row=>row.stars),[1,...Array(13).fill(2),3]);
      assert.equal(done.comments[0],'one');
      assert.match(done.pages[0].url,/p=3/);
    } finally { await browser.close(); }
  });
}
test('星级入口优先访问一星；一星满 15 条直接停止', {skip:process.env.WORKBENCH_EGO_TEST !== '1'}, async()=>{
  const browser=await launchEgoTestBrowser();
  try {
    const page=await browser.newPage(), domain='mercadolibre.com.mx', seen=[];
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if (u.pathname==='/item') return route.fulfill({contentType:'text/html',body:'<a href="/reviews">Opiniones</a>'});
      const star=Number(u.searchParams.get('rating'));seen.push(star);
      const filters=[5,3,2,1,4].map(n=>'<a href="/reviews?rating='+n+'">'+n+'</a>').join('');
      const rows=Array.from({length:20},(_,i)=>'<article><span aria-label="'+(star || 5)+' de 5"></span><p class="ui-review-capability-comments__comment__content">'+star+'-'+i+'</p></article>').join('');
      return route.fulfill({contentType:'text/html',body:filters+rows});
    });
    await page.goto('https://www.'+domain+'/item');
    const result=await getReviews(page,domain,100);
    assert.deepEqual(seen,[0,1]);
    assert.equal(result.comments.length,15);
    assert.ok(result.pages.every(p=>p.stars===1));
  } finally { await browser.close(); }
});
