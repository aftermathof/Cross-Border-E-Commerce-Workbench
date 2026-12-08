import test from 'node:test';
import assert from 'node:assert/strict';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { readAmazonGallery } from '../skills/product-highlights/scripts/amazon-gallery.js';
import { uniqueGalleryImages } from '../public/js/gallery-images.js';

test('图库按平台资源去重并保留顺序', () => {
  const cdn = 'https://m.media-amazon.com/images/';
  const main = cdn+'W/experiment/images/I/71abc._AC_SL1500_.jpg';
  const ml = 'https://http2.mlstatic.com/D_NQ_NP_2X_123456-MLB12345678_122026-F.webp';
  assert.deepEqual(uniqueGalleryImages([main,cdn+'I/71abc._AC_US100_.jpg?size=100',ml,
    ml.replace('2X_','').replace('-F.webp','-O-title.jpg')]),[main,ml]);
});

test('已标为视频的普通 JPG 封面及其 CDN 变体不占用商品图片位置',()=>{
  const cdn='https://http2.mlstatic.com/';
  const poster=cdn+'D_NQ_NP_699243-MLA102076457614_122025-F.jpg';
  const variant=poster.replace('NP_','NP_2X_').replace('-F.jpg','-O.webp');
  const photo=cdn+'portrait.jpg';
  assert.deepEqual(uniqueGalleryImages([variant,photo,{media_type:'video',thumbnail:poster}]),[photo]);
  assert.deepEqual(uniqueGalleryImages([poster,cdn+'videos/thumbnail.jpg',cdn+'demo.mp4',{type:'image',url:photo}],[variant]),[photo]);
  const amazon='https://m.media-amazon.com/images/I/51Z7rf-oCQL';
  assert.deepEqual(uniqueGalleryImages([amazon+'.jpg',photo,amazon+'.SS125_PKplay-button-mb-image-grid-small_.jpg']),[photo]);
});

test('当前 ASIN 读取折叠尾图，完整图库不可用时按展示位置回退', {skip:process.env.WORKBENCH_EGO_TEST !== '1'}, async t => {
  const browser = await launchEgoTestBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const url = id => 'https://m.media-amazon.com/images/I/'+id+'.jpg';
  const asin = 'B012345678';
  await page.setContent('<input id="ASIN" value="'+asin+'"><img id="landingImage" data-old-hires="'+url('hero')+'">'+
    '<ul id="altImages"><li class="imageThumbnail itemNo0"><img data-src="'+url('tinyHero')+'"></li>'+
    '<li class="imageThumbnail videoThumbnail itemNo1"><img data-src="'+url('domPoster')+'"></li>'+
    '<li class="imageThumbnail itemNo2"><img width="80" height="160" data-src="'+url('side')+'"></li></ul>'+
    '<aside><li class="videoThumbnail"><img data-src="'+url('anotherProduct')+'"></li></aside>');
  const slots = [{hiRes:url('hero'),thumb:url('tinyHero')},{large:url('side'),isVideo:'false'},
    {mediaType:'media',variant:'VIDEO',thumb:url('video')},{hiRes:url('tail')}];
  await page.evaluate(({asin,slots}) => {
    window.P = {when:() => ({execute:fn => fn({asin,colorImages:{initial:slots,other:[{hiRes:'other'}]}})})};
  },{asin,slots});
  assert.deepEqual(await page.evaluate(readAmazonGallery,asin),{images:['hero','side','tail'].map(url),
    note:'',excluded:['domPoster','video'].map(url)});
  assert.deepEqual((await page.evaluate(readAmazonGallery,'B099999999')).images,[]);
  await page.evaluate(() => { delete window.P; });
  const partial = await page.evaluate(readAmazonGallery,asin);
  assert.deepEqual(partial.images,['hero','side'].map(url));
  assert.deepEqual(partial.excluded,[url('domPoster')]);
  assert.match(partial.note,/尾图待核实/);
});
