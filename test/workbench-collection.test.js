import test from 'node:test';
import assert from 'node:assert/strict';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { filterScope, matchExportedCandidates, readCandidate, verifyBluePrice } from '../skills/wo-lanjing-scrab/scripts/collect.js';
import { collectBatch, mercadoId, salesEvidence } from '../lib/workbench-collection.js';
import { CollectionPages } from '../lib/browser.js';
import { currentOffer } from '../lib/workbench-prices.js';

test('一个任务按站点复用，关闭后重建，接力继续使用原标签，仅回收该任务的页面', {skip:process.env.WORKBENCH_EGO_TEST!=='1'}, async t=>{
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'workbench-tabs-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const browser=await launchEgoTestBrowser();
  t.after(()=>browser.close());
  const ctx=await browser.newContext(), first=await ctx.newPage();
  const file=join(dir,'tabs.json'), pages=new CollectionPages(file);
  const list=await pages.getEgo(first,'bluewhale');
  assert.equal(await pages.getEgo(first,'bluewhale'),list);
  const amazon=await pages.getEgo(first,'amazon');
  await amazon.close();
  const resume=new CollectionPages(file);
  assert.equal(await resume.getEgo(first,'bluewhale'),list);
  const replacement=await resume.getEgo(first,'amazon');
  assert.notEqual(replacement,amazon);
  await resume.leaveOpen('amazon');
  await resume.close();
  assert.deepEqual(new Set(ctx.pages()),new Set([first,replacement]));
});

test('两站的榜单、详情与联想词直接进入紫鸟，连接失败保留断点', async () => {
  for (const market of ['br','mx']) {
    for (const [source,cursor] of [['mercado',null],['mercado',{items:[{productId:'MLB123'}],index:0}],['suggestions',null]]) {
      const calls = [];
      const result = await collectBatch({source,project:{market,price:100},cursor}, {
        browser:() => assert.fail('美客多不依赖 Ego Lite'),
        pages:{getMercado:async country => { calls.push(country); throw Error('紫鸟连接中断'); }}
      });
      assert.deepEqual(calls,[market]);
      assert.equal(result.error,'紫鸟连接中断');
      assert.equal(result.done,false);
      assert.deepEqual(result.cursor,cursor);
    }
  }
});

