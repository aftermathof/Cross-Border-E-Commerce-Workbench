import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';

import { imageCategories as categories, defaultSlotCategory } from '../public/js/image-categories.js';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64');
async function openTestPage(t) {
  const server = createWorkbenchApp().listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const browser = await launchEgoTestBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:900}});
  return {page, origin:'http://127.0.0.1:' + server.address().port};
}

test('生图页按分类复用选图，逐张规划与判重，保留草稿、单图入出库、结束恢复及切页保护', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const {page,origin} = await openTestPage(t);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const state = {
    projectName: '样品项目', revision: 'r0', finished: false, ownPhoto: '',
    refs: [{id:'r1', url:'/test-image.png', productId:'p1', archived:false},
      {id:'r2', url:'/competitor-2/test-image.png', productId:'p2', archived:false},
      {id:'library', url:'/test-image.png', productId:'p3', archived:true, libraryOnly:true}],
    slots: Array.from({length:9}, (_, i) => ({
      index:i+1, category:defaultSlotCategory(i+1), prompt:'', refs:[], preview:'', confirmed:false, archived:false, review:null
    }))
  };
  let changes = 0;
  let classificationBatches = 0;
  let nextReview;
  let release;
  let failOnce;
  const requests = [];
  await page.context().route('**/test-image.png', route => route.fulfill({contentType:'image/png', body:pixel}));
  await page.route('**/api/v2/projects', route => route.fulfill({json:[{id:'sample'}]}));
  await page.route('**/api/v2/projects/sample/images/product-photo', route => {
    assert.equal(route.request().method(), 'POST');
    assert.match(route.request().headers()['content-type'], /multipart\/form-data/);
    const multipart = route.request().postDataBuffer().toString('latin1');
    assert.match(multipart,/name="mode"\r\n\r\nappend\r\n/u);
    assert.ok(multipart.includes('name="photo"') && multipart.includes(state.revision));
    state.revision = 'r' + ++changes;
    state.ownPhoto = '/test-image.png';
    return route.fulfill({json:state});
  });
  await page.route('**/api/v2/projects/sample/images/workbook', route => route.fulfill({json:state}));
  await page.route('**/api/v2/projects/sample/images/activity', route => route.fulfill({json:{activity:null}}));
  await page.route('**/api/v2/projects/sample/images', async route => {
    const data = route.request().postDataJSON();
    assert.equal(data.revision, state.revision);
    requests.push(data);
    if (failOnce) {
      failOnce = false;
      state.revision = 'r' + ++changes;
      return route.fulfill({status:409, json:{error:'项目版本已更新'}});
    }
    const slot = state.slots.find(slot => slot.index === data.index);
    switch (data.action) {
      case 'deletePhoto':
        assert.equal(data.url,state.ownPhoto);
        state.ownPhoto = '';
        break;
      case 'classify': {
        classificationBatches++;
        assert.ok(data.refIds.length<=4);
        if (classificationBatches===1) {
          state.refs[0].readError='图片连接中断';
          state.refs[2].classificationError='复核未取得有效类别';
        }
        for (const ref of state.refs.filter(ref=>data.refIds.includes(ref.id) && !ref.category)) {
          if (classificationBatches===1 && (ref.readError || ref.classificationError)) continue;
          delete ref.readError;
          delete ref.classificationError;
          ref.selected=true;
          ref.category=ref.libraryOnly ? categories[1] : categories[0];
        }
        break;
      }
      case 'setReferences':
        for (const choice of data.choices) {
          Object.assign(state.refs.find(ref => ref.id === choice.refId),{category:choice.category,selected:choice.selected});
        }
        break;
      case 'prompt':
        slot.category = data.category;
        assert.ok(state.refs.some(ref => ref.category === slot.category && ref.selected));
        Object.assign(slot, {prompt:'保留产品纹理', topic:'接口形状',evidence:'产品资料中的接口照片',
          confirmed:false, preview:'',review:null});
        break;
      case 'optimize':
        assert.equal(data.prompt,'突出表面纹理');
        Object.assign(slot, {prompt:'放大接口并保留纹理', confirmed:false, preview:'',review:null});
        break;
      case 'generate':
        if (release) await release.promise;
        Object.assign(slot, {prompt:data.prompt, preview:'/test-image.png', confirmed:false,
          review:nextReview || {verdict:'pass',reason:'与同类内容区分',conflictIndex:0}});
        nextReview = null;
        break;
      case 'confirm': slot.confirmed = true; slot.confirmedPreview = slot.preview; break;
      case 'archiveSlot': slot.archived = data.archived; break;
      case 'archiveRef': state.refs.find(ref => ref.id === data.refId).archived = data.archived; break;
      case 'finish': state.finished = true; break;
      case 'resume': state.finished = false; break;
      default: assert.fail(data.action);
    }
    state.revision = 'r' + ++changes;
    await route.fulfill({json:state});
  });
  const button = name => page.getByRole('button', {name, exact:true});
  const prompt = page.getByLabel('提示词', {exact:true});
  const generate = button('确认提示词并生成图片');
  const waitValue = value => page.waitForFunction(value => document.querySelector('.image-editor textarea')?.value === value, value);
  await page.goto(origin + '/#new');
  assert.deepEqual(await page.locator('.sidebar nav a').allTextContents().then(names => names.map(value => value.trim())),
    ['新建项目','生图工作台','历史项目']);
  await page.locator('#nav-images').click();
  await page.getByRole('link', {name:'sample'}).click();
  await button('第 1 张').waitFor();
  assert.equal(await page.locator('#content > :first-child').evaluate(el => el.open && el.matches('.image-references')), true);
  assert.equal(await page.locator('.image-slots button').count(), 9);
  assert.equal(await button('提前结束生图').isDisabled(), true);

  await page.getByText(/1 张参考图暂时读不到/).waitFor();
  await button('待分类（2）').click();
  await page.getByText('图片读取失败：图片连接中断').waitFor();
  await page.getByText('待复核：复核未取得有效类别').waitFor();
  assert.equal(classificationBatches,1);
  assert.equal(await page.getByRole('button',{name:/自动分类/}).count(),0);
  await page.reload();
  await button('主图（2 / 2）').waitFor();
  assert.equal(classificationBatches,2);
  assert.equal(await page.locator('.image-ref input:checked').count(),2);
  assert.equal(await generate.isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'转为外文'}).count(),0);
  assert.equal(await page.getByRole('textbox',{name:/提示词/}).count(),1);
  const slotType = page.getByLabel('本张图片类型');
  assert.equal(await slotType.isDisabled(),true);
  assert.deepEqual(await slotType.locator('option').allTextContents(),['主图']);
  assert.deepEqual(await page.locator('.image-ref select').first().locator('option').allTextContents(),['主图','产品展示','产品对比','用户体验']);
  await page.getByRole('heading',{name:'生成图片',exact:true}).waitFor();
  await page.getByRole('heading',{name:'产品图片',exact:true}).evaluate(el=>el.scrollIntoView({block:'center'}));
  const uploadY = await page.evaluate(()=>scrollY);
  assert.ok(uploadY > 0);
  await page.locator('input[type=file]').setInputFiles({name:'sample.png', mimeType:'image/png', buffer:pixel});
  await button('删除本品实拍 1').waitFor();
  assert.equal(await button('替换本品实拍').count(),0);
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-uploadY)<=1);
  const productPhotos = page.locator('.product-photos');
  assert.ok(await productPhotos.evaluate(section=>section.nextElementSibling.classList.contains('image-studio')));
  const thumb = button('放大查看本品实拍 1');
  await thumb.scrollIntoViewIfNeeded();
  const beforePreview = await page.evaluate(()=>({top:scrollY,time:performance.timeOrigin}));
  await thumb.click();
  const enlarged = page.getByRole('dialog',{name:'本品实拍 1'});
  await enlarged.getByRole('img').evaluate(image => image.decode());
  assert.ok(await enlarged.evaluate(el=>getComputedStyle(el,'::backdrop').backdropFilter.includes('blur')));
  await enlarged.getByRole('button',{name:'关闭大图'}).click();
  await enlarged.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>({top:scrollY,time:performance.timeOrigin})),beforePreview);
  assert.ok(await thumb.evaluate(el=>document.activeElement===el));
  await button('删除本品实拍 1').evaluate(el=>el.scrollIntoView({block:'center'}));
  const deleteY = await page.evaluate(()=>scrollY);
  assert.ok(deleteY > 0);
  await button('删除本品实拍 1').click();
  await page.waitForFunction(()=>!document.querySelector('.product-photo-item'));
  assert.equal(await button('上传产品图片').isEnabled(),true);
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-deleteY)<=1);
  await page.getByRole('checkbox',{name:'选用竞品图片 2',exact:true}).uncheck();
  await button('主图（1 / 2）').waitFor();
  await prompt.fill('保留轮廓');
  await button('第 2 张').click();
  await waitValue('');
  assert.equal(await button('反推提示词').isDisabled(), true);
  await button('主图（1 / 2）').click();
  await button('竞品图片 2入库').click();
  await button('确认入库').click();
  await button('竞品图片 2出库').waitFor();
  assert.equal(requests.at(-1).category,categories[0]);
  assert.equal(requests.at(-1).refId,'r2');
  assert.equal('index' in requests.at(-1),false);
  await button('竞品图片 2出库').click();
  await button('确认出库').click();
  await button('竞品图片 2入库').waitFor();
  await button('第 1 张').click();
  await page.evaluate(()=>{
    const key = 'workbench.image-draft.sample/1';
    localStorage.removeItem(key+'/主图');
    localStorage.setItem(key,JSON.stringify({category:'主图',promptZh:'保留轮廓',prompt:'Contorno antigo'}));
  });
  await page.reload();
  await waitValue('保留轮廓');
  assert.equal(await page.locator('.image-ref input:checked').count(), 1);
  const large = button('放大查看竞品图片 1');
  await large.click();
  await button('关闭大图').click();
  assert.equal(await large.evaluate(el => el === document.activeElement), true);
  await button('竞品图片 1入库').click();
  await button('确认入库').click();
  await button('竞品图片 1出库').waitFor();
  assert.equal(requests.at(-1).refId,'r1');
  // Both selected images count, including the competitor image outside the library.
  await page.getByRole('checkbox',{name:'选用竞品图片 2',exact:true}).check();
  await button('本图采用 2 张参考图（案例库 1 张，当前竞品 1 张）').waitFor();
  await page.getByRole('checkbox',{name:'选用竞品图片 1',exact:true}).uncheck();
  await button('本图采用当前竞品 1 张参考图').waitFor();
  await page.getByRole('checkbox',{name:'选用竞品图片 1',exact:true}).check();
  await button('本图采用 2 张参考图（案例库 1 张，当前竞品 1 张）').waitFor();
  await page.getByRole('checkbox',{name:'选用竞品图片 2',exact:true}).uncheck();
  await page.waitForFunction(()=>!document.querySelector('.image-selection-notice')?.textContent);
  assert.equal(state.refs[1].archived, false);
  assert.equal(await prompt.inputValue(), '保留轮廓');

  await page.getByLabel('优化建议',{exact:true}).fill('突出产品纹理');
  failOnce = true;
  await button('反推提示词').click();
  await page.getByText(/已读取最新项目/).waitFor();
  assert.equal(await prompt.inputValue(), '保留轮廓');
  await button('反推提示词').click();
  await waitValue('保留产品纹理');
  assert.equal('refs' in requests.at(-1),false);
  assert.equal(requests.at(-1).suggestion,'突出产品纹理');
  assert.equal(await page.getByText(/展示重点|本品依据|接口形状|产品资料中的接口照片/).count(),0);
  assert.equal(await generate.isEnabled(),true);
  assert.ok((await button('反推提示词').boundingBox()).y < (await page.getByLabel('优化建议',{exact:true}).boundingBox()).y);
  await page.getByLabel('优化建议',{exact:true}).fill('放大接口');
  assert.equal(await generate.isEnabled(),true);
  await prompt.fill('突出表面纹理');
  await button('按建议优化提示词').click();
  await waitValue('放大接口并保留纹理');
  assert.equal(requests.at(-1).suggestion,'放大接口');
  await prompt.fill('放大接口，保留产品纹理');
  await generate.click();
  await button('放大查看第 1 张预览').click();
  assert.equal(await page.getByRole('link',{name:'独立窗口查看'}).count(),0);
  await page.getByRole('dialog').getByRole('img').evaluate(img => img.decode());
  assert.equal(requests.at(-1).prompt,'放大接口，保留产品纹理');
  assert.equal('promptZh' in requests.at(-1),false);
  await page.keyboard.press('Escape');
  await button('确认这张图').click();
  await button('已确认').waitFor();
  await button('反推提示词').click();
  await page.getByRole('heading', {name:'上次已确认图'}).waitFor();
  await button('第 2 张').click();
  assert.equal(await button('反推提示词').isEnabled(), true);
  await button('第 1 张 ✓').click();
  await generate.click();
  await button('确认这张图').click();
  await button('已确认').waitFor();
  await prompt.fill('画面转为俯拍');
  assert.equal(await generate.isEnabled(),true);
  assert.equal(await button('确认这张图').isDisabled(), true);
  assert.equal(await button('第 1 张成品图入库').isDisabled(), true);
  await generate.click();
  await button('确认这张图').click();
  assert.equal(requests.findLast(req => req.action === 'generate').index,1);
  assert.equal('refs' in requests.findLast(req => req.action === 'generate'),false);
  await button('第 1 张成品图入库').click();
  await button('确认入库').click();
  await button('第 1 张成品图出库').click();
  await button('确认出库').click();
  await button('第 1 张成品图入库').waitFor();
  const pack = button('打包下载图片 ZIP');
  assert.equal(await pack.count(),0);
  assert.ok(await button('提前结束生图').evaluate(el => el.previousElementSibling.matches('.image-studio') && el.getBoundingClientRect().top >= el.previousElementSibling.getBoundingClientRect().bottom));
  await button('提前结束生图').click();
  await button('恢复生图').waitFor();
  async function verifyDownload(count) {
    const [download] = await Promise.all([page.waitForEvent('download'),pack.click()]);
    assert.equal(download.suggestedFilename(),'sample-生成图片.zip');
    const zip = await JSZip.loadAsync(await readFile(await download.path()));
    assert.equal(Object.keys(zip.files).length,count);
    for (const slot of state.slots.slice(0,count)) {
      const entry = zip.file(String(slot.index).padStart(2,'0')+'-'+slot.category+'.png');
      assert.deepEqual(await entry.async('nodebuffer'),pixel);
    }
  }
  await verifyDownload(1);
  assert.equal(await prompt.evaluate(el => el.readOnly), true);
  await page.reload();
  await button('恢复生图').click();
  await button('提前结束生图').waitFor();

  assert.equal(await slotType.isDisabled(), true);
  await button('第 2 张').click();
  await button('本图采用案例库 1 张参考图').waitFor();
  assert.deepEqual(await slotType.locator('option').allTextContents(),['产品展示','产品对比','用户体验']);
  const third = button('第 3 张');
  await third.evaluate(el => el.scrollIntoView({block:'center'}));
  const railTop = () => page.locator('.image-slots').evaluate(el => el.getBoundingClientRect().top);
  const beforeSwitch = await railTop();
  const writesBeforeSwitch = requests.length;
  await third.click();
  assert.equal(await slotType.inputValue(),'产品展示');
  assert.equal(await page.locator('[data-ref-filter][aria-pressed=true]').getAttribute('data-ref-filter'),'产品展示');
  assert.ok(Math.abs(await railTop() - beforeSwitch) <= 1);
  await slotType.selectOption('用户体验');
  assert.ok(Math.abs(await railTop() - beforeSwitch) <= 1);
  await button('为本类选择参考图').waitFor();
  await button('第 2 张').click();
  await button('第 3 张').click();
  assert.equal(await slotType.inputValue(),'用户体验');
  await button('第 2 张').click();
  assert.equal(requests.length,writesBeforeSwitch);
  await slotType.selectOption(categories[2]);
  await button('为本类选择参考图').waitFor();
  await slotType.selectOption(categories[1]);
  await button('本图采用案例库 1 张参考图').click();
  const sources = page.getByLabel('图片来源', {exact:true});
  await sources.selectOption('library');
  const library = page.locator('.image-ref');
  assert.equal(await library.count(), 1);
  assert.equal(await library.getByRole('button').count(), 1);
  await button('放大查看案例库图片 1').click();
  await page.getByRole('dialog').locator('img').evaluate(img => img.decode());
  await button('关闭大图').click();
  const chooseLibrary = page.getByRole('checkbox',{name:'选用案例库图片 1'});
  assert.equal(await chooseLibrary.isChecked(),true);
  assert.equal(await generate.isDisabled(),true);
  await chooseLibrary.uncheck();
  await button('为本类选择参考图').waitFor();
  assert.equal(await button('反推提示词').isDisabled(),true);
  await chooseLibrary.check();
  await button('本图采用案例库 1 张参考图').waitFor();
  await page.getByLabel('案例库图片 1的分类').selectOption(categories[2]);
  await button('为本类选择参考图').waitFor();
  await button('产品对比（1 / 1）').click();
  await slotType.selectOption(categories[2]);
  await button('本图采用案例库 1 张参考图').waitFor();
  await button('反推提示词').click();
  await waitValue('保留产品纹理');
  assert.deepEqual([requests.at(-1).index, requests.at(-1).category],[2,'产品对比']);
  assert.equal(await page.getByText(/比较维度 · 接口形状/).count(),0);
  nextReview = {verdict:'duplicate',conflictIndex:1,reason:'使用角度不同，比较的属性仍相同。'};
  await prompt.fill('');
  assert.equal(await generate.isDisabled(),true);
  await prompt.fill('对比两种接口的大小');
  await generate.click();
  await button('放大查看第 2 张预览').waitFor();
  assert.equal(await page.getByText(/内容重复（第 1 张）/).count(),0);
  assert.equal(requests.at(-1).prompt,'对比两种接口的大小');
  assert.equal(await button('确认这张图').isEnabled(),true);
  assert.equal(await button('第 2 张成品图入库').isDisabled(),true);
  await page.reload();
  await button('放大查看第 2 张预览').waitFor();
  assert.equal(await page.getByText(/内容重复（第 1 张）/).count(),0);
  nextReview = {verdict:'uncertain',conflictIndex:0,reason:'画面不能辨明安装方式'};
  await generate.click();
  await page.locator('.image-preview .image-review').waitFor({state:'detached'});
  assert.equal(await page.getByText(/内容待核对|画面不能辨明安装方式/).count(),0);
  assert.equal(await button('确认这张图').isEnabled(),true);
  await prompt.fill('展示安装过程');
  await generate.click();
  await button('确认这张图').click();
  await button('已确认').waitFor();
  await button('第 1 张 ✓').click();

  release = Promise.withResolvers();
  await prompt.fill('展示另外一处纹理');
  await generate.click();
  await page.getByRole('link', {name:'切换项目'}).click();
  await page.getByRole('link', {name:'sample'}).click();
  await prompt.waitFor();
  assert.equal(await page.locator('.image-references').isVisible(),true);
  assert.equal(await page.locator('.image-slots button').count(),9);
  assert.equal(await generate.isDisabled(),true);
  await Promise.all([
    page.waitForResponse(response=>response.request().method()==='POST' && response.url().endsWith('/images')),
    Promise.resolve().then(()=>release.resolve())
  ]);
  await page.waitForFunction(()=>!document.querySelector('[data-focus=generate]').disabled);
  assert.equal(await prompt.inputValue(),'展示另外一处纹理');
  for (const slot of state.slots) Object.assign(slot,{confirmed:true,confirmedPreview:'/test-image.png'});
  state.finished = false;
  await page.reload();
  await verifyDownload(9);
  assert.deepEqual(errors, []);
});

