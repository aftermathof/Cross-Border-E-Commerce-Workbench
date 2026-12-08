import test from 'node:test';
import assert from 'node:assert/strict';
import { CollectionPages } from '../lib/browser.js';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { bluewhaleDiscovery, collectBatch, mergeMercadoDiscovery } from '../lib/workbench-collection.js';
import { libraryKnownIds, mercadoOfferUrl, prepareLibraryResearch, productIdentity, selectLibraryCompetitors } from '../lib/library-research.js';

test('美国站库内案例不占新采集名额，限量试跑先取当地案例', () => {
  const refs = Array.from({length:7}, (_,i)=>({平台:'Amazon',ASIN:'B00000000'+i}));
  const local = [{平台:'美客多',商品ID:'MLB321'},{平台:'美客多',商品ID:'MLB322'}];
  assert.deepEqual(selectLibraryCompetitors([...refs,...local]),[...local,...refs]);
  assert.deepEqual(selectLibraryCompetitors([...refs,...local],3),[...local,refs[0]]);
});

test('Amazon 续跑跳过已调入和已采集 ASIN，收齐第五个新商品后停止', {skip:process.env.WORKBENCH_EGO_TEST!=='1'},async()=>{
  const browser=await launchEgoTestBrowser();
  try {
    const ctx=await browser.newContext(), first=await ctx.newPage();
    const row=(n,collector)=>({ASIN:'B'+String(n).padStart(9,'0'),平台:'Amazon',batch:'current',collector});
    const imported=Array.from({length:7},(_,i)=>row(i+1,'library'));
    const saved=Array.from({length:4},(_,i)=>row(i+11,'amazon'));
    const project={market:'br',price:100,batch:'current',collection:{官网竞品:[...imported,...saved,saved[0]]}};
    const visits=[];
    await ctx.route('https://www.amazon.com/dp/*',route=>{
      const asin=route.request().url().split('/').at(-1);
      visits.push(asin);
      return route.fulfill({contentType:'text/html',body:'<h1 id="productTitle">Laser level</h1><input id="ASIN" value="'+asin+'">'});
    });
    const fifth=row(15,'amazon');
    const items=[imported[0],saved[0],fifth,row(16,'amazon')].map(r=>({asin:r.ASIN,url:'https://www.amazon.com/dp/'+r.ASIN}));
    let cursor={items,index:0};
    for(let i=0;i<4;i++){
      const result=await collectBatch({source:'amazon',project,cursor},{browser:run=>run(first)});
      assert.equal(result.error,null);assert.equal(result.done,i===3);
      const collected=result.rows.官网竞品 || [];
      assert.deepEqual(collected.map(r=>r.ASIN),i===2?[fifth.ASIN]:[]);
      project.collection.官网竞品.push(...collected.map(r=>({...r,batch:'current',collector:'amazon'})));
      cursor=result.cursor;
    }
    assert.deepEqual(visits,[fifth.ASIN]);
  } finally {await browser.close();}
});

test('Amazon 搜索先排除库内 ASIN，同名的不同 ASIN 分别进入候选', {skip:process.env.WORKBENCH_EGO_TEST!=='1'},async()=>{
  const browser=await launchEgoTestBrowser();
  try {
    const ctx=await browser.newContext(), first=await ctx.newPage();
    const imported=Array.from({length:12},(_,i)=>'B'+String(i).padStart(9,'0'));
    const fresh=['B000000012','B000000013'];
    const entries=[...imported,...fresh,fresh[0]];
    await ctx.route('https://www.amazon.com/s?*',route=>route.fulfill({contentType:'text/html',
      body:entries.map(asin=>'<div data-component-type="s-search-result" data-asin="'+asin+'"><h2>Laser level</h2></div>').join('')}));
    const project={market:'br',price:100,englishQuery:'laser level',knownCaseIds:imported.map(id=>'amazon:asin:'+id)};
    const result=await collectBatch({source:'amazon',project},{browser:run=>run(first),ask:async()=>({
      matches:fresh.map((_,index)=>({index,reason:'同类激光水平仪'}))})});
    assert.equal(result.error,null);
    assert.deepEqual(result.cursor.items.map(item=>item.asin),fresh);
  } finally {await browser.close();}
});

