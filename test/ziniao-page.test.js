import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { closeMercadoPage, openMercadoPage } from '../lib/ziniao-page.js';

const buyer = {storeId:'mx1',storeName:'前台',platformName:'MercadoLibre前台-墨西哥'};
const mexico = {storeId:'mx2',storeName:'本土',platformName:'MercadoLibre-墨西哥-本土'};
const brasil = {storeId:'br1',storeName:'巴西本土',platformName:'MercadoLibre-巴西-本土'};

function cli(stores=[buyer,mexico,brasil], canClose=true) {
  const calls = [];
  const tabs = new Map([['original',{targetId:'original',url:'https://seller.example/',selected:true}]]);
  const windows = new Map();
  let sequence = 0;
  async function run(args,input) {
    calls.push(args);
    const option = flag => args[args.indexOf(flag)+1];
    const tab = tabs.get(option('--target-id'));
    switch (args.slice(0,2).join(' ')) {
      case 'store list': return {items:stores};
      case 'store open': return {};
      case 'page list': return {pages:[...tabs.values()]};
      case 'page select': return tab;
      case 'page visit':
        tab.url = option('--url');
        return {url:tab.url};
      case 'page exec': {
        assert.ok(tab,'explicit target is present');
        const window = windows.get(tab.targetId) || {
          open(url) {
            const targetId='tab'+ ++sequence;
            tabs.set(targetId,{targetId,url});
            return {close(){if(canClose)tabs.delete(targetId);}};
          },
          close() { if(canClose) tabs.delete(tab.targetId); }
        };
        windows.set(tab.targetId,window);
        const document = {title:'Mercado Libre',querySelector:()=>null};
        const result = await runInNewContext(input,{window,document,location:{href:tab.url},
          performance:{getEntriesByType:()=>[{responseStatus:200}]},setTimeout:fn=>fn()});
        return {targetId:tab.targetId,result};
      }
      default: throw Error('Unexpected CLI command '+args.join(' '));
    }
  }
  return {run,calls,tabs};
}

test('Mexico opens only the configured environment and parallel tasks use independent targets',async()=>{
  const {run,calls,tabs}=cli();
  const env={WORKBENCH_ZINIAO_MX_STORE_ID:'mx2',WORKBENCH_ZINIAO_EXCLUDED_STORE_IDS:'mx1'};
  const [first,second]=await Promise.all([openMercadoPage('mx',{run,env}),openMercadoPage('MX',{run,env})]);
  assert.notEqual(first.reference.targetId,second.reference.targetId);
  assert.ok(calls.filter(args=>args[1]==='open').every(args=>args.includes('mx2') && args.includes('本土')));
  assert.equal((await first.goto('https://www.mercadolibre.com.mx/')).status(),200);
  assert.equal(await first.title(),'Mercado Libre');
  assert.equal(first.url(),'https://www.mercadolibre.com.mx/');
  const resumed=await openMercadoPage('mx',{run,env,resume:first.reference});
  assert.deepEqual(resumed.reference,first.reference);
  await assert.rejects(()=>first.goto('https://www.mercadolivre.com.br/'),/市场不符/u);
  assert.equal(calls.filter(c=>c[0]==='page' && c[1]==='visit').length,1);
  await closeMercadoPage(resumed.reference,run);
  assert.equal(tabs.has(second.reference.targetId),true);
  assert.equal(tabs.get('original').url,'https://seller.example/');
  const replacement=await openMercadoPage('mx',{run,env,resume:first.reference});
  assert.notEqual(replacement.reference.targetId,first.reference.targetId);
});

test('ambiguous country requires exact binding and rejects wrong-country or wrong-platform IDs',async()=>{
  const other={...brasil,storeId:'br2',storeName:'第二家'};
  const {run,calls}=cli([buyer,brasil,other,{...brasil,storeId:'wrong',platformName:'TikTok Shop-巴西-本土'}]);
  await assert.rejects(()=>openMercadoPage('br',{run,env:{WORKBENCH_ZINIAO_BR_STORE_ID:''}}),/WORKBENCH_ZINIAO_BR_STORE_ID/u);
  await assert.rejects(()=>openMercadoPage('mx',{run,env:{WORKBENCH_ZINIAO_MX_STORE_ID:'mx1',WORKBENCH_ZINIAO_EXCLUDED_STORE_IDS:'other, mx1'}}),/禁用/u);
  assert.equal(calls.length,0);
  for (const id of ['mx1','wrong']) {
    await assert.rejects(()=>openMercadoPage('br',{run,env:{WORKBENCH_ZINIAO_BR_STORE_ID:id}}),/不符/u);
  }
  assert.equal(calls.some(args=>args[1]==='open'),false);
  const page=await openMercadoPage('BR',{run,env:{WORKBENCH_ZINIAO_BR_STORE_ID:'br2'}});
  assert.equal(page.reference.storeId,'br2');
  await page.close();
  assert.equal(page.isClosed(),true);
});

test('storefront preventing script close retains only that job tab and returns cleanup status',async()=>{
  const {run,tabs}=cli(undefined,false);
  const page=await openMercadoPage('mx',{run,env:{WORKBENCH_ZINIAO_MX_STORE_ID:'mx2'}});
  assert.equal(await page.close(),false);
  assert.equal(page.isClosed(),false);
  assert.ok(tabs.has(page.reference.targetId));
  assert.ok(tabs.has('original'));
});
