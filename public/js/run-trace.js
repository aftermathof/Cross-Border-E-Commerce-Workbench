import { contextUsage } from './context-usage.js';
import { effortName } from './model-picker.js';

const toggle = document.querySelector('#run-toggle');
const panel = document.querySelector('#run-panel');
const close = panel.querySelector('#run-close');
const scope = panel.querySelector('#run-scope');
const state = panel.querySelector('#run-state');
const list = panel.querySelector('#run-list');
const notice = panel.querySelector('#run-notice');
const detail = panel.querySelector('#run-detail');
const detailBody = detail.querySelector('.run-detail-body');
const detailTitle = detail.querySelector('h2');
detail.querySelector('button').onclick = () => detail.close();
detail.onclick = event => { if (event.target === detail) detail.close(); };
detail.onclose = () => {
  if (!detail.open) detailBody.replaceChildren();
};
const capacity = node('details',null,'run-capacity');
capacity.hidden = true;
capacity.setAttribute('aria-label','全局并发调度');
const total = line('运行中','');
const waiting = node('span');
const meters = node('div',null,'capacity-meters');
const pools = [['Codex','Codex'],['Antigravity','Antigravity'],['render','图片生成']].map(([key,label])=>{
  const group = node('div');
  const value = node('strong');
  const bar = node('progress');
  bar.setAttribute('aria-label',label+'占用');
  group.append(node('span',label),value,bar);
  meters.append(group);
  return {key,value,bar,label};
});
const limitNote = node('small');
const heading = node('div',null,'run-line');
heading.append(total,waiting);
const capacityBody = node('div',null,'capacity-body');
capacityBody.append(heading,meters,limitNote);
capacity.append(node('summary','全局并发调度'),capacityBody);
notice.before(capacity);

function showCapacity(data) {
  capacity.hidden = !data;
  if (!data) return;
  total.lastElementChild.textContent = data.active+' / '+data.limit;
  waiting.textContent = '等待执行 '+data.waiting+' 项';
  const reduced = [];
  for (const {key,value,bar,label} of pools) {
    const {active,limit,max} = data[key];
    value.textContent = active+' / '+limit;
    bar.max = limit;
    bar.value = active;
    if (limit < max) reduced.push(label+' '+max+' → '+limit);
  }
  limitNote.hidden = !reduced.length;
  limitNote.textContent = reduced.length ? '限流降并发 · '+reduced.join('，')+'，成功后逐步恢复' : '';
}

const quota = node('details',null,'run-quota');
const balances = node('div');
quota.append(node('summary','账号剩余额度'),balances);
notice.before(quota);
let quotaTimer;
quota.ontoggle = () => {
  clearTimeout(quotaTimer);
  if (quota.open) refreshQuota(epoch);
};
const number = value => value == null ? '未提供' : value.toLocaleString('zh-CN');
const status = row => !row.ended ? '运行中' : row.error ? '失败' : '已完成';
const timestamp = new Intl.DateTimeFormat('zh-CN',{
  month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false
});
let rows = [];
let timer;
let epoch = 0;

function node(tag,text,cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function line(left,right) {
  const item = node('div',null,'run-line');
  item.append(node('span',left),node('span',right));
  return item;
}

function copyButton(text) {
  const button = node('button','复制');
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = '已复制';
    } catch {
      button.textContent = '请手动复制';
    }
    setTimeout(()=>button.textContent='复制',1800);
  };
  return button;
}