const catalog='https://www.mercadolivre.com.br/modelo/p/MLB9000';
const link=id=>catalog+'?pdp_filters=item_id:'+id;
const makeCase=(id,extra={})=>({platform:'mercadolibre',kind:'competitor',id:'mercadolibre:'+id,productId:id,
  url:link(id),priceUrl:link(id),market:'br',categoryId:'MLB5412',title:'Secador '+id,sourceEvidence:'Ficha do vendedor',
  price:100,priceStatus:'已核实',priceType:'discounted',priceCurrency:'BRL',priceSource:'R$100 no Pix',
  functions:['干发'],uses:['家用'],bullets:['Compacto'],description:'Uso doméstico',...extra});
const book={project:{market:'BR',price:150,name:'吹风机',categoryId:'MLB5412',categoryName:'吹风机'},
  sheets:{'本品资料':[{field:'本品资料',value:'本品官网 '+link('MLB111')+'\n家用 1600 W',confirmed:true}]}};

test('仅当前库内商品参与去重，忽略历史排除记录并核对同币种同报价价格证据',async()=>{
  const pool=[makeCase('MLB111'),makeCase('MLB222'),makeCase('MLB333',{priceCurrency:'USD'}),
    makeCase('MLB444',{price:250}),makeCase('MLB555',{priceType:'original'}),makeCase('MLB666',{priceUrl:link('MLB777')}),
    makeCase('MLB888',{title:'Bico concentrador',functions:['配件']})];
  const result={methods:[{id:'title-review',stage:'title'}],cases:pool,excludedIds:['mercadolibre:MLB777'],excludedProducts:[makeCase('MLB777')]};
  const actual=await prepareLibraryResearch({book,cases:async(action,where)=>{
    assert.equal(action,'list'); assert.deepEqual(where,{market:'br',categoryId:'MLB5412'}); return result;
  },ask:async prompt=>{
    const payload=JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(payload.candidates.map(x=>x.key),['mercado:offer:MLB222','mercado:offer:MLB888']);
    assert.ok(payload.facts[0].value.includes('1600 W'));
    return {matches:[{id:'mercado:offer:MLB222',reason:'同为家用吹风机'}]};
  }});
  assert.deepEqual(actual.methods,result.methods);
  assert.equal(actual.rows.length,1);
  assert.deepEqual([actual.rows[0].商品ID,actual.rows[0].价格,actual.rows[0].页面要点],['MLB222',100,['Compacto']]);
  assert.deepEqual(actual.knownIds,libraryKnownIds(result,book));
  assert.equal(actual.knownIds.length,7);
  assert.ok(!actual.knownIds.includes('mercado:offer:MLB777'));
  assert.ok(!actual.knownIds.includes('mercado:catalog:MLB9000'));
});

test('复用榜单卡片价时仍核对卡片、类目与价格来源，保留名次',async()=>{
  const ranking='https://www.mercadolivre.com.br/mais-vendidos/MLB5412#origin=pdp';
  const card={url:ranking,categoryId:'MLB5412',rank:7};
  const make=(id,extra)=>makeCase(id,{priceUrl:ranking,priceRanking:card,...extra});
  const cases=[make('MLB222'),make('MLB333',{priceRanking:{...card,categoryId:'MLB888'}}),
    make('MLB444',{priceRanking:{...card,rank:21}}),make('MLB555',{priceUrl:link('MLB666')}),
    make('MLB777',{url:link('MLB888')}),make('MLB999',{priceRanking:undefined})];
  const result=await prepareLibraryResearch({book,cases:async()=>({cases}),ask:async prompt=>{
    const {candidates}=JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(candidates.map(item=>item.key),['mercado:offer:MLB222']);
    return {matches:[{id:candidates[0].key,reason:'同类商品'}]};
  }});
  assert.equal(result.rows[0].价格证据位置,ranking);
  assert.equal(result.rows[0].排名,7);
  assert.equal(productIdentity('mercado',ranking),'');
});

