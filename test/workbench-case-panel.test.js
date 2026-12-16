import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleTitle, examplePoints, exampleDescription } from './fixtures/listing-material.js';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { createProject, commitProject, readProject } from '../lib/project-workbook.js';
import { runCaseAction } from '../lib/case-library.js';
import { execute } from '../skills/wo-mercado-workbench/scripts/run.js';
import { confirmedOwnListing, matchesArchivedCopy } from '../public/js/case-panel.js';

test('即使版本号沿用，已入库标记也要求三栏与入库原文逐项相同', () => {
  const listing = {title:'Secador',points:'Ar frio\r\nUso diário',description:'Para casa.'};
  const archived = {title:'Secador',bullets:['Ar frio','Uso diário'],description:'Para casa.'};
  assert.equal(matchesArchivedCopy(listing, archived), true);
  for (const changes of [{title:'Novo'}, {points:'Uso diário\nAr frio'}, {points:'Ar frio'},
    {description:'Para viagens.'}]) {
    assert.equal(matchesArchivedCopy({...listing,...changes}, archived), false);
  }
  assert.equal(matchesArchivedCopy(listing, undefined), false);
});

test('第七步仅开放给已完成第六步且三栏当前稿全部确认的项目', () => {
  const book = { project:{flow:'description'}, stages:{}, sheets:{案例引用:[{kind:'own',status:'已入库'}]} };
  const stages = [['title','标题'],['points','五点'],['description','详细描述']];
  for (const [stage,sheet] of stages) {
    book.stages[stage] = {status:'confirmed'};
    book.sheets[sheet] = [{id:'old',text:'旧稿'}, {id:'current',text:'定稿'}];
  }
  assert.equal(confirmedOwnListing(book), null);
  book.project.flow = 'complete';
  assert.deepEqual(confirmedOwnListing(book),{title:'定稿',points:'定稿',description:'定稿'});
  for (const [stage,sheet] of stages) {
    book.stages[stage].status = 'review';
    assert.equal(confirmedOwnListing(book), null);
    book.stages[stage].status = 'confirmed';
    const draft = book.sheets[sheet].pop();
    assert.equal(confirmedOwnListing(book), null);
    book.sheets[sheet].push(draft);
  }
});