test('紫鸟按市场复用标签，进程接力恢复同一个目标，人工验证保留页面', async t => {
  const {mkdtemp,readFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {navigate}=await import('../lib/browser.js');
  const dir=await mkdtemp(join(tmpdir(),'workbench-ziniao-routing-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'targets.json'), calls=[], closed=[];
  const open=async (market,{resume}) => {
    const reference=resume || {market,storeId:'store-'+market,targetId:'tab-'+market};
    calls.push({market,resume});
    return {reference,isClosed:()=>false,close:async()=>closed.push(market),
      goto:async()=>null,url:()=>'https://www.mercadolivre.com.br/captcha/wall'};
  };
  const pages=new CollectionPages(file,open);
  const br=await pages.getMercado('br');
  assert.equal(await pages.getMercado('br'),br);
  const mx=await pages.getMercado('mx');
  assert.notEqual(mx,br);
  const next=new CollectionPages(file,open);
  const resumedBr=await next.getMercado('br');
  await next.getMercado('mx');
  assert.deepEqual(calls.slice(2),[{market:'br',resume:br.reference},{market:'mx',resume:mx.reference}]);
  await assert.rejects(navigate(resumedBr,'https://www.mercadolivre.com.br'),/紫鸟买家页面/);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{'ziniao:mx':mx.reference});
  await next.close();
  assert.deepEqual(closed,['mx']);
});

test('联想词通过当地买家搜索框输入一次，并保存该站的原词', {skip:process.env.WORKBENCH_EGO_TEST!=='1'}, async t => {
  const browser=await launchEgoTestBrowser();
  t.after(()=>browser.close());
  for (const [market,domain,query,term] of [
    ['br','mercadolivre.com.br','secador de cabelo','secador de cabelo portátil'],
    ['mx','mercadolibre.com.mx','secadora de cabello','secadora de cabello portátil']
  ]) {
    const page=await browser.newPage(), inputs=[];
    await page.route('**/*', route=>route.fulfill({contentType:'text/html; charset=utf-8',
      body:'<input name="as_word" aria-controls="matches"><ul id="matches" hidden><li role="option">'+term+
        '</li></ul><script>document.querySelector("input").oninput=()=>matches.hidden=false</script>'}));
    page.inputSearch=async (selector,text,{submit})=>{
      inputs.push({text,submit});
      await page.locator(selector).fill(text);
    };
    const result=await collectBatch({source:'suggestions',project:{market,price:100,query}}, {
      browser:()=>assert.fail('美客多联想词不打开 Ego Lite'),
      pages:{getMercado:async country=>{assert.equal(country,market);return page;}}
    });
    assert.equal(result.error,null);
    assert.deepEqual(inputs,[{text:query,submit:false}]);
    assert.deepEqual(result.rows.关键词.map(row=>[row.关键词,row.站点,new URL(row.证据位置).hostname]),
      [[term,market.toUpperCase(),'www.'+domain]]);
    await page.close();
  }
});

for (const [market, site] of [['br','MLB'],['mx','MLM']]) {
  test(market+' validates scope, inclusive prices, independent review and unit thresholds',()=>{
    const scope=filterScope({market,price:189,categoryId:site+'5412',categoryPath:'美容和个人护理 › 头发护理 › 吹风机'});
    assert.deepEqual([scope.minPrice,scope.maxPrice],[94.5,283.5]);
    const sample={商品ID:site+'2750596603',类目:'Beleza(美容和个人护理) -> Cabelo(头发护理) -> Secador(吹风机)',
      总销量:2,评论数:1,价格:94.5,'7天销量':0};
    assert.equal(readCandidate(sample,scope)['7天销量'],0);
    assert.equal(readCandidate({...sample,价格:283.5},scope).蓝鲸同步售价,283.5);
    assert.equal(readCandidate({售价:200,...sample},scope).蓝鲸同步售价,94.5);
    assert.equal(readCandidate({...sample,价格:'',折后价:200},scope).蓝鲸同步售价,200);
    for(const bad of [{评论数:0},{总销量:1},{价格:285},{总销量:''},{类目:'其他'},{币种:'USD'}]){
      assert.throws(()=>readCandidate({...sample,...bad},scope));
    }
  });
}
test('蓝鲸导出保留可核实商品并按请求 ID 记录缺项，每件只计一次',()=>{
  const scope=filterScope({market:'br',price:100,categoryId:'MLB42'});
  const valid={商品ID:'MLB123',类目ID:'MLB42',价格:100,总销量:5,评论数:1};
  const skipped=new Map();
  const rows=matchExportedCandidates([{...valid,商品ID:'MLB124',总销量:''},{价格:100},valid],
    ['MLB123','MLB124','MLB125'],scope,skipped);
  assert.deepEqual(rows.map(row=>row.商品ID),['MLB123']);
  assert.deepEqual([...skipped],[['MLB124','导出记录缺少可核对的总销量'],['MLB125','原生导出缺少该商品的可识别记录']]);
  assert.throws(()=>matchExportedCandidates([valid,valid],['MLB123'],scope,new Map()),/ID 不一致/);
});

test('catalog and listing identities and visible sales intervals',()=>{
  assert.equal(mercadoId('https://www.mercadolivre.com.br/title/p/MLB81071262?pdp_filters=item_id:MLB5519669213'),'MLB81071262');
  assert.equal(mercadoId('https://produto.mercadolivre.com.br/MLB-5519669213-sample-_JM'),'MLB5519669213');
  assert.deepEqual(salesEvidence('Novo | +10 mil vendidos','mercado'),{销量原文:'+10 mil vendidos',销量:10000,销量周期:'未知',数值口径:'下限'});
  assert.deepEqual(salesEvidence('1.5K+ bought in past month','amazon'),{销量原文:'1.5K+ bought in past month',销量:1500,销量周期:'过去一个月',数值口径:'下限'});
  assert.equal(salesEvidence('120 reviews','amazon').销量,'');
});

test('普通商品按类目名、完整 ID 定位同名项，可沿用旧断点', {skip:process.env.WORKBENCH_EGO_TEST!=='1'},async()=>{
  const browser=await launchEgoTestBrowser();
  try {
    const localName='Secadoras de cabello', categoryName='吹风机';
    const scenarios=[
      {names:{localName,categoryName},expected:[localName]},
      {names:{localName,categoryName},expected:[localName,categoryName]},
      {names:{localName,categoryName},expected:[localName,categoryName,'MLM42']},
      {names:{},expected:['MLM42']}
    ];
    for (const {names,expected} of scenarios) {
      const ctx=await browser.newContext();
      const first=await ctx.newPage();
      const observed=[];
      await ctx.exposeFunction('recordQuery',value=>observed.push(value));
      const ranges=['价格(MXN)','总销量','总评论数'].map(label=>
        '<div class="xpNumRangeField"><span class="search-label">'+label+'</span><input placeholder="低"><input placeholder="高"></div>').join('');
      const html=`<label class="el-radio-button"><input type="radio" name="market" value="MLB" id="br">巴西</label>
        <label class="el-radio-button"><input type="radio" name="market" value="MLM" id="mx" checked>墨西哥</label>
        <button onclick="br.checked=true">重置</button>
        <div class="categoryTree"><input id="category" placeholder="请输入当地语言/中文或类目ID">
          <div class="el-tree-node" data-key="MLM43"><div class="el-tree-node__content">
            <label class="el-checkbox"><input id="other" type="checkbox">吹风机</label></div></div>
          <div class="el-tree-node" data-key="MLM42" hidden><div class="el-tree-node__content">
            <label class="el-checkbox"><input id="leaf" type="checkbox">吹风机</label></div></div>
          <button id="selected">已选(0)</button></div>${ranges}
        <button id="search">查询</button><div class="vxe-toolbar"><span class="el-alert__title"></span></div>
        <script>
          category.oninput=()=>{
            recordQuery(category.value);
            leaf.closest('.el-tree-node').hidden=category.value!==${JSON.stringify(expected.at(-1))};
          };
          leaf.onchange=()=>selected.textContent=leaf.checked?'已选(1)':'已选(0)';
          search.onclick=()=>document.querySelector('.el-alert__title').textContent=
            mx.checked && leaf.checked && !other.checked && ['Secadoras de cabello','吹风机','MLM42'].includes(category.value)
            ? '结果数：0 , 耗时：0.01 秒' : '筛选错误';
        </script>`;
      await ctx.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:html}));
      const cursor={signature:'ff5f5935bca445532091726775ce41a3e2a4b8ebb6110d1f547d9300e7db3be0',page:1,offset:0,total:0,size:0};
      const result=await collectBatch({source:'bluewhale',cursor,project:{market:'mx',price:150,categoryId:'MLM42',...names}},
        {browser:fn=>fn(first)});
      assert.deepEqual(observed,expected);
      assert.equal(result.error,null);
      assert.equal(result.coverage.total,0);
    }
  } finally {await browser.close();}
});
test('蓝鲸按本轮已保存的不同商品计数，扫描超过 15 行仍能补采', async () => {
  const rows = Array.from({length:14},(_,i)=>({batch:'b',collector:'bluewhale',商品ID:'MLB'+i}));
  const project = {batch:'b',market:'br',price:100,sampleLimit:5,collection:{蓝鲸候选:[...rows,rows[0],{...rows[0],attempt:'old',商品ID:'MLB99'}]}};
  const cursor={page:2,size:20,offset:4};
  let opened=false;
  const browser=()=>{opened=true; throw Error('测试断点');};
  const partial=await collectBatch({source:'bluewhale',project,cursor},{browser});
  assert.equal(opened,true);
  assert.equal(partial.done,false);
  assert.equal(partial.error,'测试断点');
  project.collection.蓝鲸候选.push({...rows[0],商品ID:'MLB14'});
  const full=await collectBatch({source:'bluewhale',project,cursor},{browser:()=>assert.fail('已收齐')});
  assert.equal(full.done,true);
  assert.equal(full.error,null);
});

