import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { marketplaceUrl, sites } from './mercado-page.js';

function launcher() {
  if (process.platform !== 'win32') return ['ziniao-cli'];
  // Invoke the installed executable or official npm launcher without cmd.exe interpreting page data.
  for (const directory of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    const exe = join(directory, 'ziniao-cli.exe');
    if (existsSync(exe)) return [exe];
    const script = join(directory, 'node_modules', '@ziniao-open', 'cli', 'scripts', 'run.js');
    if (existsSync(join(directory, 'ziniao-cli.cmd')) && existsSync(script)) return [process.execPath, script];
  }
  throw Error('找不到紫鸟 ziniao-cli，请在工作台运行环境中检查 PATH。');
}

async function runCli(args, input) {
  const idFlag = args.indexOf(args[0] === 'store' && args[1] === 'open' ? '--id' : '--store-id');
  if (idFlag !== -1 && (await routes(process.env)).excluded.has(args[idFlag+1])) {
    throw Error('该紫鸟店铺在工作台禁用列表中。');
  }
  const [file, ...prefix] = launcher();
  return new Promise((resolve, reject) => {
    const proc = execFile(file, [...prefix, ...args], { encoding:'utf8', windowsHide:true,
      timeout:200_000, maxBuffer:16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const parse = value => {
        const offset = value.search(/^\{/mu);
        try { return offset < 0 ? null : JSON.parse(value.slice(offset)); } catch { return null; }
      };
      const packet = parse(stdout);
      const failure = parse(stderr)?.error || packet?.error || packet?.data?.error;
      // The CLI acknowledges these three mutations on stderr and leaves stdout empty.
      // Navigation and search callers inspect the actual page after this acknowledgement.
      if (!error && !failure && !stdout.trim() && args[0] === 'page' &&
          ['visit','input','click'].includes(args[1]) && /^✓/mu.test(stderr.trim())) return resolve({});
      if (error || !packet?.ok || packet.data?.ok === false || failure) {
        const reason = failure?.message || (typeof failure === 'string' && failure) || stderr.trim() ||
          (error?.killed ? '命令超时' : error?.code) || '返回数据格式异常';
        reject(Error('紫鸟 ' + args.slice(0, 2).join(' ') + '：' + reason));
      } else resolve(packet.data?.data ?? packet.data);
    });
    proc.stdin.on('error', () => {}); // The process callback reports an early CLI exit.
    proc.stdin.end(input, 'utf8');
  });
}

async function routes(env) {
  const content = await readFile(new URL('../.env',import.meta.url),'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const project = parseEnv(content);
  const excluded = [project.WORKBENCH_ZINIAO_EXCLUDED_STORE_IDS, env.WORKBENCH_ZINIAO_EXCLUDED_STORE_IDS]
    .flatMap(value => (value || '').split(',').map(id => id.trim()).filter(Boolean));
  return {env:{...project,...env}, excluded:new Set(excluded)};
}

function chooseStore(items, market, storeId, key) {
  const country = market === 'br' ? /巴西|\b(?:br|mlb|bra[sz]il)\b/iu : /墨西哥|\b(?:mx|mlm|m[eé]xico)\b/iu;
  const other = market === 'br' ? /墨西哥|\b(?:mx|mlm|m[eé]xico)\b/iu : /巴西|\b(?:br|mlb|bra[sz]il)\b/iu;
  const candidates = items.filter(store => {
    if (!/mercado\s*li[bv]re|美客多/iu.test(store.platformName) || !store.storeName || !store.storeId) return false;
    const labels = store.platformName + ' ' + store.storeName;
    return country.test(labels) && !other.test(labels);
  });
  const matched = candidates.find(store => String(store.storeId) === storeId);
  if (!matched) throw Error(key + ' 指定的紫鸟店铺不存在，或与当前美客多市场不符。');
  return matched;
}

async function listPages(run, storeId) {
  const data = await run(['page','list','--store-id',storeId]);
  if (!Array.isArray(data?.pages)) throw Error('紫鸟 page list 未返回标签列表。');
  return data.pages;
}

async function execute(run, ref, script) {
  const result = await run(['page','exec','--store-id',ref.storeId,'--target-id',ref.targetId,'--stdin'], script);
  if (result?.targetId !== ref.targetId || !Object.hasOwn(result, 'result') || result.exceptionDetails) {
    throw Error('紫鸟页面脚本执行失败：' + (result?.exceptionDetails?.exception?.description ||
      result?.exceptionDetails?.text || '标签或返回值与请求不符'));
  }
  return result.result;
}

export async function openMercadoPage(market, {resume, env=process.env, run=runCli}={}) {
  market = String(market).toLowerCase();
  if (!Object.hasOwn(sites,market)) throw Error('紫鸟美客多买家页仅支持 br 或 mx。');
  const config = await routes(env);
  const key = 'WORKBENCH_ZINIAO_' + market.toUpperCase() + '_STORE_ID';
  const storeId = config.env[key]?.trim();
  if (!storeId) throw Error('请用 ' + key + ' 指定本市场允许使用的紫鸟店铺 ID。');
  if (config.excluded.has(storeId)) throw Error(key + ' 指定的紫鸟店铺在禁用列表中。');
  const {items} = await run(['store','list','--all']);
  const store = chooseStore(items,market,storeId,key);
  await run(['store','open','--id',storeId,'--expected-name',store.storeName,'--request-timeout','3m']);
  let tabs = await listPages(run,storeId);
  const readyDeadline = Date.now() + 30_000;
  while (!tabs.length && Date.now() < readyDeadline) {
    await delay(600);
    tabs = await listPages(run,storeId);
  }
  let target = resume?.market === market && resume.storeId === storeId && tabs.find(t => t.targetId === resume.targetId);
  let owner = target ? resume.owner : undefined;
  if (!target) {
    const source = tabs.find(t => t.selected) || tabs[0];
    if (!source?.targetId) throw Error('紫鸟店铺没有可打开买家页的标签。');
    // Assign a unique marker before navigation so concurrently opened tabs cannot be confused.
    owner = {targetId:source.targetId, token:randomUUID()};
    const marker = 'about:blank#workbench-' + owner.token;
    const open = '(() => {const tab=window.open(' + JSON.stringify(marker) + ', "_blank");' +
      'if(tab) (window.__mercadoWorkbenchTabs ??= new Map()).set(' + JSON.stringify(owner.token) + ',tab); return Boolean(tab)})()';
    if (!await execute(run,{storeId,targetId:source.targetId},open)) throw Error('紫鸟店铺未能打开工作台买家标签，请检查窗口是否拦截弹出。');
    for (let attempts=0; attempts<8; attempts++) {
      tabs = await listPages(run,storeId);
      target = tabs.find(t => t.url === marker);
      if (target) break;
      await delay(200);
    }
    if (!target) throw Error('紫鸟新开的工作台买家标签未出现在标签列表中。');
  }
  const reference = {storeId,targetId:target.targetId,market,owner};
  await run(['page','select','--store-id',storeId,'--target-id',target.targetId]);
  if (target.url.startsWith('about:blank#workbench-')) await execute(run,reference,'window.opener = null; true');
  return new MercadoPage(run, reference, target.url);
}

export async function closeMercadoPage(reference, run=runCli) {
  if ((await routes(process.env)).excluded.has(reference.storeId)) return true;
  const exists = tabs => tabs.some(tab => tab.targetId === reference.targetId);
  let tabs = await listPages(run,reference.storeId);
  if (!exists(tabs)) return true;
  if (reference.owner && tabs.some(t => t.targetId === reference.owner.targetId)) {
    // An opener can retain the right to close the window after a cross-origin redirect.
    const token = JSON.stringify(reference.owner.token);
    await execute(run,{storeId:reference.storeId,targetId:reference.owner.targetId},
      '(() => {const refs=window.__mercadoWorkbenchTabs;const tab=refs?.get('+token+');'+
      'if(tab && !tab.closed) tab.close(); refs?.delete('+token+'); return true})()');
    tabs = await listPages(run,reference.storeId);
    if (!exists(tabs)) return true;
  }
  await execute(run,reference,'setTimeout(() => window.close(), 100); true');
  for (let i=0; i<4; i++) {
    if (!exists(await listPages(run,reference.storeId))) return true;
    await delay(200);
  }
  return false;
}

function serialized(value) { return value === undefined ? 'undefined' : JSON.stringify(value); }
function timeoutError() { const error = Error('紫鸟页面等待超时。'); error.name = 'TimeoutError'; return error; }

class MercadoPage {
  constructor(run, reference, url) {
    this.run = run;
    this.reference = reference;
    this.currentUrl = url;
    this.closed = false;
  }
  url() { return this.currentUrl; }
  isClosed() { return this.closed; }
  async close() {
    if (!this.closed) this.closed = await closeMercadoPage(this.reference,this.run);
    return this.closed;
  }
  command(name,args) {
    const {storeId,targetId} = this.reference;
    return this.run(['page',name,'--store-id',storeId,'--target-id',targetId,...args]);
  }
  async script(expression) {
    const packet = await execute(this.run,this.reference,
      '(async () => ({value:await (' + expression + '),url:location.href}))()');
    this.currentUrl = packet.url;
    return packet.value;
  }
  evaluate(fn, arg) { return this.script('(' + fn.toString() + ')(' + serialized(arg) + ')'); }
  title() { return this.evaluate(() => document.title); }
  async waitForTimeout(ms) {
    await delay(ms);
    await this.evaluate(() => null); // Login/verification can navigate the tab independently.
  }
  async waitForFunction(fn,arg,{timeout=30000}={}) {
    const deadline = Date.now()+timeout;
    do {
      if (await this.evaluate(fn,arg)) return;
      await delay(150);
    } while (Date.now()<deadline);
    throw timeoutError();
  }
  async goto(url,{timeout=45000,waitUntil='domcontentloaded'}={}) {
    if (!marketplaceUrl(url,sites[this.reference.market].domain)) throw Error('买家链接与紫鸟店铺市场不符。');
    const args = ['--url',url,'--timeout',String(timeout),'--wait-until',waitUntil];
    if (timeout>60000) args.push('--request-timeout', Math.ceil(timeout/1000)+'s');
    const response = await this.command('visit',args);
    const navigation = await this.evaluate(() => ({
      status:performance.getEntriesByType('navigation')[0]?.responseStatus,
      error:document.querySelector('#main-frame-error .error-code')?.textContent
    }));
    if (navigation.error || this.url().startsWith('chrome-error:')) throw Error('紫鸟买家页加载失败：' + (navigation.error || this.url()));
    return {status:() => navigation.status || response?.httpStatus || 0};
  }
  locator(selector) { return new MercadoLocator(this,[{selector}]); }
  getByRole(role,{name}) {
    if (role !== 'button') throw Error('不支持的紫鸟页面角色：'+role);
    return new MercadoLocator(this,[{selector:'button, [role="button"], input[type="button"], input[type="submit"]',
      name:{source:name.source,flags:name.flags}}]);
  }
  async inputSearch(selector,text,{submit=false}={}) {
    const input = await this.locator(selector).first().actionSelector();
    await this.command('input',['--selector',input,'--text',text,'--clear']);
    if (submit) {
      // Submit the buyer storefront's own GET form once, including its selected search scope.
      const destination = await this.locator(input).evaluate((node,expected) => {
        const form = node.form;
        if (!form || form.method.toLowerCase() !== 'get' || node.value !== expected || !node.name) return null;
        const data = new FormData(form);
        if (data.get(node.name) !== expected) return null;
        const url = new URL(form.action,location.href);
        url.search = new URLSearchParams(data).toString();
        return url.href;
      },text);
      if (!destination) throw Error('美客多买家搜索表单或输入值与检索词不符。');
      await this.goto(destination);
      return;
    }
    await this.evaluate(() => null);
  }
}

// Executed in the tab. Apply each descendant selector within its own parent scope.
function matchingNodes(steps) {
  let nodes = [document];
  const visible = n => !!n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden';
  for (const step of steps) {
    if (step.selector) {
      nodes = [...new Set(nodes.flatMap(parent => [...parent.querySelectorAll(step.selector.replaceAll(':visible',''))]))];
      if (step.selector.includes(':visible')) nodes = nodes.filter(visible);
    }
    if (step.text || step.name) {
      const expression = step.text || step.name;
      const match = new RegExp(expression.source,expression.flags);
      nodes = nodes.filter(n => match.test(((step.name && (n.getAttribute('aria-label') || n.value)) ||
        n.innerText || n.textContent || '').trim()));
    }
    if (step.index !== undefined) {
      const node = nodes.at(step.index);
      nodes = node ? [node] : [];
    }
  }
  return nodes;
}

class MercadoLocator {
  constructor(page,steps) { this.page=page; this.steps=steps; }
  add(step) { return new MercadoLocator(this.page,[...this.steps,step]); }
  first() { return this.add({index:0}); }
  last() { return this.add({index:-1}); }
  locator(selector) { return this.add({selector}); }
  filter({hasText}) { return this.add({text:{source:hasText.source,flags:hasText.flags}}); }
  evaluateAll(fn,arg) {
    return this.page.script('('+fn.toString()+')(('+matchingNodes.toString()+')('+serialized(this.steps)+'),'+serialized(arg)+')');
  }
  async evaluate(fn,arg,{timeout=30000}={}) {
    const deadline = Date.now()+timeout;
    do {
      const packet = await this.page.script('(() => {const node=('+matchingNodes.toString()+')('+serialized(this.steps)+')[0];'+
        'return node ? {value:('+fn.toString()+')(node,'+serialized(arg)+')} : null})()');
      if (packet) return packet.value;
      await delay(150);
    } while (Date.now()<deadline);
    throw timeoutError();
  }
  count() { return this.evaluateAll(nodes => nodes.length); }
  async all() { return Array.from({length:await this.count()},(_,index) => this.add({index})); }
  allTextContents() { return this.evaluateAll(nodes => nodes.map(node => node.textContent || '')); }
  innerText() { return this.evaluate(node => node.innerText); }
  getAttribute(name) { return this.evaluate((node,attr) => node.getAttribute(attr),name); }
  isVisible() { return this.evaluateAll(nodes => !!nodes[0]?.getClientRects().length && getComputedStyle(nodes[0]).visibility !== 'hidden'); }
  isEnabled() { return this.evaluateAll(nodes => !!nodes[0] && !nodes[0].matches(':disabled,[aria-disabled="true"]')); }
  async waitFor({state='visible',timeout=30000}={}) {
    const deadline = Date.now()+timeout;
    do {
      if (state === 'attached' ? await this.count() : await this.isVisible()) return;
      await delay(150);
    } while (Date.now()<deadline);
    throw timeoutError();
  }
  actionSelector(timeout) {
    return this.evaluate(node => {
      if (node.id && document.querySelectorAll('#'+CSS.escape(node.id)).length===1) return '#'+CSS.escape(node.id);
      for (const attr of ['data-testid','name','aria-label']) {
        const value = node.getAttribute(attr);
        if (!value) continue;
        const selector = node.localName+'['+attr+'='+CSS.escape(value)+']';
        if (document.querySelectorAll(selector).length===1) return selector;
      }
      const parts = [];
      for (let el=node; el; el=el.parentElement) {
        const type = el.localName;
        const siblings = el.parentElement ? [...el.parentElement.children].filter(other => other.localName===type) : [el];
        parts.unshift(type + (siblings.length>1 ? ':nth-of-type('+(siblings.indexOf(el)+1)+')' : ''));
      }
      return parts.join(' > ');
    },undefined,{timeout});
  }
  async click({timeout=30000}={}) {
    const selector = await this.actionSelector(timeout);
    await this.page.command('click',['--selector',selector,'--timeout',String(timeout)]);
  }
}
