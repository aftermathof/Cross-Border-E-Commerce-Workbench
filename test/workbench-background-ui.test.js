import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { createProject, readProject } from '../lib/project-workbook.js';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { runWorkbenchCLI } from '../lib/workbench-cli.js';

test('删除立即隐藏，可切换和刷新，失败时恢复项目，成功后后台回收', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'workbench-background-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = await createProject({ projectsDir: root, name: '交互验收样本', category: 'MLB5412',
    price: 189, market: 'br', facts: [] });
  const started = Promise.withResolvers(), failed = Promise.withResolvers();
  const refreshed = Promise.withResolvers();
  let refreshes = 0;
  let attempts = 0;
  const server = createWorkbenchApp({ root, cases:async () => ({cases:[]}), run: async (request, controls) => {
    if (request.action === 'refresh') {
      refreshes++;
      await refreshed.promise;
      return readProject(project.file);
    }
    assert.equal(request.action, 'trash');
    if (++attempts === 1) {
      started.resolve();
      await failed.promise;
      throw Error('请保存并关闭 Excel。');
    }
    if (process.env.WORKBENCH_REAL_CLI_TEST === '1') return runWorkbenchCLI(request, controls);
    return (await import('../skills/wo-mercado-workbench/scripts/run.js')).execute(request);
  }}).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const browser = await launchEgoTestBrowser();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const base = 'http://127.0.0.1:' + server.address().port;
  const summaryReading = Promise.withResolvers(), releaseSummary = Promise.withResolvers();
  await page.route('**/api/v2/projects/' + encodeURIComponent(project.id), async route => {
    summaryReading.resolve();
    await releaseSummary.promise;
    await route.continue();
  }, {times:1});
  await page.goto(base + '/#history');
  try {
    await summaryReading.promise;
    await page.getByText('正在读取项目资料…',{exact:true}).waitFor();
    assert.equal(await page.locator('.history-card:visible').count(),0);
  } finally {
    releaseSummary.resolve();
  }
  const link = page.locator('.history-card').getByRole('heading').getByRole('link');
  await link.click();
  await page.getByRole('button', {name:'读入 Excel 修改'}).click();
  await page.getByRole('button',{name:'第 1 步 产品信息'}).click();
  await page.getByRole('heading', {name:'产品信息',exact:true}).waitFor();
  await page.locator('#nav-history').click();
  await link.click();
  await page.reload();
  await page.getByRole('status').getByText('正在读入 Excel 修改').waitFor();
  assert.equal(await page.getByRole('button',{name:'暂停采集'}).count(), 0);
  refreshed.resolve();
  await page.getByRole('button', {name:'读入 Excel 修改'}).waitFor();
  assert.equal(refreshes, 1);
  await page.locator('#nav-history').click();
  const trash = page.getByRole('button', { name: '删除项目：' + project.id, exact: true });
  const prompt = page.getByRole('dialog', {name:'确认删除'});
  const cancel = prompt.getByRole('button', {name:'取消'});
  const confirm = prompt.getByRole('button', {name:'确认删除'});
  let deleteRequests = 0;
  page.on('request', request => { if (request.method() === 'DELETE') deleteRequests++; });
  for (const dismiss of [() => cancel.click(), () => page.keyboard.press('Escape'), () => page.mouse.click(1,1)]) {
    await trash.click();
    await prompt.getByText(project.id, {exact:true}).waitFor();
    assert.match(await prompt.innerText(), /含有生图工作表的项目 Excel 移入回收站/);
    assert.equal(await cancel.evaluate(el => el === document.activeElement), true);
    await dismiss();
    await prompt.waitFor({state:'hidden'});
    assert.equal(await trash.evaluate(el => el === document.activeElement), true);
    assert.equal(deleteRequests, 0);
  }
  // Hold the submission itself to verify the UI also responds before the server accepts it.
  const studio = await context.newPage();
  await studio.goto(base + '/#images');
  const studioProject = studio.locator('.history-name[href="#images/' + encodeURIComponent(project.id) + '"]');
  await studioProject.waitFor();
  const draftKey = 'workbench.image-draft.' + encodeURIComponent(project.id) + '/1';
  await studio.evaluate(key => localStorage.setItem(key, JSON.stringify({prompt:'测试草稿'})), draftKey);
  const release = Promise.withResolvers();
  await page.route('**/api/v2/projects/*', async route => {
    if (route.request().method() === 'DELETE') await release.promise;
    await route.continue();
  });
  await trash.click();
  await confirm.click();
  await page.getByRole('heading', {name:'暂无历史项目'}).waitFor();
  assert.equal(await trash.count(), 0);
  await page.locator('#nav-images').click();
  await page.getByRole('heading', {name:'暂无项目', exact:true}).waitFor({timeout:3500});
  await page.locator('#nav-new').click();
  const draft = page.getByLabel('产品资料（选填）', {exact:true});
  await draft.fill('保留我正在填写的产品');
  release.resolve();
  await started.promise;
  await studio.getByRole('heading', {name:'暂无项目',exact:true}).waitFor();
  await page.waitForFunction(() => Object.keys(sessionStorage).some(k => k.startsWith('workbench.trash.')));
  await page.goto(base + '/#history');
  await page.reload();
  await page.getByRole('heading', {name:'暂无历史项目'}).waitFor();
  await page.locator('#nav-new').click();
  await draft.fill('保留我正在填写的产品');
  failed.resolve();
  await page.getByRole('alert').getByText(/请保存并关闭 Excel/).waitFor();
  assert.equal(await draft.inputValue(), '保留我正在填写的产品');
  await page.locator('#nav-history').click();
  await studioProject.waitFor();
  assert.ok(await studio.evaluate(key => localStorage.getItem(key), draftKey));
  const editor = await context.newPage();
  await editor.goto(base + '/#images/' + encodeURIComponent(project.id));
  await editor.getByRole('button', {name:'第 1 张',exact:true}).waitFor();
  const accepted = page.waitForResponse(r => r.request().method() === 'DELETE');
  await trash.click();
  await confirm.click();
  await page.getByRole('heading', {name:'暂无历史项目'}).waitFor();
  const {job} = await (await accepted).json();
  const deadline = Date.now() + 150000;
  let result;
  do {
    result = await (await fetch(base + '/api/v2/jobs/' + job)).json();
    if (result.state !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  assert.equal(result.state, 'done', result.error || '回收项目超时');
  assert.equal(result.value.deleted, project.id);
  await assert.rejects(access(project.file), { code: 'ENOENT' });
  await assert.rejects(access(join(root, '生图', project.id)), { code: 'ENOENT' });
  await studio.getByRole('heading', {name:'暂无项目',exact:true}).waitFor();
  await editor.waitForURL(base + '/#images');
  await editor.getByRole('heading', {name:'暂无项目',exact:true}).waitFor();
  assert.equal(await editor.evaluate(key => localStorage.getItem(key), draftKey), null);
  assert.equal(attempts, 2);
});