test('参考图保存期间可继续点选，按最后一次取舍保存后再反推', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const {page,origin} = await openTestPage(t);
  page.setDefaultTimeout(8000);
  const state = {
    revision:'r0',projectName:'参考图选用',finished:false,
    refs:['r1','r2','r3'].map(id=>({id,url:'/test-image.png',category:categories[0],selected:true})),
    slots:Array.from({length:9},(_,i)=>({index:i+1,category:defaultSlotCategory(i+1),prompt:''}))
  };
  const releaseFirst = Promise.withResolvers();
  const releaseSecond = Promise.withResolvers();
  const writes = [];
  let rejectWrite = false;
  let promptSeen = false;
  await page.route('**/api/v2/projects',route=>route.fulfill({json:[{id:'sample'}]}));
  await page.route('**/test-image.png',route=>route.fulfill({contentType:'image/png',body:pixel}));
  await page.route('**/api/v2/projects/sample/images/workbook',route=>route.fulfill({json:state}));
  await page.route('**/api/v2/projects/sample/images/activity',route=>route.fulfill({json:{activity:null}}));
  await page.route('**/api/v2/projects/sample/images',async route=>{
    const data = route.request().postDataJSON();
    assert.equal(data.revision,state.revision);
    if (data.action === 'setReferences') {
      writes.push(data.choices);
      if (writes.length===1) await releaseFirst.promise;
      if (writes.length===2) await releaseSecond.promise;
      if (rejectWrite) return route.fulfill({status:422,json:{error:'工作簿正在被 Excel 占用'}});
      for (const choice of data.choices) {
        const ref = state.refs.find(ref=>ref.id===choice.refId);
        Object.assign(ref,{category:choice.category,selected:choice.selected});
      }
    } else if (data.action==='prompt') {
      assert.deepEqual(state.refs.map(ref=>ref.selected),[true,false,false]);
      promptSeen=true;
      state.slots[0].prompt='沿用选定角度';
    } else {
      return route.fulfill({status:400,json:{error:'测试仅接受批量选图和反推'}});
    }
    state.revision='r'+(Number(state.revision.slice(1))+1);
    return route.fulfill({json:state});
  });
  const choice = n=>page.getByRole('checkbox',{name:'选用竞品图片 '+n,exact:true});
  const count = n=>page.getByRole('button',{name:'主图（'+n+' / 3）',exact:true});
  const button = name=>page.getByRole('button',{name,exact:true});
  const requestFor = action=>page.waitForRequest(req=>req.url().endsWith('/images') && req.method()==='POST' && req.postDataJSON().action===action);
  try {
    await page.goto(origin+'/#images/sample');
    await count(3).waitFor();
    await Promise.all([requestFor('setReferences'),choice(1).uncheck()]);
    await count(2).waitFor();
    assert.equal(state.refs[0].selected,true);
    await choice(1).check();
    await choice(2).uncheck();
    await choice(3).uncheck();
    await count(1).waitFor();
    await button('本图采用当前竞品 1 张参考图').waitFor();
    assert.equal(writes.length,1);
    await page.getByRole('link',{name:'切换项目'}).click();
    await page.getByRole('link',{name:'sample'}).click();
    await count(1).waitFor();
    assert.equal(await choice(1).isChecked(),true);
    assert.equal(await choice(2).isChecked(),false);
    const [secondWrite] = await Promise.all([requestFor('setReferences'),Promise.resolve().then(()=>releaseFirst.resolve())]);
    await count(1).waitFor();
    assert.deepEqual(Object.fromEntries(secondWrite.postDataJSON().choices.map(c=>[c.refId,c.selected])),{r1:true,r2:false,r3:false});
    const derive = button('反推提示词');
    const queuedPrompt = await derive.isEnabled();
    if (queuedPrompt) await derive.click();
    assert.equal(promptSeen,false);
    releaseSecond.resolve();
    if (!queuedPrompt) await derive.click();
    await page.waitForFunction(()=>document.querySelector('.image-editor textarea')?.value==='沿用选定角度');
    assert.equal(writes.length,2);
    await page.reload();
    await count(1).waitFor();
    assert.equal(await choice(1).isChecked(),true);
    assert.equal(await choice(2).isChecked(),false);
    assert.equal(await choice(3).isChecked(),false);
    rejectWrite=true;
    await choice(2).check();
    await page.getByText(/工作簿正在被 Excel 占用/).first().waitFor();
    assert.equal(state.refs[1].selected,false);
    await page.reload();
    await count(2).waitFor();
    await button('重试保存').waitFor();
    rejectWrite=false;
    await Promise.all([
      page.waitForResponse(response=>response.url().endsWith('/images') && response.request().method()==='POST' && response.ok()),
      button('重试保存').click()
    ]);
    await button('重试保存').waitFor({state:'hidden'});
    assert.equal(state.refs[1].selected,true);
  } finally {
    releaseFirst.resolve();
    releaseSecond.resolve();
  }
});