async function refreshQuota(current) {
  if (!balances.childElementCount) balances.textContent = '正在读取账号额度…';
  try {
    const response = await fetch('/api/v2/cli-usage');
    if (current !== epoch) return;
    if (response.status === 404) {
      balances.textContent = '重启工作台服务后可读取账号额度。';
      return;
    }
    if (!response.ok) throw Error();
    const data = await response.json();
    if (current !== epoch) return;
    balances.replaceChildren();
    for (const [name,buckets] of [['Antigravity · Gemini',data.gemini],['Codex',data.codex]]) {
      balances.append(node('strong',name));
      if (!buckets.length) balances.append(node('small','未读到额度，请检查 CLI 登录状态'));
      for (const bucket of buckets) {
        const period = ({weekly:'每周','5h':'5 小时'})[bucket.period] || bucket.period;
        const reset = bucket.reset ? ' · '+timestamp.format(bucket.reset)+' 重置' : '';
        balances.append(line(period+reset, bucket.remaining.toFixed(1)+'%'));
        const bar = node('progress');
        bar.setAttribute('aria-label',name+' '+period+'剩余额度');
        bar.max = 100;
        bar.value = bucket.remaining;
        balances.append(bar);
      }
    }
    balances.append(node('small','更新于 '+timestamp.format(data.at)));
  } catch {
    if (current === epoch) balances.textContent = '暂时无法读取账号额度。';
  }
  if (current === epoch && quota.open) quotaTimer = setTimeout(()=>refreshQuota(current),60000);
}

function context(row) {
  const box = node('div',null,'run-context');
  if (row.window && row.used != null) {
    const ratio = row.used / row.window;
    box.append(line(row.usedSource ? '上下文占用（估算）' : '上下文占用', (ratio * 100).toFixed(1)+'%'));
    const meter = node('progress');
    meter.setAttribute('aria-label','上下文占用');
    meter.max = row.window;
    meter.value = row.used;
    box.append(meter);
  }
  if (row.used != null && row.window) {
    box.append(line('上下文用量 / 上限',number(row.used)+' / '+number(row.window)));
    box.append(line('剩余空间',number(Math.max(0,row.window-row.used))+' Token'));
  } else {
    if (row.window) box.append(line('窗口上限',number(row.window)+' Token'));
    if (row.used != null) box.append(line('已用上下文',number(row.used)+' Token'));
    else box.append(node('small',!row.ended ? '等待首个用量回执' : '缺少当前步骤的上下文计数'));
  }
  const sources = [row.usedSource,row.windowSource].filter(Boolean);
  if (sources.length) box.append(node('small',sources.join(' · ')));
  if (row.input != null || row.outputTokens != null)
    box.append(line('输入 / 输出 Token', number(row.input)+' / '+number(row.outputTokens)));
  if (row.input && row.outputTokens != null) {
    const meter = node('progress',null,'run-ratio');
    meter.setAttribute('aria-label','输入占总输入输出 Token 的比例');
    meter.max = row.input + row.outputTokens;
    meter.value = row.input;
    box.append(meter,node('small','深蓝为输入，浅蓝为输出'));
  }
  if (row.cached != null) box.append(line('缓存输入 Token',number(row.cached)));
  if (row.thinking != null) box.append(line('推理 Token',number(row.thinking)));
  box.append(line('上下文压缩',row.compacted ? '已报告压缩事件' : 'CLI 未报告'),
    line('任务 '+row.job.slice(0,8)+' · 第 '+row.ordinal+' 次调用',row.taskState || '运行中'));
  if (row.revision != null) box.append(line('工作簿版本',String(row.revision)));
  return box;
}

async function showText(section,row,key) {
  const body = section.querySelector('div');
  if (body.dataset.loaded || !section.open) return;
  body.textContent = '正在读取…';
  try {
    const response = await fetch('/api/v2/runs/'+row.id);
    if (!response.ok) throw Error();
    const value = (await response.json())[key];
    body.replaceChildren();
    if (value) {
      body.append(copyButton(value),node('pre',value));
      body.dataset.loaded = 'true';
    } else body.textContent = 'CLI 未返回文本';
  } catch {
    body.textContent = '记录已过期或读取失败，重新展开可重试。';
  }
}

function disclosure(label,row,key) {
  const section = node('details',null,'run-text');
  section.append(node('summary',label),node('div'));
  section.ontoggle = () => showText(section,row,key);
  return section;
}

