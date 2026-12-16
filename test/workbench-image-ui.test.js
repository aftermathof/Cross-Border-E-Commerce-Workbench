import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { imageCategories as categories, defaultSlotCategory, filterOwnPhotosForSlot } from '../public/js/image-categories.js';

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64');

async function openTestPage(t) {
  const server = createWorkbenchApp().listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const browser = await launchEgoTestBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  return { page, origin: 'http://127.0.0.1:' + server.address().port };
}

const slotsFixture = () => Array.from({ length: 9 }, (_, i) => ({
  index: i + 1, category: defaultSlotCategory(i + 1), prompt: '', selectedRefs: []
}));
const stageSeconds = page => page.$eval('.image-classification-stage', el => Number(/已用\s*(\d+)\s*秒/.exec(el.textContent || '')?.[1] ?? -1));

test('生图项目列表按名称和市场筛选，确认进度保留上次确认稿', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const {page,origin} = await openTestPage(t);
  const projects = ['甲','乙','丙'].map(id=>({id,updated:Date.now()}));
  const loaded = Promise.withResolvers();
  await page.route('**/api/v2/projects',route=>route.fulfill({json:projects}));
  await page.route('**/images/workbook?view=progress',async route=>{
    await loaded.promise;
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-3));
    if (id==='丙') return route.fulfill({status:409,json:{error:'无法读取工作簿'}});
    const slots = slotsFixture();
    slots[0].preview = '/draft.png';
    if (id==='乙') {
      slots[0].confirmedPreview = '/old.png';
      Object.assign(slots[1],{confirmed:true,confirmedPreview:'/saved.png'});
    }
    const project = id==='乙' ? {name:'巴西项目',market:'BR',categoryName:'类目乙'}
      : {name:'墨西哥项目',market:'MX',categoryName:'类目甲'};
    return route.fulfill({json:{slots,project}});
  });
  await page.goto(origin+'/#images');
  try {
    await page.getByText('正在读取项目资料…',{exact:true}).waitFor();
    assert.equal(await page.locator('.history-card:visible').count(),0);
  } finally {
    loaded.resolve();
  }
  const card = id=>page.locator('.history-card').filter({hasText:id});
  await card('甲').getByText('已确认 0 / 9 张').waitFor();
  await card('乙').getByText('已确认 2 / 9 张').waitFor();
  await card('丙').getByText('暂时无法读取确认进度').waitFor();
  await page.getByLabel('搜索生图项目').fill('乙');
  assert.equal(await page.locator('.history-card:visible').count(),1);
  assert.ok(await card('类目乙').isVisible());
  await page.getByLabel('搜索生图项目').clear();
  await page.getByLabel('筛选市场').selectOption('MX');
  assert.equal(await page.locator('.history-card:visible').count(),1);
  assert.equal(await page.getByRole('link',{name:'墨西哥项目',exact:true}).getAttribute('href'),'#images/'+encodeURIComponent('甲'));
});

test('本图排除的实拍不会在零张可用时回流，视角按本图实际使用的实拍计算', () => {
  const photos = ['front', 'side', 'kit', 'logo'];
  const roles = {front:'main_front', side:'main_side', kit:'kit_overview', logo:'brand_logo'};
  assert.deepEqual(filterOwnPhotosForSlot(photos, roles, {index:3, selectedOwnPhotos:['kit','logo']}).selected, []);
  assert.deepEqual(filterOwnPhotosForSlot(['kit'], roles, {index:3}).selected, []);
  assert.deepEqual(filterOwnPhotosForSlot(photos, roles, {index:6, category:'用户体验'}).selected, ['front','side']);
  const onlyFront = filterOwnPhotosForSlot(photos, roles, {index:3, selectedOwnPhotos:['front']});
  assert.deepEqual(onlyFront.selected, ['front']);
  assert.equal(onlyFront.limitedViewpoints, true);
});

