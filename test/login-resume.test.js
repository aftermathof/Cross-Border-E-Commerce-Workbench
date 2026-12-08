import test from 'node:test';
import assert from 'node:assert/strict';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { navigate, onVerification } from '../lib/browser.js';
import { collectMarketplace } from '../skills/keyword-research/scripts/mercadolibre.js';

test('搜索提交后出现巴西真人验证时保留当前页，立即报告验证状态', {timeout:15000,skip:process.env.WORKBENCH_EGO_TEST !== '1'},async () => {
  const browser = await launchEgoTestBrowser();
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      const body = path === '/' ? '<form action="/search"><input name="as_word"></form>' :
        '<title>Segurança — Mercado Livre</title><h1>Por segurança, complete esta etapa</h1>';
      if (path === '/search') return route.fulfill({status:302,headers:{location:'/captcha/wall/logged'}});
      return route.fulfill({contentType:'text/html; charset=utf-8',body});
    });
    const states = [];
    onVerification(page,state => {states.push(state);throw Error('保留验证页面');});
    await assert.rejects(collectMarketplace(page,{market:'br',categoryId:'MLB188786',localName:'Níveis Laser'},'nível a laser'),/保留验证页面/);
    assert.deepEqual(states,['waiting_login']);
    assert.equal(new URL(page.url()).pathname,'/captcha/wall/logged');
  } finally { await browser.close(); }
});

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