test('同目录中的报价独立，保留搜索卡片的报价定位，Amazon 用 ASIN',()=>{
  assert.equal(productIdentity('mercado',catalog),'mercado:catalog:MLB9000');
  for(const [id,suffix] of [['MLB111','?pdp_filters=item_id%3AMLB111'],['MLB222','#wid=MLB222&sid=search']]){
    const clean=mercadoOfferUrl(catalog+suffix,'mercadolivre.com.br');
    assert.equal(productIdentity('mercado',clean),'mercado:offer:'+id);
  }
  assert.equal(productIdentity('bluewhale',null,'mlb-12345'),'mercado:offer:MLB12345');
  assert.equal(productIdentity('amazon','https://www.amazon.com/gp/product/B001234567'),'amazon:asin:B001234567');
});

test('续跑跳过刚入库的报价或 ASIN，保持断点和评论配额且不连接浏览器',async()=>{
  for(const [source,item,key] of [
    ['mercado',{productId:'MLB9000',url:link('MLB111')},'mercado:offer:MLB111'],
    ['amazon',{asin:'B012345678',url:'https://www.amazon.com/dp/B012345678'},'amazon:asin:B012345678']]){
    const cursor={items:[item],index:0,reviewItems:3};
    const result=await collectBatch({source,project:{market:'br',price:189,knownCaseIds:[key]},cursor},
      {browser:()=>{throw Error('不应打开浏览器')}});
    assert.equal(result.error,null);assert.equal(result.done,true);assert.equal(result.cursor.index,1);
    assert.equal(result.cursor.reviewItems,3);assert.deepEqual(result.rows,{});
  }
});

test('只补本批同市场已核价的近月高销量报价，排序保留搜索来源和不同卖家',()=>{
  const candidate=(id,units,extra={})=>({id,商品ID:id,站点:'MLB',查询类目ID:'MLB5412',价格核对状态:'已核实',
    币种:'BRL',价格依据:'官网 Pix',评论数:1,总销量:2000,'30天销量':units,折后价:150,标题:'Secador '+id,
    链接:link(id),batch:'b',...extra});
  const blue=bluewhaleDiscovery({market:'br',categoryId:'MLB5412',price:150,batch:'b',knownCaseIds:['mercado:offer:MLB404'],
    collection:{'蓝鲸候选':[candidate('MLB222',500),candidate('MLB333',1400),candidate('MLB404',900),
      candidate('MLB405',70,{batch:'old'}),candidate('MLB406',1200,{价格:226}),candidate('MLB407',1300,{链接:link('MLB999')})]}});
  assert.deepEqual(blue.map(x=>x.productId),['MLB333','MLB222']);
  const merged=mergeMercadoDiscovery([{url:link('MLB111'),productId:'MLB111',title:'A'},
    {url:link('MLB222'),productId:'MLB222',badge:'Mais vendido',title:'B'}],blue);
  assert.deepEqual(merged.map(x=>x.productId),['MLB111','MLB333','MLB222']);
  assert.deepEqual([merged[2].discovery,merged[2].badge,merged[2].blueUnits30],['美客多搜索、蓝鲸参考','Mais vendido',500]);
});

