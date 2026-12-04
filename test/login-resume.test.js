import test from 'node:test';
import assert from 'node:assert/strict';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { navigate, onVerification } from '../lib/browser.js';

test('verification page waits and returns to original URL after login', {timeout: 20000, skip: process.env.WORKBENCH_EGO_TEST !== '1'}, async () => {
  const browser = await launchEgoTestBrowser();
  try {
    const page = await browser.newPage();
    let loggedIn = false;
    let waiting;
    const ready = new Promise(resolve => { waiting = resolve; });
    const states = [];
    onVerification(page, async state => { states.push(state); if (state === 'waiting_login') waiting(); });
    await page.route('https://www.example.test/**', route => {
      if (!loggedIn && route.request().url().endsWith('/search')) return route.fulfill({contentType:'text/html', body:'<title>Robot Check</title>'});
      return route.fulfill({contentType:'text/html', body:'<main>test</main>'});
    });
    const target = new URL('https://www.example.test/search');
    const work = navigate(page,target);
    await ready;
    loggedIn = true;
    await page.goto('https://www.example.test/account');
    await work;
    assert.equal(page.url(), target.href);
    assert.deepEqual(states,['waiting_login','running']);
  } finally { await browser.close(); }
});
