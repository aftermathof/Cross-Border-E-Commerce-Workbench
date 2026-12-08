import { chromium } from 'playwright';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fail } from './utils.js';

export function egoProfileDirectory(env = process.env) {
  return resolve(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Citro Labs', 'ego lite', 'User Data');
}

export async function egoEndpoint(env = process.env) {
  const file = join(egoProfileDirectory(env), 'DevToolsActivePort');
  let contents;
  try {
    contents = await readFile(file,'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') fail(503, '无法读取 Ego Lite 的连接信息：' + error.code);
    fail(503, '请在已登录的 Ego Lite 地址栏打开 chrome://inspect/#remote-debugging，启用远程调试并允许工作台连接。');
  }
  const [port, path = '/devtools/browser'] = contents.trim().split(/\r?\n/u);
  if (!/^\d+$/u.test(port) || Number(port) < 1 || Number(port) > 65535 ||
      !/^\/devtools\/browser(?:\/[a-zA-Z0-9-]+)?$/u.test(path)) fail(503, 'Ego Lite 的连接信息无效，请在浏览器中检查远程调试状态。');
  return 'ws://127.0.0.1:' + port + path;
}

let sharedBrowser;
let collecting = false;
export async function withBrowser(callback) {
  if (collecting) fail(409, '已有采集正在进行。');
  collecting = true;
  try {
    if (!sharedBrowser?.isConnected()) {
      const endpoint = await egoEndpoint();
      try {
        const connected = await chromium.connectOverCDP(endpoint, { timeout: 60000 });
        sharedBrowser = connected;
        connected.once('disconnected', () => {
          if (sharedBrowser === connected) sharedBrowser = undefined;
        });
      } catch {
        fail(503, '已找到 Ego Lite 的连接入口，但连接未建立。请在 Ego Lite 中允许工作台连接后再点补采。');
      }
    }
    const tabs = sharedBrowser.contexts().flatMap(context => context.pages());
    // Use a tab only to identify the existing profile for background targets.
    const page = tabs.find(tab => /^https:\/\/(?:[a-z0-9-]+\.)*(?:lingdongsz\.com|amazon\.com)\//i.test(tab.url()))
      || tabs.find(tab => /^https?:\/\//i.test(tab.url())) || tabs[0];
    if (!page) fail(503, '当前 Ego Lite 会话没有可用于创建后台页的标签页。');
    return await callback(page);
  } finally {
    collecting = false;
  }
}

export async function backgroundPage(first) {
  const context = first.context();
  const marker = 'about:blank#workbench-' + crypto.randomUUID();
  const session = await context.newCDPSession(first);
  try {
    const { targetInfo } = await session.send('Target.getTargetInfo');
    await session.send('Target.createTarget', {
      url: marker, background: true, browserContextId: targetInfo.browserContextId
    });
    const existing = context.pages().find(page => page.url() === marker);
    return existing || await context.waitForEvent('page', {
      predicate: page => page.url() === marker, timeout: 10000
    });
  } finally {
    await session.detach();
  }
}

async function targetId(page) {
  const session = await page.context().newCDPSession(page);
  try { return (await session.send('Target.getTargetInfo')).targetInfo.targetId; }
  finally { await session.detach(); }
}

// A CLI job can span several worker processes. Only targets created by this job
// are recorded; ordinary tabs in the logged-in profile are never claimed.
export class CollectionPages {
  constructor(file, openMercado) {
    this.file = file;
    this.live = new Map();
    this.openMercado = openMercado;
  }

  async targets() {
    if (!this.ids) {
      this.ids = this.file ? JSON.parse(await readFile(this.file, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '{}';
        throw error;
      })) : {};
    }
    return this.ids;
  }

  async save() {
    if (!this.file) return;
    await writeFile(this.file + '.tmp', JSON.stringify(this.ids));
    await rename(this.file + '.tmp', this.file);
  }

  async getMercado(market) {
    const site = 'ziniao:' + market;
    let page = this.live.get(site);
    if (page && !page.isClosed()) return page;
    const ids = await this.targets();
    const open = this.openMercado || (await import('./ziniao-page.js')).openMercadoPage;
    page = await open(market, {resume:ids[site]});
    this.live.set(site, page);
    onVerification(page, async state => {
      if (state === 'waiting_login') {
        await this.leaveOpen(site);
        throw new Error('美客多要求登录或验证。请在保留的紫鸟买家页面完成后重试。');
      }
    });
    if (this.file) {
      ids[site] = page.reference;
      try { await this.save(); }
      catch (error) {
        delete ids[site];
        this.live.delete(site);
        await page.close().catch(() => {});
        throw error;
      }
    }
    return page;
  }

  async getEgo(first, site) {
    let page = this.live.get(site);
    if (page && !page.isClosed() && page.context() === first.context()) return page;
    const ids = await this.targets();
    if (ids[site]) {
      for (const tab of first.context().pages()) {
        if (await targetId(tab).catch(() => '') === ids[site]) {
          this.live.set(site, tab);
          return tab;
        }
      }
    }
    page = await backgroundPage(first);
    this.live.set(site, page);
    if (this.file) {
      try {
        ids[site] = await targetId(page);
        await this.save();
      } catch (error) {
        await page.close().catch(() => {});
        throw error;
      }
    }
    return page;
  }

  async leaveOpen(site) {
    this.live.delete(site);
    delete (await this.targets())[site];
    await this.save();
  }

  async close() {
    const ids = await this.targets();
    for (const [site,page] of this.live) {
      if (!page.isClosed()) await page.close();
      delete ids[site];
    }
    this.live.clear();
    const owned = new Set();
    for (const [site, target] of Object.entries(ids)) {
      if (site.startsWith('ziniao:')) {
        const {closeMercadoPage} = await import('./ziniao-page.js');
        await closeMercadoPage(target);
      }
      else owned.add(target);
    }
    if (owned.size) {
      await withBrowser(async first => {
        for (const tab of first.context().pages()) {
          if (owned.has(await targetId(tab).catch(() => ''))) await tab.close();
        }
      });
    }
    if (this.file) await rm(this.file, {force:true});
  }
}

const statuses = new WeakMap();
export function onVerification(page, callback) { statuses.set(page, callback); }

async function verification(page) {
  const url = new URL(page.url());
  if (/\/(?:gz\/account-verification|registration|login|signin|authportal|ap\/signin|ap\/cvf|challenge|captcha)(?:\/|$)/i.test(url.pathname)) return true;
  return /captcha|robot check|validaci[oó]n|verify your identity/i.test(await page.title()) ||
    await page.locator('iframe[src*="captcha"]:visible, #captchacharacters:visible').count() > 0;
}

export async function waitForSearchResult(page, result) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      await result.waitFor({state:'attached', timeout:Math.max(1, Math.min(1000, deadline - Date.now()))});
      return;
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
    }
    if (await verification(page)) {
      await statuses.get(page)?.('waiting_login');
      throw new Error('站点要求登录或验证。请在浏览器中完成后重试。');
    }
  }
  throw new Error('美客多搜索页在 30 秒内没有显示商品结果。');
}

export async function navigate(page, url) {
  const target = new URL(url);
  let response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
  while (await verification(page)) {
    await statuses.get(page)?.('waiting_login');
    do {
      await page.waitForTimeout(1200);
    } while (!page.url().startsWith('https://') ||
      ![target.hostname.split('.').slice(1).join('.'), target.hostname].some(domain => {
        const host = new URL(page.url()).hostname;
        return host === domain || host.endsWith('.' + domain);
      }) || await verification(page).catch(() => true));
    await statuses.get(page)?.('running');
    response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
  }
  if (response && response.status() >= 400) throw new Error('站点返回 HTTP ' + response.status());
}