async function checkContext(card) {
  const row = rows.find(item=>item.id === card.dataset.id);
  if (!row?.ended || row.provider !== 'Antigravity' || !row.session || !row.usedSource && row.used != null ||
      !detail.open || card.dataset.checked) return;
  card.dataset.checked = 'true';
  try {
    const response = await fetch('/api/v2/runs/'+row.id+'/context');
    if (!response.ok || !card.isConnected) return;
    const snapshot = await response.json();
    if (snapshot.used == null || !card.isConnected) return;
    const latest = rows.find(item=>item.id === row.id);
    if (latest) {
      Object.assign(latest,snapshot,{usedSource:undefined});
      render();
    }
  } catch { /* Keep the step-based reading when the local session is unavailable. */ }
}

const compact = n => n < 1000 ? String(n) : +(n/1000).toFixed(1)+'k';

function duration(row) {
  const seconds = Math.max(0,(row.ended || Date.now())-row.started)/1000;
  if (seconds < 60) return seconds.toFixed(1)+' 秒';
  const minutes = Math.floor(seconds/60);
  return (minutes >= 60 ? Math.floor(minutes/60)+' 小时 ' : '')+minutes%60+' 分 '+Math.floor(seconds%60)+' 秒';
}

function updateCard(card,row) {
  const title = line(row.label,status(row));
  if (!row.ended) title.lastChild.prepend(node('i',null,'run-spinner'));
  const model = line(row.model || row.provider,'推理强度 · '+(effortName(row.effort) || '默认'));
  const known = row.used != null && row.window;
  const value = known
    ? (row.usedSource ? '≈ ' : '')+compact(row.used)+'/'+compact(row.window)+' ('+Math.round(row.used/row.window*100)+'%)'
    : row.used != null ? compact(row.used)+' 已用' : row.ended ? '暂无数据' : '等待读取';
  card.dataset.state = status(row);
  card.replaceChildren(title,model,line('上下文',value));
  if (known) {
    const bar = node('progress');
    bar.max = row.window;
    bar.value = row.used;
    bar.setAttribute('aria-label','上下文占用');
    card.append(bar);
  }
  const timing = line(timestamp.format(row.started)+' 开始', (row.ended ? '耗时 ' : '已运行 ')+duration(row));
  timing.classList.add('run-timing');
  card.append(timing);
}

function openDetail(id) {
  const row = rows.find(item=>item.id===id);
  if (!row) return;
  detailBody.dataset.id = id;
  delete detailBody.dataset.checked;
  detailBody.replaceChildren(node('div',null,'run-meta'),disclosure('完整提示词',row,'prompt'));
  detail.showModal();
  updateDetail(row);
  detailBody.scrollTop = 0;
}

function updateDetail(row) {
  const card = detailBody;
  detailTitle.textContent = row.label+' · '+status(row);
  const meta = card.querySelector('.run-meta');
  meta.replaceChildren(line('项目',row.project),
    line([row.provider,row.fallback ? '备用' : '',row.agent].filter(Boolean).join(' · '),
      timestamp.format(row.started)+' · '+duration(row)),
    line('模型',row.model),line('推理强度',effortName(row.effort) || '默认'),
    line('本次输入',number(row.chars)+' 字符 · '+row.images.length+' 张图片'),context(row));
  if (row.images.length) meta.append(node('small',row.images.join('、')));
  if (row.error) meta.append(node('p',row.error,'run-error'));
  if (row.taskError && row.taskError !== row.error) meta.append(node('p','任务失败 · '+row.taskError,'run-error'));
  if (row.session && !card.querySelector('.run-session')) {
    const session = node('div',null,'run-session');
    session.append(node('small','会话 ID · '+row.session),copyButton(row.session));
    meta.after(session);
  }
  if (row.children?.length) meta.append(node('small','生图子会话 · '+row.children.join('、')));
  if (row.ended && !card.querySelector('.run-reply')) {
    checkContext(card);
    const reply = disclosure('模型原始返回',row,'output');
    reply.classList.add('run-reply');
    card.append(reply);
  }
}