test('切换图位后连续选图和写词使用对应图位的已保存参考，按钮随当前稿切换', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const {page, origin} = await openTestPage(t);
  const state = {
    revision:'0', finished:false, slots:slotsFixture(),
    refs:Array.from({length:3}, (_, i) => ({id:'r'+i, url:'/test-image.png', category:'产品展示', classified:true, galleryPosition:i+2}))
  };
  const first = Promise.withResolvers();
  const started = Promise.withResolvers();
  const writing = Promise.withResolvers();
  const finishPrompt = Promise.withResolvers();
  t.after(() => first.resolve());
  t.after(() => finishPrompt.resolve());
  const writes = [];
  await page.route('**/test-image.png', route => route.fulfill({contentType:'image/png', body:pixel}));
  await page.route('**/api/v2/projects/sample/images/workbook', route => route.fulfill({json:state}));
  await page.route('**/api/v2/projects/sample/images/activity', route => route.fulfill({json:{activity:null}}));
  await page.route('**/api/v2/projects/sample/images', async route => {
    const data = route.request().postDataJSON();
    writes.push(data);
    const slot = state.slots[data.index-1];
    if (writes.length === 1) {
      started.resolve();
      await first.promise;
    }
    if (data.revision !== state.revision) return route.fulfill({status:409, json:{error:'版本冲突'}});
    if (data.action === 'setSlotRefs') {
      if (slot.selectedRefs[1] !== data.refIds[1]) slot.secondaryRefFocus = '';
      slot.selectedRefs = data.refIds;
    }
    if (data.action === 'prompt') {
      writing.resolve();
      await finishPrompt.promise;
      slot.prompt = '已写入' + slot.selectedRefs.join(',');
    }
    state.revision = String(Number(state.revision)+1);
    return route.fulfill({json:state});
  });
  const button = name => page.getByRole('button', {name, exact:true});
  await page.goto(origin+'/#images/sample');
  await button('3. 产品细节展示（已选 0）').click();
  await page.getByRole('heading', {name:'第 3 张 · 产品细节展示'}).waitFor();
  assert.equal(await button('生成提示词').isDisabled(), true);
  assert.equal(await button('确认这张图').isDisabled(), true);
  assert.equal(await button('第 3 张成品图入库').isDisabled(), true);
  await button('选用').first().click();
  await started.promise;
  await button('4. 卖点展示（已选 0）').click();
  await button('选用').first().click();
  await button('第 5 张').click();
  await button('去上方选择参考图').click();
  assert.equal(await button('5. 另一个卖点展示（已选 0）').getAttribute('aria-pressed'), 'true');
  await button('选用').first().click();
  await button('生成提示词').click();
  first.resolve();
  await writing.promise;
  await page.getByLabel('优化建议').fill('下一轮保留实拍视角');
  finishPrompt.resolve();
  await page.waitForFunction(() => document.querySelector('[data-draft-key="prompt"]')?.value === '已写入r2');
  assert.equal(await page.getByLabel('优化建议').inputValue(), '下一轮保留实拍视角');
  assert.deepEqual(writes.map(({action,index}) => [action,index]), [['setSlotRefs',3],['setSlotRefs',4],['setSlotRefs',5],['prompt',5]]);
  assert.deepEqual(state.slots.slice(2,5).map(slot => slot.selectedRefs), [['r0'],['r1'],['r2']]);
  await page.getByLabel('本张图片类型').selectOption('用户体验');
  await page.getByRole('heading', {name:'第 5 张 · 用户体验'}).waitFor();
  await page.getByText('本图参考图（已选 1 / 2）', {exact:true}).waitFor();
  assert.equal(await button('生成提示词').isEnabled(), true);
});

test('本图主次参考均可放大，关闭后保留选图顺序、草稿和焦点', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const {page, origin} = await openTestPage(t);
  const refs = [
    {id:'A', url:'/test-image.png', category:'产品展示', classified:true},
    {id:'B', url:'https://http2.mlstatic.com/second.png', category:'产品展示', classified:true}
  ];
  const state = {revision:'0', finished:false, slots:slotsFixture(), refs};
  state.slots[2].selectedRefs = ['A','B'];
  await page.route('**/api/v2/projects/sample/images/workbook', route => route.fulfill({json:state}));
  await page.route('**/api/v2/projects/sample/images/activity', route => route.fulfill({json:{activity:null}}));
  for (const ref of refs) await page.route(new URL(ref.url,origin).href, route => route.fulfill({contentType:'image/png',body:pixel}));
  await page.goto(origin+'/#images/sample');
  await page.getByRole('button', {name:'第 3 张', exact:true}).click();
  const focus = page.getByLabel('具体参考次图的点');
  await focus.fill('只参考次图的光色');
  for (const [i,role] of ['主参考','次参考'].entries()) {
    const thumb = page.getByRole('button',{name:'放大查看'+role,exact:true});
    await thumb.click();
    const viewer = page.getByRole('dialog',{name:role,exact:true});
    const image = viewer.locator('img');
    await image.waitFor();
    assert.equal(await image.getAttribute('src'), new URL(refs[i].url,origin).href);
    assert.ok((await image.boundingBox()).width > (await thumb.boundingBox()).width);
    if (i) await page.keyboard.press('Escape');
    else await viewer.getByRole('button',{name:'关闭大图'}).click();
    await viewer.waitFor({state:'hidden'});
    assert.ok(await thumb.evaluate(el=>el===document.activeElement));
  }
  assert.equal(await focus.inputValue(),'只参考次图的光色');
  assert.deepEqual(await page.locator('.slot-ref-strip img').evaluateAll(imgs=>imgs.map(img=>img.src)),
    refs.map(ref=>new URL(ref.url,origin).href));
});

