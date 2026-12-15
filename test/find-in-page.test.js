import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';

// Ctrl+F must reach values held by input/textarea, which a text-node search skips.
test('页面查找能找到输入框里的内容', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const server = createWorkbenchApp().listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const browser = await launchEgoTestBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10000);
  await page.goto('http://127.0.0.1:' + server.address().port + '/workbench.html');

  await page.evaluate(() => {
    const box = document.createElement('textarea');
    box.id = 'probe';
    box.value = '独有的提示词标记';
    document.querySelector('#content').append(box);
  });

  await page.keyboard.press('Control+f');
  await page.locator('.page-find').waitFor({ state: 'visible' });
  await page.keyboard.type('独有');
  await page.locator('.page-find-counter').filter({ hasText: '1/1' }).waitFor();

  // The match is reported once even though the box is also a live DOM node.
  await page.keyboard.type('的');
  await page.locator('.page-find-counter').filter({ hasText: '1/1' }).waitFor();

  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.page-find').isVisible(), false);
});