test('旧官网断点跳过第六个官网搜索商品并继续处理蓝鲸线索', async () => {
  const items = Array.from({length:6}, (_,i)=>({productId:'MLB'+(100+i)}));
  items.push({productId:'MLB999', url:'https://produto.mercadolivre.com.br/MLB-999-secador-_JM', blueEvidence:'blue-999'});
  const result = await collectBatch({source:'mercado', project:{market:'br',price:100,knownCaseIds:['mercado:offer:MLB999']},
    cursor:{items,index:5}}, {browser:()=>assert.fail('库内商品应跳过')});
  assert.equal(result.error,null);
  assert.equal(result.done,true);
  assert.deepEqual(result.cursor.items.map(x=>x.productId),['MLB100','MLB101','MLB102','MLB103','MLB104','MLB999']);
});

test('failed source preserves its committed cursor',async()=>{
  const cursor={index:2};
  const result=await collectBatch({project:{market:'mx',price:150},source:'amazon',cursor},{browser:async()=>{throw Error('连接中断')}});
  assert.deepEqual(result,{source:'amazon',rows:{},cursor,done:false,coverage:{},error:'连接中断'});
});
test('Wesco 官网显示 R$548,80，搜索卡片和商品页都可独立采价', {skip:process.env.WORKBENCH_EGO_TEST!=='1'},async()=>{
  const browser=await launchEgoTestBrowser();
  try {
    const page=await browser.newPage();
    const productId='MLB3867539919';
    const url='https://www.mercadolivre.com.br/wesco/p/MLB47129084?pdp_filters=item_id:'+productId;
    const item={productId,url,title:'Wesco WS8911K'};
    const project={market:'br',price:465.65};
    let priceHtml='';
    await page.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',
      body:'<h1>Wesco WS8911K</h1><input name="item_id" value="MLB999"><div class="ui-pdp-variations"></div>'+priceHtml}));
    const services={pages:{getMercado:async()=>page}};
    const read=entry=>collectBatch({project,source:'mercado',cursor:{items:[entry],index:0,query:'nivel laser'}},services);
    const card=await read({...item,price:548.8});
    assert.equal(card.error,null);
    assert.equal(card.rows['官网竞品'][0].价格,548.8);
    assert.equal(Object.hasOwn(card.rows['官网竞品'][0],'折后价'),false);
    assert.match(card.rows['官网竞品'][0].价格依据,/搜索卡片/);
    const missing=await read(item);
    assert.equal(missing.coverage.价格核对状态,'价格待核实');
    priceHtml='<section class="ui-pdp-price"><div class="ui-pdp-price__second-line"><span class="andes-money-amount"><span class="andes-money-amount__currency-symbol">R$</span><span class="andes-money-amount__fraction">548</span>,<span class="andes-money-amount__cents">80</span></span></div></section>';
    const cdn='https://http2.mlstatic.com/';
    const poster=cdn+'D_NQ_NP_699243-MLA102076457614_122025-F.jpg';
    const photo=cdn+'portrait.webp', second=cdn+'back.jpg', detailPhoto=cdn+'details.jpg';
    priceHtml+='<div class="ui-pdp-gallery"><div class="ui-pdp-gallery__wrapper"><div class="ui-pdp-gallery__wrapper"><figure class="ui-pdp-gallery__figure">'+
      '<section class="clip-wrapper ui-pdp-gallery__figure__clip"><img class="clip-wrapper__thumbnail" data-src="'+poster+'"></section></figure></div>'+
      '<figure class="ui-pdp-gallery__figure"><img width="80" height="160" data-zoom="'+photo+'"></figure>'+
      '<figure class="ui-pdp-gallery__figure"><img data-src="'+second+'"></figure></div></div>'+
      '<div class="ui-pdp-description"><img data-src="'+detailPhoto+'"><img data-src="'+poster.replace('-F.jpg','-O.webp')+'">'+
      '<figure><video poster="'+cdn+'detailPoster.jpg"></video><img data-src="'+cdn+'detailPoster.jpg"></figure></div>'+
      '<aside><video poster="'+cdn+'unrelated.jpg"></video></aside>';
    const detail=await read(item);
    assert.equal(detail.error,null);
    assert.equal(detail.rows['官网竞品'][0].价格,548.8);
    assert.deepEqual(detail.rows['官网竞品'][0].主图及轮播图,[photo,second]);
    assert.deepEqual(detail.rows['官网竞品'][0].详情图,[detailPhoto]);
    assert.deepEqual(new Set(detail.rows['官网竞品'][0].视频封面),new Set([poster,cdn+'detailPoster.jpg']));
    const blue=await verifyBluePrice(page,{id:productId,url,title:item.title,price:511},'br',
      {minPrice:232.83,maxPrice:698.47,currency:'BRL'});
    assert.deepEqual([blue.价格,blue.状态],[548.8,'入带']);
    assert.equal(blue.imageUrl,photo);
    assert.deepEqual(new Set(blue.视频封面),new Set([poster,cdn+'detailPoster.jpg']));
    const outside=await read({...item,price:700});
    assert.match(outside.coverage.note,/超出/);
  } finally {await browser.close();}
});