test('主次调换时旧次图说明不会套到新次图，刷新后仍保留当前图位', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const {page, origin} = await openTestPage(t);
  const state = {
    revision:'0', finished:false, slots:slotsFixture(),
    refs:['A','B'].map((id,i) => ({id, url:'/test-image.png', category:'产品展示', classified:true, galleryPosition:i+2}))
  };
  state.bookRevision = 0;
  Object.assign(state.slots[2], {renderRevision:'original', selectedRefs:['A','B'], secondaryRefFocus:'参考 B 的光色'});
  await page.route('**/api/v2/projects/sample/images/workbook', route => route.fulfill({json:state}));
  await page.route('**/api/v2/projects/sample/images/activity', route => route.fulfill({json:{activity:null}}));
  await page.route('**/test-image.png', route => route.fulfill({contentType:'image/png', body:pixel}));
  await page.route('**/api/v2/projects/sample/images', async route => {
    const data = route.request().postDataJSON();
    Object.assign(state.slots[2], {renderRevision:'saved', selectedRefs:data.refIds, secondaryRefFocus:''});
    state.bookRevision++;
    state.revision = '1';
    return route.fulfill({json:state});
  });
  await page.goto(origin+'/#images/sample');
  await page.getByRole('button', {name:'第 3 张', exact:true}).click();
  const focus = page.getByLabel('具体参考次图的点');
  await focus.fill('只取 B 的下方小窗');
  await page.reload();
  await focus.waitFor();
  assert.equal(await focus.inputValue(), '只取 B 的下方小窗');
  await page.getByRole('button', {name:'设为主'}).click();
  await page.waitForFunction(() => document.querySelector('[data-focus="secondary-ref-focus"]')?.value === '');
  // Reload before the debounced write. The new page must restore and save the pending choice.
  await page.reload();
  await focus.waitFor();
  await page.getByText('正在保存参考图…',{exact:true}).waitFor({state:'hidden'});
  assert.deepEqual(state.slots[2].selectedRefs, ['B','A']);
  assert.equal(state.bookRevision,1);
  assert.equal(await focus.inputValue(), '');
});