test('蓝鲸跳过缺项商品、保存全缺项批次，续跑仍能识别后面的有效报价', {skip:process.env.WORKBENCH_EGO_TEST!=='1'},async()=>{
  const browser=await launchEgoTestBrowser();
  try {
    const ctx=await browser.newContext();
    const first=await ctx.newPage();
    const visits=[];
    const ranges=['价格(BRL)','总销量','总评论数'].map(label=>'<div class="xpNumRangeField"><span class="search-label">'+label+'</span><input placeholder="低"><input placeholder="高"></div>').join('');
    const html='<label class="el-radio-button"><input type=radio value="MLB" checked>BR</label><button>重置</button><button>查询</button>'+
      '<div class="categoryTree"><input placeholder="请输入当地语言/中文或类目ID"><button>已选(1)</button><div class="el-tree-node" data-key="MLB5412"><div class="el-tree-node__content"><label class="el-checkbox"><input type=checkbox checked>吹风机</label></div></div></div>'+ranges+
      '<div class="vxe-toolbar"><span class="el-alert__title">结果数：5 , 耗时：0.01 秒</span></div>'+
      '<div class="el-pagination"><span class="el-pagination__total">共计 5 条</span><span class="el-pagination__sizes"><input value="50 条"></span><li class="is-active number">1</li></div>'+
      '<div class="vxe-table--body-wrapper body--wrapper"><table class="vxe-table--body">'+
      ['<td>无编号</td>','<td>另一件无编号</td><td>99.00 (BRL)</td>','<td>商品ID: MLB222</td><td>99.00 (BRL)</td>',
        '<td><a href="'+link('MLB111')+'">吹风机</a> 商品ID: MLB111</td><td>99.00 (BRL)</td>',
        '<td><a href="'+link('MLB333')+'">吹风机</a> 商品ID: MLB333</td><td>99.00 (BRL)</td>']
        .map(cells=>'<tr class="vxe-body--row">'+cells+'</tr>').join('')+'</table></div>';
    await ctx.route('**/*',route=>{visits.push(new URL(route.request().url()).hostname);return route.fulfill({contentType:'text/html; charset=utf-8',body:html});});
    const project={market:'br',categoryId:'MLB5412',categoryPath:'吹风机',price:189,knownCaseIds:['mercado:offer:MLB111']};
    const buyer=await browser.newPage(), officialVisits=[];
    await buyer.route('**/*', route=>{
      officialVisits.push(route.request().url());
      return route.fulfill({contentType:'text/html; charset=utf-8',body:'<h1>Secador</h1>'});
    });
    const pages=new CollectionPages(undefined, async market=>{
      assert.equal(market,'br');
      return buyer;
    });
    const browserHook={browser:run=>run(first),pages};
    const start=await collectBatch({source:'bluewhale',project},browserHook);
    const listPage=ctx.pages().find(page=>page!==first);
    assert.ok(listPage);
    assert.equal(start.error,null);assert.equal(start.done,false);assert.equal(start.cursor.offset,2);
    assert.equal(start.coverage.observedCount,2);assert.deepEqual(start.coverage.observedIds,[]);
    assert.deepEqual(start.coverage.核价记录.map(r=>r.页内行号),[1,2]);
    assert.match(start.coverage.核价记录[0].原因,/商品 ID、官网链接、BRL 报价/);
    const result=await collectBatch({source:'bluewhale',project:{...project,bluewhaleProgress:[start.coverage]},cursor:start.cursor},browserHook);
    assert.equal(result.error,null);assert.equal(result.done,false);
    assert.deepEqual(result.rows,{'蓝鲸候选':[]});
    assert.deepEqual(result.coverage.核价记录.map(r=>r.状态),['已跳过','库内已记录']);
    assert.equal(result.coverage.核价记录[0].原因,'缺少官网链接');
    assert.deepEqual(officialVisits,[]);
    const final=await collectBatch({source:'bluewhale',project:{...project,bluewhaleProgress:[start.coverage,result.coverage]},cursor:result.cursor},browserHook);
    assert.equal(final.error,null);
    assert.equal(final.done,true);
    assert.equal(final.coverage.核价记录[0].状态,'待核实');
    assert.equal(productIdentity('mercado',officialVisits[0]),'mercado:offer:MLB333');
    assert.equal(officialVisits.length,1);
    assert.deepEqual(ctx.pages(),[first,listPage]);
    assert.ok(visits.every(site=>site==='xp.lingdongsz.com'));
    await pages.close();
    assert.deepEqual(ctx.pages(),[first]);
  } finally {await browser.close();}
});