test('use current main offer and selected currency and ignore installment/list prices', {skip:process.env.WORKBENCH_EGO_TEST !== '1'},async()=>{
  const browser=await launchEgoTestBrowser();
  try{
    const page=await browser.newPage();
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:new URL(route.request().url()).hostname.includes('amazon')?
      '<div id="corePriceDisplay_desktop_feature_div"><del class="a-price a-text-price"><span class="a-offscreen">$299.00</span></del><div class="a-price priceToPay"><span class="a-offscreen">$189.00</span></div></div>':
      '<input name="item_id" value="MLB112233"><section class="ui-pdp-price"><del>R$ 172,90</del><div class="ui-pdp-price__second-line"><meta itemprop="price" content="88.20"><span class="andes-money-amount"><span class="andes-money-amount__currency-symbol">R$</span>88,20</span></div>no Pix; R$ 98 em outros meios</section>'}));
    await page.goto('https://www.mercadolivre.com.br/product');
    const actual=await currentOffer(page,'br');
    assert.deepEqual([actual.value,actual.currency,actual.offerIds],[88.2,'BRL',['MLB112233']]);
    assert.ok(actual.raw.includes('no Pix'));
    await page.goto('https://www.amazon.com/dp/B012345678');
    const amazon=await currentOffer(page,'us');
    assert.deepEqual([amazon.value,amazon.currency],[189,'USD']);
  }finally{await browser.close();}
});