test('参考图区按图位类别选图，每张参考图只能归一个图位', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const { page, origin } = await openTestPage(t);
  page.setDefaultTimeout(8000);
  const state = {
    projectName: '按位选图', revision: 'r0', finished: false,
    refs: [
      { id: 'r1', url: '/test-image.png', category: categories[1], classified: true, galleryPosition: 2 },
      { id: 'r2', url: '/test-image.png', category: categories[1], classified: true, galleryPosition: 3 },
      { id: 'r3', url: '/test-image.png', category: categories[2], classified: true, galleryPosition: 4 }
    ],
    slots: slotsFixture()
  };
  let changes = 0;
  const writes = [];
  await page.route('**/api/v2/projects', route => route.fulfill({ json: [{ id: 'sample' }] }));
  await page.route('**/test-image.png', route => route.fulfill({ contentType: 'image/png', body: pixel }));
  await page.route('**/api/v2/projects/sample/images/workbook', route => route.fulfill({ json: state }));
  await page.route('**/api/v2/projects/sample/images/activity', route => route.fulfill({ json: { activity: null } }));
  await page.route('**/api/v2/projects/sample/images', async route => {
    const data = route.request().postDataJSON();
    assert.equal(data.revision, state.revision);
    writes.push(data);
    if (data.action !== 'setSlotRefs') return route.fulfill({ status: 400, json: { error: '测试仅接受按位选图' } });
    state.slots.find(slot => slot.index === data.index).selectedRefs = data.refIds;
    state.revision = 'r' + ++changes;
    return route.fulfill({ json: state });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(origin + '/#images/sample');
  await button('1. 主图（已选 0）').waitFor();

  // A slot only offers references of its own category.
  async function selectAndSave(pick) {
    const saved = page.waitForResponse(response=>response.url().endsWith('/sample/images') && response.request().method()==='POST');
    await pick.click();
    await page.getByRole('button', { name: '取消', exact: true }).waitFor();
    assert.equal((await saved).status(),200);
  }
  await button('2. 对比图（已选 0）').click();
  assert.equal(await page.locator('.image-ref').count(), 1);
  await selectAndSave(button('选用'));
  assert.deepEqual([writes.at(-1).action, writes.at(-1).index, writes.at(-1).refIds], ['setSlotRefs', 2, ['r3']]);

  // Any of the same-category candidates can serve as the primary reference.
  await button('3. 产品细节展示（已选 0）').click();
  assert.equal(await page.locator('.image-ref').count(), 2);
  await selectAndSave(button('选用').first());
  assert.deepEqual([writes.at(-1).action, writes.at(-1).index, writes.at(-1).refIds], ['setSlotRefs', 3, ['r1']]);
  // Re-clicking the open slot closes its picker; the choice itself stays on the slot button.
  await button('3. 产品细节展示（已选 1）').click();
  assert.equal(await page.getByRole('button', { name: '取消', exact: true }).count(), 0);

  // A reference already taken by another slot is disabled, never silently shared.
  await button('4. 卖点展示（已选 0）').click();
  const taken = page.getByRole('button', { name: '已被其他图位选用', exact: true });
  await taken.waitFor();
  assert.equal(await taken.isDisabled(), true);
  await selectAndSave(button('选用'));
  assert.deepEqual(writes.map(write => [write.action, write.index]), [['setSlotRefs', 2], ['setSlotRefs', 3], ['setSlotRefs', 4]]);
});

test('分类计时按整轮累计：换批不回到 0 秒，刷新沿用服务端开始时间', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const { page, origin } = await openTestPage(t);
  page.setDefaultTimeout(15000);
  const state = {
    projectName: '计时连续', revision: 'r0', finished: false,
    refs: [
      { id: 'ref0', url: '/test-image.png', category: categories[0], classified: true, galleryPosition: 1 },
      ...Array.from({ length: 5 }, (_, i) => ({ id: 'ref' + (i + 1), url: '/test-image.png', category: '', classified: false, galleryPosition: i + 2 }))
    ],
    slots: slotsFixture()
  };
  let batches = 0;
  let activity = null;
  const holdSecond = Promise.withResolvers();
  t.after(() => holdSecond.resolve());
  const save = ids => {
    for (const ref of state.refs) if (ids.includes(ref.id)) Object.assign(ref, { category: categories[1], classified: true });
  };
  await page.route('**/api/v2/projects', route => route.fulfill({ json: [{ id: 'sample' }] }));
  await page.route('**/test-image.png', route => route.fulfill({ contentType: 'image/png', body: pixel }));
  await page.route('**/api/v2/projects/sample/images/workbook', route => route.fulfill({ json: state }));
  await page.route('**/api/v2/projects/sample/images/activity', route => route.fulfill({ json: { activity } }));
  await page.route('**/api/v2/projects/sample/images', async route => {
    const data = route.request().postDataJSON();
    assert.equal(data.action, 'classify');
    batches += 1;
    // Every request is its own server-side operation, so startedAt resets with each batch.
    activity = { action: 'classify', phase: 'analyzing', startedAt: Date.now(), phaseStartedAt: Date.now(),
      baseClassified: state.refs.filter(ref => ref.classified).length, galleryTotal: state.refs.length,
      total: data.refIds.length, loaded: data.refIds.length, processed: 0, classified: 0, failed: 0, groupSize: 0 };
    if (batches > 1) await holdSecond.promise;
    save(data.refIds);
    state.revision = 'r' + batches;
    activity = null;
    return route.fulfill({ json: state });
  });
  await page.goto(origin + '/#images/sample');
  await page.waitForSelector('.image-classification-progress');

  // The clock must never fall back to zero while the run keeps going.
  const samples = [];
  for (let i = 0; i < 12; i++) {
    samples.push(await stageSeconds(page));
    await page.waitForTimeout(400);
  }
  await page.getByText(/模型正在判断|正在保存分类|正在准备分类/).first().waitFor();
  assert.equal(batches >= 1, true);
  const seen = samples.filter(value => value >= 0);
  assert.ok(seen.length > 0, '分类期间必须显示已用秒数');
  for (let i = 1; i < seen.length; i++) {
    assert.ok(seen[i] >= seen[i - 1], '已用秒数不得回退（换批不能归零）：' + JSON.stringify(seen));
  }
  assert.ok(Math.max(...seen) >= 2, '已用秒数应随整轮推进增长：' + JSON.stringify(seen));
  holdSecond.resolve();
  await page.getByRole('button', { name: '2. 对比图（已选 0）' }).waitFor();
});