test('第七步展示入库定稿，支持可选链接、失败重试和历史项目重开', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'workbench-ui-cases-'));
  const root = join(temp, 'projects');
  const casesDir = join(temp, 'cases');
  const previousCasesDir = process.env.WORKBENCH_CASES_DIR;
  process.env.WORKBENCH_CASES_DIR = casesDir;
  t.after(async () => {
    if (previousCasesDir === undefined) delete process.env.WORKBENCH_CASES_DIR;
    else process.env.WORKBENCH_CASES_DIR = previousCasesDir;
    await rm(temp, {recursive:true, force:true});
  });
  const cases = (op, data) => runCaseAction(op, data, { casesDir });
  const originalUrl = 'https://www.mercadolivre.com.br/p/MLB87650001?pdp_filters=item_id:MLB12345678';
  const book = await createProject({projectsDir:root, name:'吹风机', category:'MLB5412', market:'BR', price:189,
    facts:[{field:'电压',value:'220 V',confirmed:true},{field:'本品资料',value:'用户提供的本品链接 ' + originalUrl + ' 。',confirmed:true}]});
  const row = copy => [{id:'current',version:'latest',...copy}];
  const description = exampleDescription.text;
  const confirmedBook = await commitProject(book.file, {expectedRevision:book.revision, project:{flow:'complete'},
    stages:Object.fromEntries(['keywords','title','selling','points','description'].map(k => [k,{status:'confirmed'}])),
    append:{标题:row(exampleTitle),五点:row(examplePoints),详细描述:row(exampleDescription),
      采集进度:[{id:book.project.batch+'-amazon',batch:book.project.batch,source:'amazon',status:'failed',page:1,reason:'测试来源暂停'}],
      案例引用:[{id:'old',previewId:'old',kind:'own',title:'旧本品预览',status:'待入库'}]}});
  const opened = [], requests = [];
  let resumeReview;
  const reviewGate = new Promise(resolve => { resumeReview = resolve; });
  let failReview = true;
  const server = createWorkbenchApp({root,cases,openLocal:async path=>opened.push(path),run:async (req, controls) => {
    const dir = await mkdtemp(join(temp,'job-'));
    controls.attach(dir);
    requests.push(req);
    return execute(req, dir, {cases, ask:async prompt => {
      await reviewGate;
      if (failReview && prompt.includes('独立复盘这个已入库本品的标题')) throw Error('模型响应超时');
      return {changes:[],suggestions:[],gaps:[]};
    }});
  }}).listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await launchEgoTestBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(20000);
  const projectUrl = 'http://127.0.0.1:' + server.address().port + '/#project/' + encodeURIComponent(book.id);
  await page.goto(projectUrl);
  const button = name => page.getByRole('button',{name,exact:true});
  const step = number => page.locator('#steps button').nth(number - 1);
  const panel = page.locator('section').filter({has:page.getByRole('heading',{name:'本品入库',exact:true})});
  const notice = panel.locator('.own-archive-notice:visible');
  const detailFor = name => panel.locator('dd').filter({has:page.getByRole('button',{name:new RegExp('^'+name+'(入库|出库)$')})});
  const savedLabel = detailFor('标题').getByText('本版已入库', {exact:true});
  await button('标题入库').waitFor();
  assert.equal(await notice.count(),0);
  assert.deepEqual(await panel.locator('dt').allTextContents(), ['品类','价格','商品链接（可选）','标题','五点描述','详细描述']);
  assert.match(await panel.locator('dd').nth(0).innerText(), /MLB5412/);
  assert.equal(await panel.locator('dd').nth(1).innerText(), '189 BRL');
  assert.equal(await detailFor('标题').locator('p').textContent(), exampleTitle.text);
  assert.deepEqual(await detailFor('五点描述').locator('li').allTextContents(), examplePoints.text.split('\n'));
  assert.equal(await detailFor('详细描述').locator('p').textContent(), description);
  assert.equal(await panel.locator('input, textarea, select, [contenteditable=true]').count(), 1);
  assert.equal(await panel.locator('pre, code, details').count(), 0);
  assert.deepEqual(await panel.getByRole('button').allTextContents(), ['标题入库','五点描述入库','详细描述入库']);
  assert.equal(await page.getByText(/旧本品预览/).count(), 0);
  const link = panel.getByLabel('商品链接（可选）');
  assert.equal(await link.inputValue(), originalUrl);
  await page.setViewportSize({width:375,height:812});
  // The narrow layout uses a single horizontally scrollable row.
  await page.waitForFunction(()=>document.querySelector('#steps').getBoundingClientRect().right<=375);
  const steps = page.locator('#steps li');
  assert.equal(await steps.count(),7);
  for (const step of await steps.all()) {
    await step.scrollIntoViewIfNeeded();
    const box = await step.boundingBox();
    assert.ok(box.width>0 && box.x>=0 && box.x+box.width<=375);
  }
  await page.setViewportSize({width:1280,height:800});
  await link.fill('https://example.org/MLB12345678');
  await button('标题入库').click();
  await page.locator('#status').filter({hasText:/链接|站点/}).waitFor();
  assert.equal(await link.inputValue(), 'https://example.org/MLB12345678');
  await link.clear();
  await button('标题入库').click();
  try {
    const saved = page.locator('#status').filter({hasText:'标题已入库。后台正在复盘'});
    await saved.waitFor({timeout:8000});
    await page.reload();
    await saved.waitFor();
    await savedLabel.waitFor();
    assert.equal(await notice.count(),1);
    assert.equal(await button('打开品类资源库').isEnabled(),true);
    assert.equal(await button('标题出库').isDisabled(),true);
    assert.equal(await button('五点描述入库').isEnabled(),true);
  } finally { resumeReview(); }
  await page.getByText('标题已入库。',{exact:true}).waitFor();
  await panel.getByText('标题复盘失败：模型响应超时', {exact:true}).waitFor();
  await page.reload();
  await panel.getByText('标题复盘失败：模型响应超时', {exact:true}).waitFor();
  failReview = false;
  assert.deepEqual(requests.at(-1).data,{stage:'title',expectedRevision:confirmedBook.revision,confirmed:true,url:''});
  await button('重试复盘').click();
  await page.getByText('复盘已完成。',{exact:true}).waitFor();
  assert.equal(requests.at(-1).action,'caseReviewOwn');
  assert.equal(requests.at(-1).data.failedOnly,true);
  await page.reload();
  await panel.waitFor();
  assert.equal(await panel.getByText(/复盘失败/).count(), 0);
  const stored = (await readProject(book.file)).sheets.案例引用.filter(row => row.kind === 'own' && row.status === '已入库');
  assert.ok(stored.length);
  assert.deepEqual(stored.map(row => row.stage),['title']);
  assert.equal(stored[0].finalListing.bullets,undefined);
  assert.equal(stored[0].finalListing.description,undefined);
  assert.deepEqual((await readProject(book.file)).sheets.本品复盘.map(row => row.stage),['title']);
  const workbookPath = stored.at(-1).workbookPath;
  assert.equal(await page.getByText('管理品类库',{exact:true}).count(),0);
  for (const [label, endpoint] of [
    ['打开品类资源库', 'open-case-library'],
    ['打开本地 Excel', 'open-file']
  ]) {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/' + endpoint, async route => {
      await pending;
      await route.continue();
    }, { times: 1 });
    const response = page.waitForResponse(r => r.url().endsWith('/' + endpoint));
    try {
      await button(label).click();
      await button('正在打开…').waitFor();
      assert.equal(await button('正在打开…').isDisabled(), true);
    } finally {
      release();
    }
    assert.equal((await response).status(), 200);
    await button(label).waitFor();
  }
  assert.deepEqual(opened,[workbookPath,book.file]);
  await page.reload();
  await panel.waitFor();
  assert.equal(await link.inputValue(), '');
  await link.fill(originalUrl);
  await button('标题更新入库').click();
  await page.getByText('标题入库记录已更新。',{exact:true}).waitFor();
  const updated = (await readProject(book.file)).sheets.案例引用.filter(row => row.kind === 'own' && row.status === '已入库');
  assert.equal(updated.length, 1);
  assert.equal(updated[0].sheet, stored.at(-1).sheet);
  assert.equal(updated[0].url, originalUrl);
  await page.getByRole('link',{name:'← 返回历史项目'}).click();
  await page.locator('.gallery a').first().click();
  await panel.waitFor();
  assert.equal(await link.inputValue(), originalUrl);
  await step(6).click();
  assert.equal(await panel.count(),0);
  assert.equal(await button('标题入库').count(),0);
  await step(2).click();
  const progress = page.locator('.collection-progress');
  const competitorPanel = page.locator('.competitor-panel');
  assert.ok(await progress.evaluate(node => node.parentElement.firstElementChild === node));
  assert.ok(await competitorPanel.evaluate(node => node.previousElementSibling.classList.contains('collection-progress')));
  await page.getByText('采集进度', {exact:true}).click();
  await progress.getByText('Amazon 美国站 · 未完成', {exact:true}).waitFor();
  assert.equal(await progress.locator('p').count(),9);
  assert.ok((await progress.locator('p').allTextContents()).every(row=>/^[^·]+ · (已完成|未完成)$/.test(row)));
  assert.equal(await page.getByRole('button',{name:/补采|重采|用现有结果继续|继续调研/}).count(),0);
  await step(7).click();
  await panel.waitFor();
  const category = {market:'br',categoryId:'MLB5412'};
  for (const [stage, sheet, field, revised, zh] of [
    ['title', '标题', 'title', exampleTitle.text.replace('os fios','o cabelo'),exampleTitle.zh],
    ['points', '五点', 'bullets', examplePoints.text.replace('Ajuste a temperatura','Escolha a temperatura'),examplePoints.zh.replace('调节温度','选择温度')],
    ['description', '详细描述', 'description', 'Antes de começar, leia as instruções.\n\n' + description,'开始前请阅读说明。\n\n' + exampleDescription.zh]
  ]) {
    const previous = (await cases('list', category)).cases[0];
    const current = await readProject(book.file);
    await commitProject(book.file, {expectedRevision:current.revision,
      append:{[sheet]:[{id:'current',version:stage + '-v2',text:revised,zh}]},
      stages:Object.fromEntries(Object.keys(current.stages).map(key => [key,{status:'confirmed'}]))});
    await page.reload();
    await panel.waitFor();
    const name = {title:'标题',points:'五点描述',description:'详细描述'}[stage];
    const displayed = detailFor(name);
    await button(name+(previous[field] ? '出库' : '入库')).waitFor();
    const expected = previous[field] ?? (stage === 'points' ? revised.split('\n') : revised);
    if (stage === 'points') assert.deepEqual(await displayed.locator('li').allTextContents(), expected);
    else assert.equal(await displayed.locator('p').textContent(), expected);
    const savedStage = displayed.getByText('本版已入库',{exact:true});
    assert.equal(await savedStage.isVisible(), false);
    assert.deepEqual((await cases('list', category)).cases[0][field], previous[field]);
    await button(name+(previous[field] ? '更新入库' : '入库')).click();
    await page.locator('#status').getByText(new RegExp('^'+name+'(已入库|入库记录已更新)。$')).waitFor();
    await savedStage.waitFor();
    const noticeBox = await savedStage.boundingBox();
    const buttonBox = await button(name+'出库').boundingBox();
    const detailBox = await displayed.boundingBox();
    assert.ok(noticeBox.x + noticeBox.width <= buttonBox.x);
    assert.ok(Math.abs(detailBox.x + detailBox.width - buttonBox.x - buttonBox.width) <= 1);
    const {cases:archived} = await cases('list', category);
    assert.equal(archived.length, 1);
    assert.equal(archived[0].id, previous.id);
    assert.deepEqual(archived[0][field], stage === 'points' ? revised.split('\n') : revised);
    for (const other of ['title','bullets','description'].filter(key => key !== field))
      assert.deepEqual(archived[0][other],previous[other]);
  }
  const latestArchive = (await cases('ownArchive', category)).cases[0];
  execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-B','-c',[
    'import sys',
    'from openpyxl import load_workbook',
    'book = load_workbook(sys.argv[1])',
    'sheet = book[sys.argv[2]]',
    'next(row[1] for row in sheet.iter_rows(max_col=2) if row[0].value == "标题").value = "Título editado no Excel"',
    'book.save(sys.argv[1])'
  ].join('\n'),workbookPath,stored[0].sheet],{env:{...process.env,PYTHONUTF8:'1'}});
  await button('读入 Excel 修改').click();
  await detailFor('标题').getByText('Título editado no Excel',{exact:true}).waitFor();
  await button('标题出库').click();
  await page.getByRole('dialog').getByRole('button',{name:'确认出库'}).click();
  await button('标题入库').waitFor();
  const afterRemoval = (await cases('ownArchive', category)).cases[0];
  assert.equal(afterRemoval.title,undefined);
  assert.deepEqual(afterRemoval.bullets,latestArchive.bullets);
  assert.equal(afterRemoval.description,latestArchive.description);
  // A previously archived case cannot unlock a newer title awaiting confirmation.
  const latest = await readProject(book.file);
  await commitProject(book.file,{expectedRevision:latest.revision,stages:{title:{status:'review'}}});
  await button('标题入库').click();
  await page.getByRole('heading',{name:'详细描述 · 已确认'}).waitFor();
  assert.ok(await step(7).isDisabled());
  await page.reload();
  await page.getByRole('heading',{name:'详细描述 · 已确认'}).waitFor();
  assert.equal(await panel.count(),0);
  assert.ok(await step(7).isDisabled());
  assert.deepEqual(errors, []);
});