test('分类逐批保存前显示实际分类进度，切回和刷新均可查看项目且不重复分类', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const {page,origin} = await openTestPage(t);
  page.setDefaultTimeout(10000);
  const state = {
    projectName:'分类中的项目',revision:'r0',finished:false,
    refs:Array.from({length:5},(_,i)=>({id:'ref'+i,url:'/test-image.png',selected:true,category:i===0?categories[0]:''})),
    slots:Array.from({length:9},(_,i)=>({index:i+1,category:defaultSlotCategory(i+1),prompt:''}))
  };
  const batch = Promise.withResolvers();
  t.after(()=>batch.resolve());
  const started = Promise.withResolvers();
  const makeActivity = (baseClassified,total) => ({
    action:'classify', phase:'reading', startedAt:Date.now()-3500, phaseStartedAt:Date.now()-1000,
    baseClassified,galleryTotal:state.refs.length,total,loaded:0,processed:0,classified:0,failed:0,groupSize:0
  });
  let activity = null, submissions = 0;
  await page.route('**/api/v2/projects',route=>route.fulfill({json:[{id:'sample'}]}));
  await page.route('**/test-image.png',route=>route.fulfill({contentType:'image/png',body:pixel}));
  await page.route('**/api/v2/projects/sample/images/workbook',route=>route.fulfill({json:state}));
  await page.route('**/api/v2/projects/sample/images/activity',route=>route.fulfill({json:{activity}}));
  await page.route('**/api/v2/projects/sample/images',async route=>{
    submissions++;
    const request = route.request().postDataJSON();
    assert.equal(request.action,'classify');
    assert.equal(request.refIds.length,4);
    activity=makeActivity(1,4);
    started.resolve();
    await batch.promise;
    for (const ref of state.refs) ref.category=categories[0];
    state.revision='r1';
    activity=null;
    await route.fulfill({json:state});
  });
  const bar=page.getByRole('progressbar',{name:'参考图分类进度'});
  const checkCount=async (done,total)=>{
    await page.waitForFunction(([done,total])=>{
      const bar=document.querySelector('progress[aria-label="参考图分类进度"]');
      return bar?.value===done && bar.max===total;
    },[done,total],{timeout:10000});
    await page.getByText(new RegExp('已分类\\s*'+done+'\\s*/\\s*'+total+'\\s*张，剩余\\s*'+(total-done)+'\\s*张')).waitFor();
  };
  await page.goto(origin+'/#images/sample');
  await started.promise;
  await bar.waitFor();
  await checkCount(1,5);
  await page.getByText(/正在读取参考图/).waitFor();
  Object.assign(activity,{phase:'analyzing',loaded:4,processed:2,classified:2,groupSize:2});
  await checkCount(3,5);
  await page.getByText(/模型正在判断/).waitFor();
  await page.getByText(/已用\s*\d+\s*秒/).waitFor();
  await page.getByRole('link',{name:'切换项目'}).click();
  await page.getByRole('link',{name:'sample'}).click();
  await checkCount(3,5);
  assert.equal(await page.locator('.image-references').isVisible(),true);
  await page.getByRole('button',{name:'第 2 张',exact:true}).click();
  assert.equal(await page.getByRole('heading',{name:'第 2 张'}).isVisible(),true);
  const type = page.getByLabel('本张图片类型');
  await type.selectOption('用户体验');
  Object.assign(activity,{phase:'saving',processed:4,classified:4});
  await page.getByText(/正在保存分类/).waitFor();
  batch.resolve();
  await page.getByRole('button',{name:'主图（5 / 5）'}).waitFor();
  assert.equal(submissions,1);

  // A fresh document has no local promise for work already running on the server.
  state.refs.push({id:'ref5',url:'/test-image.png',selected:true,category:''});
  activity=makeActivity(5,1);
  await page.reload();
  await checkCount(5,6);
  assert.equal(await type.inputValue(),'用户体验');
  assert.equal(await page.locator('.image-editor').isVisible(),true);
  assert.equal(submissions,1);
  state.refs[5].category=categories[1];
  state.revision='r2';
  activity=null;
  await page.getByRole('button',{name:'产品展示（1 / 1）'}).waitFor();
  assert.equal(submissions,1);
});