test('分类进度只按已落盘张数推进，未保存的判断不会提前占满进度条', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const { page, origin } = await openTestPage(t);
  page.setDefaultTimeout(10000);
  const state = {
    projectName: '分类进度', revision: 'r0', finished: false,
    refs: [
      { id: 'ref0', url: '/test-image.png', category: categories[0], classified: true, galleryPosition: 1 },
      ...Array.from({ length: 4 }, (_, i) => ({ id: 'ref' + (i + 1), url: '/test-image.png', category: '', classified: false, galleryPosition: i + 2 }))
    ],
    slots: slotsFixture()
  };
  const batch = Promise.withResolvers();
  t.after(() => batch.resolve());
  const started = Promise.withResolvers();
  let activity = null, submissions = 0;
  const makeActivity = (baseClassified, total) => ({
    action: 'classify', phase: 'reading', startedAt: Date.now() - 9000, phaseStartedAt: Date.now() - 8000,
    baseClassified, galleryTotal: state.refs.length, total, loaded: 0, processed: 0, classified: 0, failed: 0, groupSize: 0
  });
  await page.route('**/api/v2/projects', route => route.fulfill({ json: [{ id: 'sample' }] }));
  await page.route('**/test-image.png', route => route.fulfill({ contentType: 'image/png', body: pixel }));
  await page.route('**/api/v2/projects/sample/images/workbook', route => route.fulfill({ json: state }));
  await page.route('**/api/v2/projects/sample/images/activity', route => route.fulfill({ json: { activity } }));
  await page.route('**/api/v2/projects/sample/images', async route => {
    submissions += 1;
    const request = route.request().postDataJSON();
    assert.equal(request.action, 'classify');
    assert.equal(request.refIds.length, 4);
    activity = makeActivity(1, 4);
    started.resolve();
    await batch.promise;
    for (const ref of state.refs) if (request.refIds.includes(ref.id)) Object.assign(ref, { category: categories[1], classified: true });
    state.revision = 'r1';
    activity = null;
    await route.fulfill({ json: state });
  });
  const checkCount = async (done, total) => {
    await page.waitForFunction(([done, total]) => {
      const bar = document.querySelector('progress[aria-label="参考图分类进度"]');
      return bar?.value === done && bar.max === total;
    }, [done, total], { timeout: 10000 });
    await page.getByText(new RegExp('已分类\\s*' + done + '\\s*/\\s*' + total + '\\s*张，剩余\\s*' + (total - done) + '\\s*张')).waitFor();
  };
  await page.goto(origin + '/#images/sample');
  await started.promise;
  await page.waitForSelector('progress[aria-label="参考图分类进度"]');
  await checkCount(1, 5);
  await page.getByText(/正在读取参考图/).waitFor();

  // Two of four are judged, none are written yet: the bar must stay at the saved count.
  Object.assign(activity, { phase: 'analyzing', loaded: 4, processed: 2, classified: 2, groupSize: 2 });
  await page.getByText(/模型正在判断/).waitFor();
  await checkCount(1, 5);
  Object.assign(activity, { phase: 'saving', processed: 4, classified: 4 });
  await page.getByText(/正在保存分类/).waitFor();
  await checkCount(1, 5);

  // Only a persisted batch may advance the bar, and it lands exactly on the total.
  batch.resolve();
  await checkCount(5, 5);
  assert.equal(submissions, 1);

  // A fresh document must resume the running batch instead of submitting it again.
  state.refs.push({ id: 'ref5', url: '/test-image.png', category: '', classified: false, galleryPosition: 6 });
  activity = makeActivity(5, 1);
  await page.reload();
  await checkCount(5, 6);
  assert.equal(submissions, 1);
});
