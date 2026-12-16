import { defaultChoice } from './model-defaults.js';

let defaultsRequest;
function textDefaults() {
  return defaultsRequest ??= fetch('/api/v2/model-defaults').then(r=>r.ok ? r.json() : undefined).catch(()=>undefined);
}

const labels = {none:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最大',ultra:'极致',persistent:'持续'};
export const effortName = key => labels[key] || key;
const catalogs = new Map();
const prefix = 'workbench/model/';
const keyFor = scope => prefix + JSON.stringify(scope);

export function clearModelChoice(scope) {
  sessionStorage.removeItem(keyFor(scope));
}

export function clearProjectModels(id) {
  const start = keyFor([id]).slice(0,-1)+',';
  for (const key of Object.keys(sessionStorage)) if (key.startsWith(start)) sessionStorage.removeItem(key);
}

export function modelHeaders(scope) {
  const saved = sessionStorage.getItem(keyFor(scope));
  if (!saved) return {};
  const {provider,id,effort} = JSON.parse(saved);
  return {'X-Workbench-Model':[provider,id,effort].join('/')};
}

function element(tag, name, text) {
  const item = document.createElement(tag);
  item.className = name;
  if (text) item.textContent = text;
  if (tag === 'button') item.type = 'button';
  return item;
}

async function models(provider) {
  const previous = catalogs.get(provider);
  if (previous && previous.expires > Date.now()) return previous.request;
  const request = fetch('/api/v2/models/'+provider).then(async response=>{
    if (response.status === 404) throw Error('请重启工作台服务后选择模型。');
    const body = await response.json();
    if (!response.ok) throw Error(body.error);
    return body;
  }).catch(error=>{
    catalogs.delete(provider);
    throw error;
  });
  catalogs.set(provider,{request,expires:Date.now()+300000});
  return request;
}

export function modelPicker(scope, label) {
  const key = keyFor(scope);
  const trigger = element('button','model-trigger');
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.setAttribute('aria-expanded','false');
  const caption = element('span','model-caption');
  trigger.innerHTML = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.5"><path d="M2 6h4m4 0h8M2 14h9m4 0h3"/><circle cx="8" cy="6" r="2"/><circle cx="13" cy="14" r="2"/></svg>';
  trigger.append(caption);
  let fallback = defaultChoice(scope);
  function sync() {
    const saved = JSON.parse(sessionStorage.getItem(key));
    const current = saved || fallback;
    caption.textContent = current.name+' · '+effortName(current.effort);
    trigger.setAttribute('aria-label',label+'模型与推理强度，'+(saved ? '' : '默认 ')+caption.textContent);
    trigger.classList.toggle('is-custom',Boolean(saved));
  }
  sync();
  const ready = textDefaults().then(config=>{
    fallback = defaultChoice(scope,config);
    sync();
  });
  trigger.onclick = async () => {
    await ready;
    if (trigger.isConnected) openPicker(trigger,key,label,sync,fallback);
  };
  return trigger;
}

function openPicker(trigger,key,label,sync,fallback) {
  const saved = JSON.parse(sessionStorage.getItem(key));
  let selected = saved || fallback;
  let provider = selected.provider;
  let entries = [];
  let revision = 0;
  const panel = element('div','model-picker');
  panel.popover = 'auto';
  panel.setAttribute('role','dialog');
  panel.setAttribute('aria-label',label+'模型与推理强度');
  const header = element('div','model-head');
  const reset = element('button','model-reset','恢复默认');
  const heading = element('div','');
  const summary = element('div','model-summary');
  heading.append(element('strong','',label),summary);
  header.append(heading,reset);
  const search = element('input','model-search');
  search.type = 'search';
  search.placeholder = '搜索模型';
  search.setAttribute('aria-label','搜索模型');
  const tabs = element('div','model-tabs');
  const list = element('div','model-options');
  const footer = element('div','model-strength');
  const strength = element('input','');
  strength.type = 'range';
  strength.min = 0;
  strength.step = 1;
  strength.setAttribute('aria-label','推理强度');
  const level = element('strong','');
  const done = element('button','model-done','完成');
  footer.append(element('span','','推理强度'),strength,level,done);
  panel.append(header,tabs,search,list,footer);
  document.body.append(panel);

  function position() {
    const rect = trigger.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const x = Math.min(innerWidth-width-12,Math.max(12,rect.right-width));
    const y = rect.bottom+8+height <= innerHeight-12 ? rect.bottom+8 : rect.top-height-8;
    panel.style.left = Math.max(0,x)+'px';
    panel.style.top = Math.max(12,y)+'px';
  }
  function updateStrength() {
    const current = entries.find(item=>item.id === selected.id && selected.provider === provider);
    strength.disabled = !current || current.efforts.length < 2;
    strength.max = Math.max(1,(current?.efforts.length || 1)-1);
    strength.value = current ? Math.max(0,current.efforts.indexOf(selected.effort)) : 0;
    level.textContent = selected.provider === provider ? effortName(selected.effort) : '—';
    strength.setAttribute('aria-valuetext',level.textContent);
    reset.disabled = !sessionStorage.getItem(key);
    summary.textContent = (reset.disabled ? '默认 · ' : '')+selected.name+' · 推理强度 '+effortName(selected.effort);
  }
  function save(entry,effort) {
    selected = {provider,id:entry.id,name:entry.name,effort};
    sessionStorage.setItem(key,JSON.stringify(selected));
    sync();
    updateStrength();
    for (const button of list.querySelectorAll('button'))
      button.setAttribute('aria-pressed',String(button.dataset.model === entry.id));
  }
  function filter() {
    list.replaceChildren();
    const query = search.value.toLowerCase().replace(/[\s-]/g,'');
    for (const entry of entries) {
      if (!(entry.name+' '+entry.id).toLowerCase().replace(/[\s-]/g,'').includes(query)) continue;
      const option = element('button','model-option',entry.name);
      option.dataset.model = entry.id;
      const active = selected?.provider === provider && selected.id === entry.id;
      option.setAttribute('aria-pressed',String(active));
      option.onclick = () => {
        const effort = selected?.id === entry.id ? selected.effort : entry.defaultEffort;
        save(entry,entry.efforts.includes(effort) ? effort : entry.efforts[0]);
      };
      list.append(option);
    }
    if (!list.childElementCount) list.append(element('p','muted','没有匹配的模型'));
  }
  async function choose(source) {
    provider = source;
    const current = ++revision;
    entries = [];
    search.value = '';
    search.disabled = true;
    for (const tab of tabs.children) tab.setAttribute('aria-pressed',String(source === tab.textContent));
    list.replaceChildren(element('p','muted','正在读取可用模型…'));
    updateStrength();
    try {
      const result = await models(source);
      if (revision !== current || !panel.isConnected) return;
      entries = result;
      search.disabled = false;
      filter();
      updateStrength();
      list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
    } catch (error) {
      if (current === revision) list.replaceChildren(element('p','muted',error.message));
    }
  }
  for (const source of ['Codex','Antigravity']) {
    const tab = element('button','',source);
    tab.onclick = () => choose(source);
    tabs.append(tab);
  }
  search.oninput = filter;
  strength.oninput = () => {
    const entry = entries.find(item=>item.id === selected.id);
    save(entry,entry.efforts[Number(strength.value)]);
  };
  reset.onclick = () => {
    sessionStorage.removeItem(key);
    sync();
    panel.hidePopover();
  };
  done.onclick = () => panel.hidePopover();
  const close = () => panel.hidePopover();
  const observer = new MutationObserver(()=>{ if (!trigger.isConnected) close(); });
  observer.observe(document.querySelector('#main'),{childList:true,subtree:true});
  panel.ontoggle = event => {
    if (event.newState !== 'closed') return;
    observer.disconnect();
    window.removeEventListener('resize',position);
    window.removeEventListener('hashchange',close);
    trigger.setAttribute('aria-expanded','false');
    panel.remove();
    if (trigger.isConnected && document.activeElement === document.body) trigger.focus({preventScroll:true});
  };
  trigger.setAttribute('aria-expanded','true');
  window.addEventListener('resize',position);
  window.addEventListener('hashchange',close);
  panel.showPopover({source:trigger});
  position();
  choose(provider);
  tabs.querySelector('[aria-pressed=true]').focus({preventScroll:true});
}