test('Amazon 商品页标注千位缩写时按星级写入最多 15 条正文', {skip:process.env.WORKBENCH_EGO_TEST!=='1'},async()=>{
  const browser=await launchEgoTestBrowser();
  try {
    const page=await browser.newPage(), asin='B012345678';
    const html=Array.from({length:18},(_,i)=>'<article data-hook="review"><i data-hook="review-star-rating">'+(i<15?5:1)+' out of 5 stars</i><p data-hook="review-body">review '+i+'</p></article>').join('');
    await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:new URL(r.request().url()).pathname.startsWith('/dp/')?
      '<h1 id="productTitle">Laser</h1><span id="acrCustomerReviewText">(1.2K)</span><a data-hook="see-all-reviews-link-foot" href="/product-reviews/'+asin+'">Reviews</a>':html}));
    const result=await collectBatch({source:'amazon',project:{market:'br',price:100},cursor:{items:[{asin}],index:0}},{
      browser:fn=>fn(page),pages:{getEgo:async()=>page}
    });
    assert.equal(result.error,null);
    assert.equal(result.rows.官网竞品[0].评论数,1200);
    assert.deepEqual(result.rows.评论原文.map(r=>r.星级),[1,1,1,...Array(12).fill(5)]);
    assert.equal(result.rows.官网竞品[0].评论实采条数,15);
  } finally {await browser.close();}
});