function render() {
  const matches = rows.filter(row => (!scope.value || row.project === scope.value) &&
    (!state.value || status(row) === state.value));
  notice.textContent = matches.length ? '' : rows.length ? '当前筛选下暂无调用' : '暂无运行记录。开始调研、生成文案或生图后，调用会显示在这里。';
  const existing = new Map(Array.from(list.children,card=>[card.dataset.id,card]));
  let before = null;
  for (const row of matches.slice().reverse()) {
    let card = existing.get(row.id);
    if (!card) {
      card = node('button',null,'run-card');
      card.dataset.id = row.id;
      card.setAttribute('aria-haspopup','dialog');
      card.onclick = () => openDetail(row.id);
      list.insertBefore(card,before);
    }
    before = card;
    existing.delete(row.id);
    const version = JSON.stringify(row);
    if (card.dataset.version !== version) {
      updateCard(card,row);
      card.dataset.version = version;
    } else if (!row.ended) {
      card.querySelector('.run-timing span:last-child').textContent = '已运行 '+duration(row);
    }
  }
  for (const card of existing.values()) card.remove();
  if (detail.open) {
    const selected = rows.find(row=>row.id===detailBody.dataset.id);
    if (selected) updateDetail(selected);
  }
}

function updateProjects(selected) {
  const projects = new Set(rows.map(row=>row.project));
  if (selected) projects.add(selected);
  const choices = ['',...projects];
  if (JSON.stringify(choices) !== JSON.stringify(Array.from(scope.options,o=>o.value)))
    scope.replaceChildren(...choices.map(id=>new Option(id || '全部项目',id)));
  scope.value = selected;
}

async function refresh(current) {
  try {
    const response = await fetch('/api/v2/runs');
    if (response.status === 404) {
      if (current === epoch) notice.textContent = '当前服务尚未加载运行记录。请重启工作台服务并刷新页面。';
      return;
    }
    if (!response.ok) throw Error();
    const data = await response.json();
    if (current !== epoch) return;
    showCapacity(JSON.parse(response.headers.get('X-Workbench-Concurrency') || 'null'));
    rows = data.map(contextUsage);
    updateProjects(scope.value);
    render();
  } catch {
    if (current === epoch) {
      showCapacity(null);
      notice.textContent = '暂时无法读取运行记录，正在重试。';
    }
  }
  if (current === epoch) timer = setTimeout(()=>refresh(current),2000);
}

function resetView() {
  showCapacity(null);
  detail.close();
  const project = location.hash.match(/^#(?:project|images)\/(.+)/);
  updateProjects(project ? decodeURIComponent(project[1]) : '');
  state.value = '';
  list.replaceChildren();
  panel.querySelector('#run-scroll').scrollTop = 0;
  render();
}

function setOpen(open, restoreFocus = true) {
  clearTimeout(timer);
  epoch++;
  if (!open) detail.close();
  panel.hidden = !open;
  toggle.setAttribute('aria-expanded',String(open));
  if (open) {
    resetView();
    notice.textContent = '正在读取运行记录…';
    close.focus({preventScroll:true});
    refresh(epoch);
  } else {
    capacity.open = false;
    quota.open = false;
    clearTimeout(quotaTimer);
    balances.replaceChildren();
    list.replaceChildren();
    rows = [];
    if (restoreFocus) toggle.focus({preventScroll:true});
  }
}

scope.onchange = state.onchange = render;
toggle.onclick = () => setOpen(panel.hidden);
close.onclick = () => setOpen(false);
document.addEventListener('click',event=>{
  if (panel.hidden || panel.contains(event.target) || toggle.contains(event.target)) return;
  setOpen(false,false);
},true);
window.addEventListener('hashchange',()=>{ if (!panel.hidden) resetView(); });
window.addEventListener('keydown',event=>{
  if (event.key === 'Escape' && !panel.hidden && !document.querySelector('dialog[open]')) setOpen(false);
});