test('官网入口采用卡片现价并复用蓝鲸已采到的官网价格', {skip:process.env.WORKBENCH_EGO_TEST!=='1'},async()=>{
  const browser=await launchEgoTestBrowser();
  try {
    const ctx=await browser.newContext(), first=await ctx.newPage(), detailVisits=[];
    await ctx.route('**/*',route=>{
      const u=new URL(route.request().url());
      let html='';
      const entry=(id,title)=>'<div class="ui-search-result__wrapper"><div class="poly-card"><a class="poly-component__title" href="'+link(id)+'">'+title+'</a><div class="poly-price__current"><span class="andes-money-amount"><span class="andes-money-amount__currency-symbol">R$</span><span class="andes-money-amount__fraction">150</span></span></div></div></div>';
      if(u.pathname==='/') {
        html='<form action="/search"><input name="as_word"></form>';
      } else if(u.pathname==='/search') {
        assert.equal(u.searchParams.get('as_word'),'Secadores');
        html=entry('MLB701','首屏入口');
      } else if(u.search.includes('MLB701')) {
        html='<nav class="andes-breadcrumb"><a href="/parent">父类</a><a href="/category">Secadores</a><a href="/secador">Secador portátil</a></nav>';
      } else if(u.pathname==='/category') {
        html=entry('MLB702','品类首件')+entry('MLB703','中间页第二件');
      } else if(u.search.includes('MLB702')) {
        html='<a href="/mais-vendidos/MLB5412">1º em Secadores</a>';
      } else if(u.pathname==='/mais-vendidos/MLB5412') {
        html=Array.from({length:21},(_,i)=>i===19?entry('MLB222','Secador MLB222'):entry('MLB'+(800+i),'配件')).join('');
      } else {
        const id=u.searchParams.get('pdp_filters')?.split(':')[1];
        detailVisits.push(id);
        html='<h1>Secador '+id+'</h1><div class="ui-pdp-subtitle">+50 vendidos</div><input name="item_id" value="'+id+'"><div class="ui-pdp-price"><div class="ui-pdp-price__second-line"><meta itemprop="price" content="130"><span class="andes-money-amount"><span class="andes-money-amount__currency-symbol">R$</span>130</span></div></div>';
      }
      return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
    });
    const project={market:'br',batch:'x',price:150,query:'泛词',localName:'Secadores',categoryId:'MLB5412',knownCaseIds:['mercado:offer:MLB111'],
      collection:{'蓝鲸候选':[{id:'x/bluewhale:MLB333',batch:'x',商品ID:'MLB333',站点:'MLB',查询类目ID:'MLB5412',
        价格核对状态:'已核实',币种:'BRL',价格依据:'当前成交价',评论数:22,总销量:400,'30天销量':77,折后价:135,标题:'Secador C',链接:link('MLB333')}]}};
    const services={pages:{getMercado:async()=>first},ask:async prompt=>{
      const {candidates}=JSON.parse(prompt.split('\n').at(-1));
      assert.equal(candidates.length,21); // 20 official slots and one Blue Whale lead.
      return {matches:candidates.filter(c=>c.title.startsWith('Secador')).map(c=>({index:c.index,reason:'家用干发'}))};
    }};
    const search=await collectBatch({source:'mercado',project},services);
    assert.equal(search.error,null);
    assert.deepEqual(detailVisits,[]);
    assert.deepEqual(search.cursor.items.map(item=>item.productId),['MLB333','MLB222']);
    const second=await collectBatch({source:'mercado',project,cursor:{...search.cursor,index:1}},services);
    assert.equal(second.error,null);
    assert.equal(second.rows['官网竞品'][0].价格,150);
    assert.match(second.rows['官网竞品'][0].价格依据,/销量榜卡片/);
    assert.equal(second.rows['官网竞品'][0].排名,20);
    assert.match(second.rows['官网竞品'][0].榜单证据位置,/mais-vendidos\/MLB5412$/);
    const third=await collectBatch({source:'mercado',project,cursor:search.cursor},services);
    assert.equal(third.error,null);
    const row=third.rows['官网竞品'][0];
    assert.deepEqual([row.商品ID,row.价格,row.蓝鲸参考30天销量,row.销量],['MLB333',135,77,50]);
    assert.equal(row.发现来源,'蓝鲸参考');
  } finally {await browser.close();}
});


test('续跑遇到同目录、标题与规格的另一个报价，跳过重复详情和评论',async()=>{
  const current={title:'NLR 020',url:link('MLB222'),productId:'MLB222'};
  const saved={标题:current.title,链接:link('MLB111'),商品ID:'MLB111',batch:'b'};
  const result=await collectBatch({source:'mercado',project:{market:'br',price:250,batch:'b',collection:{官网竞品:[saved]}},
    cursor:{items:[current],index:0,reviewItems:3}}, {browser:()=>{throw Error('不应打开浏览器')}});
  assert.equal(result.done,true);
  assert.equal(result.cursor.reviewItems,3);
  assert.match(result.coverage.note,/同目录同规格/u);
});
