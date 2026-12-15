import { containsSellingAside, sellingCandidateChecked, sellingCopyText, sellingOptions } from './selling-selection.js';
import { awaitingSupplement, numberedSupplierQuestions, pendingSupplierReplies, supplierQuestionLabel, supplierReplies, supplementQuestions } from './supplement-questions.js';
import { confirmAction } from './confirmation-dialog.js';
import { translationListings, pendingFields } from './listing-translation.js';
import { confirmedKeywordFacts, keywordCandidateChecked, keywordRepresentatives, reviewedKeyword } from './keyword-number.js';
import { normalizeMarketingKeyword } from './keyword-marketing.js';
import { identifierTerms, keywordHasIdentifier } from './listing-identifiers.js';
import { renderCompetitors } from './competitor-panel.js';
import { clearImageDrafts, renderImageWorkbench } from './image-workbench.js';
import { archivePanel, confirmedOwnListing } from './case-panel.js';
import { archiveDisplayMessage, archiveStages } from './review-receipt.js';
import { jobLabel, stageLabels } from './job-labels.js';
import { desktopReminder, desktopRemindersEnabled, setupDesktopReminders } from './desktop-reminders.js';
import { renderProductSections, stepUpdatedAt } from './project-details.js';
import { newCategoryFields } from './category-fields.js';
import { createHistoryView } from './history-view.js';
import { clearProjectNavigation, projectNavigation, pinProjectAction } from './project-navigation.js';
const $ = (s) => document.querySelector(s);
const el = (tag, text) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
};
const content = $('#content'),
  status = $('#status'),
  heading = $('#heading'),
  actions = $('#actions');
const names = { keywords: '关键词', title: '标题', selling: '候选卖点', points: '五点描述', description: '详细描述' };
const sheetNames = { keywords: '关键词', title: '标题', selling: '卖点提取', points: '五点', description: '详细描述' };
const sourceNames = {
  library: '品类库检索',
  bluewhale: '蓝鲸选品',
  mercado: '美客多',
  amazon: 'Amazon 美国站',
  suggestions: '站内推荐词'
};
let book = null;
let screen = {};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const projectHash = id => '#project/' + encodeURIComponent(id);
const projectPath = id => 'projects/' + encodeURIComponent(id);
const taskKey = id => 'workbench.task.' + id;
const pendingDeletes = new Map();
const deleteNotices = new Map();
const submissions = new Map();
const reminderPrefix = 'workbench.reminder.';
const researchReminders = {
  create:'调研', collect:'调研', retry:'补采', skip:'调研', supply:'补充资料处理', translate:'竞品原文补译'
};
function savedTask(key) {
  const raw = sessionStorage.getItem(key);
  if (!raw) return {};
  try { return JSON.parse(raw); }
  catch { return { job: raw }; }
}
async function api(path, opts) {
  const r = await fetch('/api/v2/' + path, opts);
  if (r.status === 404 && /\/description\/(write|confirm)$/.test(path))
    throw Error('当前服务尚未加载新版详情流程。请先重启工作台服务并刷新页面，中文稿已在当前窗口保留。');
  let v;
  try {
    v = await r.json();
  } catch {
    throw Object.assign(Error('请求失败 ' + r.status), { status: r.status });
  }
  if (!r.ok) throw Object.assign(Error(v.error || '请求失败'), { status: r.status });
  return v;
}
const post = (path, data = {}) =>
  api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });

function finishJobReminder(result) {
  if (result.state === 'running') return;
  const key = reminderPrefix + result.id;
  const tracked = sessionStorage.getItem(key);
  if (!tracked) return;
  sessionStorage.removeItem(key);
  if (result.state !== 'done' || result.progress === '已暂停') return;
  const {label, project} = JSON.parse(tracked);
  const target = result.value?.id || project;
  desktopReminder(label + '已完成', result.value?.project?.name || target || '跨境电商工作台', {
    hash:target ? projectHash(target) : '#history'
  });
}

async function followJobReminder(job) {
  const key = reminderPrefix + job;
  while (sessionStorage.getItem(key)) {
    try {
      finishJobReminder(await api('jobs/' + job));
    } catch (error) {
      if (error.status && error.status < 500) sessionStorage.removeItem(key);
    }
    if (sessionStorage.getItem(key)) await wait(3000);
  }
}

function trackJobReminder(job, operation, stage, project, descriptionMode) {
  if (!job || !desktopRemindersEnabled()) return;
  const key = reminderPrefix + job;
  const stageAction = {confirm:'确认流程', write:descriptionMode === 'translate' ? '翻译' : stage === 'selling' ? '提取' : '生成'}[operation];
  const label = researchReminders[operation] || (stageLabels[stage] && stageAction && stageLabels[stage] + stageAction);
  if (!label || sessionStorage.getItem(key)) return;
  sessionStorage.setItem(key, JSON.stringify({label, project}));
  void followJobReminder(job);
}
function btn(parent, label, fn, primary = false) {
  const b = el('button', label);
  b.type = 'button';
  if (primary) b.className = 'primary';
  b.onclick = async () => {
    try {
      await fn();
    } catch (e) {
      setStatus(e.message, 'error');
    }
  };
  parent.append(b);
  return b;
}
function input(parent, label, type = 'text', value = '') {
  const l = el('label'),
    i = el(type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input');
  if (i.tagName === 'INPUT') i.type = type;
  i.value = value;
  l.className = 'field';
  l.append(el('span', label), i);
  parent.append(l);
  return i;
}
function select(parent, label, opts) {
  const s = input(parent, label, 'select');
  for (const [v, n] of opts) {
    const o = el('option', n);
    o.value = v;
    s.append(o);
  }
  return s;
}
function confirmationRow(parent) {
  const row = el('div');
  row.className = 'actions confirmation-actions';
  parent.append(row);
  return row;
}
function box(parent, title) {
  const s = el('section');
  s.className = 'panel';
  const h = el('div');
  h.className = 'panel-heading';
  h.append(el('h2', title));
  s.append(h);
  parent.append(s);
  return s;
}
function selectionHeader(panel, label, statusText) {
  panel.classList.add('selection-panel');
  const head = panel.querySelector('.panel-heading');
  const title = head.querySelector('h2');
  title.setAttribute('aria-label', title.textContent);
  title.textContent = label;
  const count = el('output');
  head.append(count);
  if (statusText) {
    const status = el('small', statusText);
    status.setAttribute('aria-hidden', 'true');
    head.append(status);
  }
  return (selected, total) => { count.textContent = '已选 ' + selected + ' / ' + total; };
}
function choiceText(button, title, detail) {
  const copy = el('span');
  copy.append(el('span', title));
  if (detail) copy.append(' ', el('small', detail));
  button.replaceChildren(copy);
}
function details(parent, title) {
  const d = el('details');
  d.className = 'detail';
  d.append(el('summary', title));
  parent.append(d);
  return d;
}
function text(parent, v) {
  parent.append(el('pre', v));
}
function copyButton(parent, label, value) {
  let resetTimer;
  const button = btn(parent, label, async () => {
    await navigator.clipboard.writeText(value);
    clearTimeout(resetTimer);
    button.textContent = '已复制';
    resetTimer = setTimeout(() => { button.textContent = label; }, 1500);
  });
  button.dataset.copy = '';
  return button;
}
function characterMeter(value, minimum, limit, label) {
  const count = [...value.normalize('NFC')].length;
  const meter = el('div');
  meter.className = 'meter';
  const progress = el('progress');
  progress.max = limit;
  progress.value = count;
  progress.setAttribute('aria-label', label);
  meter.append(progress, el('span', count + ' / ' + minimum + '–' + limit));
  return meter;
}
function renderDescriptionPoints(panel, row, locale) {
  // Use the current workbook text so Excel edits are reflected in the list and clipboard.
  const originals = (row.text || '').split(/\r\n?|\n/u);
  const translations = (row.zh || '').split(/\r\n?|\n/u);
  const list = el('ol');
  list.className = 'result-list description-points';
  for (let i = 0; i < Math.max(originals.length, translations.length); i++) {
    const original = originals[i] || '';
    const translation = translations[i] || '';
    if (!original.trim() && !translation.trim()) continue;
    const item = el('li');
    if (original.trim()) {
      const local = el('p', original);
      local.className = 'result-text';
      local.lang = locale;
      item.append(local);
    }
    if (translation.trim()) item.append(el('p', translation));
    if (original.trim()) {
      const controls = el('div');
      controls.className = 'point-copy-row';
      const number = list.children.length + 1;
      controls.append(characterMeter(original.replace(/\s+/gu, ' ').trim(), 80, 120, '第 ' + number + ' 条外语字符数'));
      copyButton(controls, '复制', original).setAttribute('aria-label', '复制第 ' + number + ' 条五点描述');
      item.append(controls);
    }
    list.append(item);
  }
  panel.append(list);
}
function openNew() {
  book = null;
  actions.replaceChildren();
  setHeader('新建产品项目', '', 0, 'new');
  status.textContent = '';
  content.replaceChildren();
  const f = el('form'),
    market = select(f, '目标市场', [
      ['br', '巴西'],
      ['mx', '墨西哥']
    ]),
    leaf = input(f, '末级类目'),
    categories = newCategoryFields(market, leaf),
    price = input(f, '价格', 'number'),
    facts = input(f, '产品资料（选填）', 'textarea'),
    file = input(f, '上传产品报告（选填）', 'file');
  market.selectedIndex = -1;
  leaf.id = 'new-category';
  leaf.autocomplete = 'off';
  leaf.parentElement.classList.add('category-field');
  market.parentElement.classList.add('new-market-field');
  price.parentElement.classList.add('new-price-field');
  file.accept = '.docx,.pdf,.txt,.md';
  price.step = '0.01';
  price.min = '0.01';
  f.noValidate = true;
  const requiredFields = [
    [market, 'market', '请选择目标市场。'],
    [categories.root.input, 'root-category', '请选择或输入首级类目。'],
    [leaf, 'category', '请填写末级类目。'],
    [price, 'price', '请填写价格。', '请输入大于零且最多两位小数的价格。']
  ].map(([field, name, missing, invalid]) => {
    field.required = true;
    const wrapper = field.closest('.field');
    const label = wrapper.firstElementChild;
    label.id = 'new-' + name + '-label';
    field.setAttribute('aria-labelledby', label.id);
    const error = el('small');
    error.className = 'field-error';
    error.id = 'new-' + name + '-error';
    const note = wrapper.querySelector('.category-note');
    field.setAttribute('aria-describedby', note ? error.id + ' ' + note.id : error.id);
    wrapper.append(error);
    const clear = () => {
      if (field.validity.valid) {
        error.textContent = '';
        field.removeAttribute('aria-invalid');
      }
    };
    field.addEventListener('input', clear);
    field.addEventListener('change', clear);
    return { field, error, missing, invalid };
  });
  const currency = el('span');
  currency.id = 'new-price-currency';
  currency.className = 'new-price-currency';
  price.after(currency);
  price.setAttribute('aria-describedby', price.getAttribute('aria-describedby') + ' ' + currency.id);
  market.addEventListener('change', () => {
    currency.textContent = { br: 'BRL', mx: 'MXN' }[market.value] || '';
  });
  const start = el('button', '开始调研');
  start.className = 'primary';
  f.className = 'form-grid';
  const footer = el('div');
  footer.className = 'full form-footer actions right-actions';
  footer.append(start);
  for (const field of [file, facts]) field.parentElement.classList.add('full');
  facts.className = 'tall';
  file.parentElement.append(el('small', '支持 DOCX、PDF、MD 和 TXT，最大 10 MB。'));
  f.replaceChildren(
    categories.root.field,
    leaf.parentElement,
    market.parentElement,
    price.parentElement,
    file.parentElement,
    facts.parentElement,
    footer
  );
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (start.disabled) return;
    const here = screen;
    categories.validate();
    let firstInvalid;
    for (const { field, error, missing, invalid } of requiredFields) {
      if (field.disabled || (field.validity.valid && field.value.trim())) continue;
      error.textContent = field.validity.customError ? field.validationMessage :
        field.validity.badInput || !field.validity.valid && !field.validity.valueMissing ? invalid : missing;
      field.setAttribute('aria-invalid', 'true');
      firstInvalid ??= field;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }
    try {
      const fd = new FormData();
      for (const [k, v] of Object.entries({
        market: market.value,
        rootCategory: categories.root.value,
        category: leaf.value.trim(),
        price: price.value,
        facts: facts.value
      }))
        fd.append(k, v);
      if (file.files[0]) fd.append('file', file.files[0]);
      start.disabled = true;
      status.textContent = '正在提交调研';
      const {job} = await api('projects', { method: 'POST', body: fd });
      trackJobReminder(job, 'create');
      if (screen === here) location.hash = '#history';
      else if (location.hash === '#history') await historyPage();
    } catch (err) {
      start.disabled = false;
      if (screen === here) setStatus(err.message, 'error');
      else notify(err.message);
    }
  };
  box(content, '填写产品信息').append(f);
}
const steps = ['产品信息', '调研与关键词', '生成标题', '候选卖点', '五点描述', '详细描述', '本品入库'];
let viewed = null;
function setHeader(title, subtitle, index, nav) {
  heading.textContent = title;
  const subtitleNode = $('#subtitle');
  subtitleNode.textContent = subtitle;
  subtitleNode.hidden = !subtitle;
  for (const link of document.querySelectorAll('.sidebar nav a')) {
    if (link.id === 'nav-' + nav) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const bar = $('#steps');
  bar.hidden = index < 0;
  bar.replaceChildren();
  steps.forEach((name, i) => {
    const li = el('li');
    const n = el('span', i < index ? '✓' : String(i + 1).padStart(2, '0'));
    n.className = 'step-no';
    li.append(n, name);
    if (i < index) li.className = 'done';
    if (i === index) li.setAttribute('aria-current', 'step');
    bar.append(li);
  });
}
function notify(message) {
  const notice = el('p', message);
  notice.setAttribute('role', 'alert');
  $('#notifications').append(notice);
  return notice;
}

// 同一位置通知也要能区分「进行中 / 成功 / 失败」，否则报错和进度长得一样
function setStatus(text, tone) {
  status.textContent = text;
  if (tone) status.dataset.tone = tone;
  else delete status.dataset.tone;
}

// Keep following accepted deletions across navigation and reloads.
const deletePrefix = 'workbench.trash.';
const deletionUpdates = new BroadcastChannel('workbench.project-deletions');
function refreshAfterDeletion(id, deleted) {
  if (deleted) clearImageDrafts(id);
  if (deleted && location.hash.startsWith('#images/') && decodeURIComponent(location.hash.slice(8)) === id)
    location.replace('#images');
  else if (location.hash === '#images' || location.hash === '#history') navigate();
}
deletionUpdates.onmessage = ({data}) => {
  if (data.job) {
    observeDeletion(data.id, () => ({job:data.job}));
    if (location.hash === '#images') navigate();
  } else if (!pendingDeletes.has(data.id)) {
    refreshAfterDeletion(data.id, data.deleted);
  }
};

async function imageProjects() {
  const projects = await api('projects');
  for (const p of projects) {
    if (p.action === 'trash') observeDeletion(p.id, () => ({job:p.job}));
  }
  return projects.filter(p => !p.creation && !pendingDeletes.has(p.id));
}
function observeDeletion(id, submit) {
  if (pendingDeletes.has(id)) return;
  deleteNotices.get(id)?.remove();
  deleteNotices.delete(id);
  pendingDeletes.set(id, true);
  async function follow() {
    const key = deletePrefix + id;
    let accepted = false;
    let deleted = false;
    try {
      const job = (await submit()).job;
      accepted = true;
      sessionStorage.setItem(key, job);
      for (;;) {
        let result;
        try {
          result = await api('jobs/' + job);
        } catch (err) {
          if (err.status === 404) {
            if ((await api('projects')).some(p => p.id === id))
              throw Error('项目仍在历史列表中，请重试。');
            deleted = true;
            return;
          }
          if (err.status && err.status < 500) throw err;
          await wait(2000);
          continue;
        }
        if (result.state === 'done') {
          deleted = true;
          return;
        }
        if (result.state === 'error') throw Error(result.error);
        await wait(650);
      }
    } catch (err) {
      deleteNotices.set(id, notify('「' + id + '」' + (accepted ? '未能确认移入回收站。' : '删除请求未确认。') + err.message));
    } finally {
      pendingDeletes.delete(id);
      sessionStorage.removeItem(key);
      deletionUpdates.postMessage({id, deleted});
      refreshAfterDeletion(id, deleted);
    }
  }
  void follow();
}
async function historyPage() {
  const here = screen;
  const read = Symbol();
  here.listRead = read;
  book = null;
  viewed = null;
  actions.replaceChildren();
  status.textContent = '';
  setHeader('历史项目', '查看已生成的文案，或继续未完成的项目。', -1, 'history');
  const items = await api('projects?includeCreations=1');
  if (screen !== here || here.listRead !== read || location.hash !== '#history') return;
  const view = here.historyView ??= createHistoryView(content, id => api(projectPath(id)));
  const gallery = view.gallery;
  gallery.replaceChildren();
  content.querySelector('[data-empty]')?.remove();
  function showEmpty(currentGallery) {
    view.update();
    if (!currentGallery.childElementCount && !content.querySelector('[data-empty]')) {
      // 空状态要给出下一步动作，不只是报告“没有”
      const empty = box(content, '暂无历史项目');
      empty.dataset.empty = '';
      const go = el('a', '新建项目');
      go.className = 'button primary';
      go.href = '#new';
      empty.append(go);
    }
  }
  for (const p of items) {
    if (p.action === 'trash') observeDeletion(p.id, () => ({job:p.job}));
    if (pendingDeletes.has(p.id)) continue;
    const card = el('article');
    card.className = 'history-card';
    if (p.creation) {
      card.append(el('h2', p.title), el('small', p.error || p.progress || '已提交，正在建立项目'));
      gallery.append(card);
      view.describe(card, p);
      continue;
    }
    const link = el('a');
    link.href = projectHash(p.id);
    const title = el('h2', p.id);
    title.className = 'break';
    link.append(title, el('small', p.archived ? (archiveStages[p.stage] || '本品')+'已入库 · 正在复盘' : p.job ? archiveDisplayMessage(p.progress || jobLabel(p.action, p.stage)) : new Date(p.updated).toLocaleString('zh-CN')));
    card.append(link);
    if (p.creationError) card.append(el('small', p.creationError));
    const trashId = 'trash-' + p.id;
    const getTrash = () => document.getElementById(trashId);
    const trash = btn(card, '', async () => {
      const confirmed = await confirmAction({action:'删除', question:'将含有生图工作表的项目 Excel 移入回收站？',
        subject:p.id, getOpener:getTrash});
      const current = getTrash();
      if (!confirmed || screen !== here || location.hash !== '#history' || !current || current.disabled || pendingDeletes.has(p.id)) return;
      const currentCard = current.closest('.history-card');
      const currentGallery = currentCard.parentElement;
      currentCard.remove();
      showEmpty(currentGallery);
      observeDeletion(p.id, async () => {
        const result = await api(projectPath(p.id), {method:'DELETE', keepalive:true});
        deletionUpdates.postMessage({id:p.id, job:result.job});
        return result;
      });
    });
    trash.id = trashId;
    trash.innerHTML = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>';
    trash.className = 'trash';
    trash.disabled = Boolean(p.job);
    trash.title = p.job ? '项目正在运行，请先暂停或等待完成' : '删除项目：' + p.id;
    trash.setAttribute('aria-label', '删除项目：' + p.id);
    gallery.append(card);
    view.describe(card, p);
  }
  showEmpty(gallery);
  if (items.some(p => p.job && p.action !== 'trash'))
    setTimeout(() => {
      if (screen === here && here.listRead === read && location.hash === '#history')
        historyPage().catch(err => notify(err.message));
    }, 2500);
}
async function route() {
  clearProjectNavigation();
  const here = screen = {};
  const hash = location.hash;
  viewed = null;
  book = null;
  actions.replaceChildren();
  content.replaceChildren();
  status.textContent = '';
  if (hash === '#history') return historyPage();
  if (hash === '#images' || hash.startsWith('#images/')) {
    setHeader('生图工作台', '', -1, 'images');
    return renderImageWorkbench({
      id: decodeURIComponent(hash.slice(8)), content, actions, status, api, post, listProjects:imageProjects,
      isCurrent: () => screen === here && location.hash === hash,
      setProjectName: name => setHeader(name, '生图工作台', -1, 'images')
    });
  }
  if (hash.startsWith('#project/')) {
    const id = decodeURIComponent(hash.slice(9));
    here.project = id;
    const entry = history.state;
    if (entry?.project === id && Number.isInteger(entry.step) && entry.step >= 0 && entry.step < steps.length)
      viewed = entry.step;
    setHeader(id, '', -1, 'history');
    status.textContent = '正在读取项目';
    const active = (await api('projects')).find(p => p.id === id);
    if (screen !== here) return;
    if (pendingDeletes.has(id) || active?.action === 'trash') {
      location.replace('#history');
      return;
    }
    if (!active) throw Error('找不到该项目，请返回历史项目。');
    const archives = (active.tasks || []).filter(task=>isArchive(task.action));
    for (const task of archives) void followArchive(here, task.action, task, Promise.resolve({job:task.id}));
    const submitting = submissions.get(taskKey(id));
    if (submitting) return runTask(() => submitting.promise, submitting.operation, {stage:submitting.stage}, null, true);
    const saved = savedTask(taskKey(id));
    const job = (archives.length && isArchive(active.action) ? null : active.job) || saved.job;
    const known = job === saved.job ? saved : {};
    if (job) return runTask(() => ({ job }), active.action || known.operation, {stage:active.stage || known.stage}, null, true);
    await readCurrent(id, here);
    if (screen !== here) return;
    status.textContent = '';
    render();
    if (book.externalDirty) await action('refresh');
    return;
  }
  openNew();
}
async function readCurrent(id, here) {
  const snapshot = await api(projectPath(id));
  if (screen === here && (!book || book.id!==snapshot.id || snapshot.revision >= book.revision)) book = snapshot;
}
function lockTaskControls(here) {
  const {disabled} = here.controls;
  for (const editor of content.querySelectorAll('.description-editor textarea:enabled, .description-editor .panel-heading > button:not([data-copy]):enabled')) {
    disabled.add(editor);
    editor.disabled = true;
  }
  for (const control of content.querySelectorAll('button:enabled')) {
    if (control.closest('.step-navigation,.competitor-panel,.case-choice,.own-archive-actions') ||
        control.hasAttribute('aria-pressed') || control.dataset.openWorkbook !== undefined ||
        control.dataset.copy !== undefined || control.dataset.archiveOwn) continue;
    if (!control.closest('.confirmation-actions,aside') && !/^(补采|重采|继续调研|补译|导入补充|移除此条|确认按新|保留原条件|重新分析)/u.test(control.textContent)) continue;
    disabled.add(control);
    control.disabled = true;
  }
}
async function runTask(submit, operation, data = {}, callback, resumed = false) {
  const here = screen;
  if (here.running) {
    status.textContent = '当前步骤正在保存或生成，完成后可以再次提交。';
    return false;
  }
  here.running = true;
  const owner = here.project;
  const key = taskKey(owner);
  const previousActions = [...actions.childNodes];
  const readOnly = ['cases', 'libraryList'].includes(operation);
  const disabled = new Set();
  const initialStep = viewed;
  const entryStep = history.state?.step;
  here.controls = operation === 'caseArchiveCompetitor' && !resumed ? null :
    { disabled, readOnly, browsing: !callback && Boolean(owner) };
  if (here.controls) lockTaskControls(here);
  const resumeNotice = content.querySelector('[data-resume-notice]');
  if (resumeNotice) resumeNotice.hidden = true;
  status.textContent = jobLabel(operation, data.stage, data.operation);
  actions.replaceChildren();
  let id, changed = false, paused = false, pauseButton;
  try {
    const promise = Promise.resolve(submit());
    if (!resumed) submissions.set(key, { promise, operation, stage:data.stage });
    try { id = (await promise).job; }
    finally { if (!resumed) submissions.delete(key); }
    if (!resumed) trackJobReminder(id, operation, data.stage, owner, data.descriptionMode);
    const saved = resumed ? savedTask(key) : {};
    const startStep = saved.job === id ? saved.startStep : entryStep;
    const resumedOnDifferentStep = resumed && Number.isInteger(initialStep) && Number.isInteger(startStep) && initialStep !== startStep;
    sessionStorage.setItem(key, JSON.stringify({ job: id, operation, stage: data.stage, startStep }));
    while (screen === here) {
      let result;
      try {
        result = await api('jobs/' + id);
      } catch (err) {
        if (screen !== here) return;
        if (err.status === 404) {
          sessionStorage.removeItem(key);
          here.controls = null;
          if (owner) {
            await readCurrent(owner, here);
            if (screen !== here) return;
            render();
            changed = true;
          }
          throw Error('任务记录已过期，请核对当前项目进度。');
        }
        if (err.status && err.status < 500) throw err;
        status.textContent = '正在重新连接，稍后会更新进度。';
        await wait(1500);
        continue;
      }
      finishJobReminder(result);
      if (screen !== here) return;
      operation = result.action || operation;
      const stage = result.stage || data.stage;
      if (result.state !== 'running') {
        here.researchPhase = '';
        here.controls = null;
        sessionStorage.removeItem(key);
        if (result.state === 'error') {
          if (owner && (resumed || ['retry','skip','collect','supply','translate','caseArchiveOwn','caseReviewOwn'].includes(operation) ||
              (operation === 'confirm' && ['keywords', 'title', 'selling', 'points'].includes(stage)))) {
            const previousRevision = book?.revision;
            await readCurrent(owner, here);
            if (screen !== here) return;
            if (resumed || operation !== 'caseArchiveOwn' || book.revision !== previousRevision || !confirmedOwnListing(book)) {
              render();
              changed = true;
            }
          }
          throw Error(result.archive ? (archiveStages[stage] || '本品')+'已入库。后续复盘未完成。' + result.error : result.error);
        }
        if (result.value?.sheets) {
          const target = result.value.id;
          if (resumed) await readCurrent(target, here);
          else if (!book || book.id!==target || result.value.revision>=book.revision) book = result.value;
          else await readCurrent(target,here);
          if (screen !== here) return;
          here.project = target;
          history.replaceState(null, '', projectHash(target));
          if (!resumedOnDifferentStep && viewed === initialStep) {
            if (operation === 'refresh') viewed = pendingExcelStep(book) ?? viewed;
            else if (operation === 'confirm') viewed = { keywords: 2, title: pendingExcelStep(book) ?? (book.stages.title?.titleOnlyRevision ? 2 : 3), selling: 4, points: 5, description: 6 }[stage];
            else if (operation === 'supply') viewed = 1;
            else if (['create', 'collect'].includes(operation)) viewed = null;
          }
          render();
          changed = true;
        } else {
          if (owner && (resumed || !['cases', 'libraryList', 'caseArchiveCompetitor'].includes(operation))) {
            await readCurrent(owner, here);
            if (screen !== here) return;
            if (resumed || operation !== 'caseRemove') {
              render();
              changed = true;
            }
          }
          if (callback) await callback(result.value);
        }
        if (screen === here) {
          if (operation === 'caseArchiveOwn') {
            const receipt = result.value;
            status.textContent = (archiveStages[stage] || '本品')+(receipt.duplicate ? '该版本已入库。' : receipt.updated ? '入库记录已更新。' : '已入库。');
          } else if (operation === 'caseReviewOwn') {
            status.textContent = result.value?.reviewFailures?.length ? '复盘仍有待处理的栏目，请查看原因。' : '复盘已完成。';
          } else {
            status.textContent = result.progress === '已暂停' ? '已暂停' : operation === 'refresh' ? '已读入 Excel 修改。' : '';
          }
        }
        return true;
      }
      const progress = archiveDisplayMessage(result.progress || jobLabel(operation, stage));
      const research = ['create','collect','retry','skip','supply','resumeSource','translate'].includes(operation);
      const phase = research && (/^正在比较竞品/.test(progress) ? 'comparison' : /^正在采集站内联想词/.test(progress) ? 'suggestions' :
        /^正在提取并核对/.test(progress) ? 'keywords' : '');
      const archived = operation === 'caseArchiveOwn' && result.archive;
      if (owner && (!book || (phase && phase !== here.researchPhase) || (archived && !here.controls.archived))) {
        status.textContent = progress;
        try {
          await readCurrent(owner, here);
        } catch (err) {
          if (screen !== here) return;
          if (err.status && err.status < 500) throw err;
          status.textContent = progress + ' · 正在重新读取项目';
          await wait(1500);
          continue;
        }
        if (screen !== here) return;
        if (phase) here.researchPhase = phase;
        if (archived) here.controls.archived = true;
        render();
      }
      if (archived) {
        changed = true;
        status.textContent = (archiveStages[stage] || '本品')+'已入库。后台正在复盘，可查看品类库或离开此页。';
      } else {
        status.textContent = paused ? '正在暂停，等待当前批次保存。' : progress;
      }
      if (!pauseButton && ['create', 'collect', 'retry', 'skip', 'supply'].includes(operation))
        pauseButton = btn(actions, '暂停采集', async () => {
          pauseButton.disabled = true;
          paused = true;
          status.textContent = '正在暂停，等待当前批次保存。';
          try { await post('jobs/' + id + '/pause'); }
          catch (err) { paused = false; pauseButton.disabled = false; throw err; }
        });
      await wait(650);
    }
  } catch (err) {
    const message=archiveDisplayMessage(err.message,true);
    if (screen === here) setStatus(message, 'error');
    else notify(message);
  } finally {
    here.running = false;
    here.researchPhase = '';
    here.controls = null;
    if (screen === here) {
      if (!changed) actions.replaceChildren(...previousActions);
      const note = content.querySelector('[data-resume-notice]');
      if (note) {
        note.hidden = false;
        const progress = content.querySelector('.collection-progress');
        if (progress) progress.open = true;
      }
      for (const control of disabled) control.disabled = false;
    }
  }
}
const isArchive = operation => ['caseArchiveOwn','caseArchiveCompetitor','caseReviewOwn'].includes(operation);

function syncArchiveControls(here) {
  for (const button of content.querySelectorAll('[data-archive-own]'))
    button.disabled = Boolean(here.archives?.has(button.dataset.archiveOwn));
}

async function followArchive(here, operation, data, submission, callback) {
  const owner = here.project;
  const key = operation+':'+(data.rowId || data.recordId || '')+':'+(data.stage || '');
  here.archives ??= new Set();
  here.archives.add(key);
  syncArchiveControls(here);
  const label = archiveStages[data.stage] || '本品';
  let archived = false;
  const refresh = async () => {
    await readCurrent(owner,here);
    if (screen!==here || history.state?.step!==6) return;
    const draft = document.getElementById('own-product-url')?.value;
    render();
    const restored = document.getElementById('own-product-url');
    if (restored && draft!==undefined) {
      restored.value = draft;
      restored.dispatchEvent(new Event('input'));
    }
  };
  try {
    const {job} = await submission;
    while (screen===here) {
      const result = await api('jobs/'+job);
      if (screen!==here) return;
      if (result.state==='running') {
        if (result.archive && !archived) {
          archived = true;
          await refresh();
          if (screen!==here) return;
          status.textContent = label+'已入库。后台正在复盘，可查看品类库或离开此页。';
        }
        await wait(650);
        continue;
      }
      if (result.state==='error') {
        if (result.archive || /项目.*更新|版本.*变更|请刷新/u.test(result.error)) await refresh();
        throw Error((result.archive ? label+'已入库。后续复盘未完成。' : '')+result.error);
      }
      if (callback) await callback(result.value);
      else await refresh();
      if (screen===here && operation!=='caseArchiveCompetitor')
        status.textContent = operation==='caseReviewOwn' ? (result.value?.reviewFailures?.length ? '复盘仍有待处理的栏目，请查看原因。' : '复盘已完成。') :
          label+(result.value?.duplicate ? '该版本已入库。' : result.value?.updated ? '入库记录已更新。' : '已入库。');
      return true;
    }
  } catch (error) {
    if (screen===here) setStatus(archiveDisplayMessage(error.message,true),'error');
    if (callback) throw error;
  } finally {
    here.archives.delete(key);
    if (screen===here) syncArchiveControls(here);
  }
}

function action(a, data = {}, cb) {
  if (!book) return;
  if (isArchive(a)) {
    if (!cb) status.textContent = jobLabel(a,data.stage,data.operation);
    return followArchive(screen,a,data,post(projectPath(book.id)+'/'+a,{expectedRevision:book.revision,...data}),cb);
  }
  const descriptionFlow = data.descriptionMode || (a === 'confirm' && data.generateDescription);
  return runTask(() => post(projectPath(book.id) + (descriptionFlow ? '/description/' : '/') + a, {
    expectedRevision: book.revision, ...data
  }), a, data, cb);
}
function caseChoice(parent, stage) {
  let selection;
  let loading = false, loaded = false;
  const picker = details(parent, '调整' + names[stage] + '参考案例');
  picker.classList.add('case-choice');
  const options = el('div');
  options.className = 'case-options';
  options.setAttribute('role','group');
  options.setAttribute('aria-label',names[stage] + '参考案例');
  picker.append(options);
  picker.addEventListener('toggle', async () => {
    if (!picker.open || loading || loaded) return;
    loading = true;
    options.setAttribute('aria-busy','true');
    options.replaceChildren(el('p','正在读取参考案例…'));
    try {
      const query = new URLSearchParams({stage,revision:book.revision});
      const result = await api(projectPath(book.id) + '/case-options?' + query);
      if (!picker.isConnected) return;
      options.replaceChildren();
      const selected = new Set(result.selectedIds);
      if (!result.cases.length) options.append(el('p','当前品类没有可用于此栏目的案例。'));
      for (const item of result.cases) {
        const label = el('label');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = selected.has(item.id);
        check.onchange = () => {
          if (check.checked) selected.add(item.id);
          else selected.delete(item.id);
          selection = [...selected];
        };
        label.append(check, el('span', item.title || item.productId || item.id));
        options.append(label);
      }
      loaded = true;
    } catch (err) {
      options.replaceChildren(el('p',err.message + ' 收起再展开可重试。'));
    } finally {
      loading = false;
      options.removeAttribute('aria-busy');
    }
  });
  return () => {
    if (picker.open && !loaded) throw Error(loading ? '参考案例正在读取，请稍候。' : '请重试读取参考案例，或收起后使用默认推荐。');
    return selection === undefined ? {} : {selectedIds:selection};
  };
}

function render() {
  const lastStep = document.querySelector('#steps [aria-current="step"]')?.dataset.step;
  renderProject();
  syncArchiveControls(screen);
  if (screen.controls) lockTaskControls(screen);
  pinProjectAction(content);
  if (lastStep !== document.querySelector('#steps [aria-current="step"]')?.dataset.step)
    window.scrollTo(0, 0);
}
function pendingExcelStep(book) {
  if (book.stages.title?.excelEdited) return 2;
  if (book.stages.points?.excelEdited) return 4;
  if (book.stages.description?.excelEdited) return 5;
}
function renderDescription(panel, body, row, state, priorConfirmed) {
  panel.classList.add('description-editor');
  const stage = 'description';
  const brazil = book.project.market.toLowerCase() === 'br';
  const language = brazil ? '巴西葡萄牙语' : '墨西哥西班牙语';
  const key = 'workbench.description.' + JSON.stringify([book.projectUid || book.id, book.project.batch, row?.version || state?.revision]);
  const saved = row?.zh || '';
  const editor = input(panel, '中文稿', 'textarea');
  editor.className = 'description-zh';
  editor.lang = 'zh-CN';
  editor.value = sessionStorage.getItem(key) ?? saved;
  editor.readOnly = !priorConfirmed;
  editor.placeholder = '在这里撰写或修改中文详细描述';
  const heading = panel.querySelector('h2');
  const originalTitle = heading.textContent;
  const restore = btn(panel.querySelector('.panel-heading'), '撤销修改', () => {
    editor.value = saved;
    update();
    editor.focus();
  });
  let feedback, translate, optimize, confirm, target;
  if (priorConfirmed) {
    feedback = input(panel, '继续优化', 'textarea');
    const feedbackKey = 'workbench.feedback.' + JSON.stringify([book.id,book.project.batch,stage,state?.revision]);
    feedback.value = sessionStorage.getItem(feedbackKey) || '';
    feedback.oninput = () => sessionStorage.setItem(feedbackKey, feedback.value);
    const cases = caseChoice(panel,stage);
    const actions = confirmationRow(panel);
    actions.classList.add('right-actions');
    optimize = btn(actions, row ? '优化详细描述' : '生成中文稿', async () => {
      const ok = await action('write', {stage, descriptionMode:'chinese', zh:editor.value.trim() ? editor.value : undefined,
        feedback:feedback.value, ...cases()});
      if (ok) {
        sessionStorage.removeItem(key);
        sessionStorage.removeItem(feedbackKey);
        content.querySelector('.description-zh')?.scrollIntoView({block:'center'});
      }
    }, !row);
  } else panel.append(el('p','请先确认五点描述。'));

  const result = el('section');
  result.className = 'description-translation';
  if (row?.text) {
    const head = el('div');
    head.className = 'panel-heading';
    head.append(el('h3', language));
    copyButton(head, '复制详细描述', row.text);
    const translated = el('pre', row.text);
    translated.lang = brazil ? 'pt-BR' : 'es-MX';
    result.append(head, translated);
    panel.append(result);
  }
  if (priorConfirmed && row) {
    const controls = confirmationRow(body);
    target = el('span', language);
    target.className = 'muted';
    controls.append(target);
    translate = btn(controls, '生成翻译', async () => {
      translate.textContent = '正在翻译…';
      const ok = await action('write', {stage, descriptionMode:'translate', zh:editor.value});
      translate.textContent = '生成翻译';
      if (ok) {
        sessionStorage.removeItem(key);
        content.querySelector('.description-translation')?.scrollIntoView({block:'start'});
      } else if (translate.isConnected && status.dataset.tone === 'error') {
        status.scrollIntoView({block:'start'});
      }
    }, true);
    confirm = btn(controls, state?.status === 'review' && !state.excelEdited ? '沿用并确认' : '确认详细描述',
      () => action('confirm', {stage, zh:saved}), true);
  }
  function update() {
    const changed = editor.value !== saved;
    const ready = Boolean(row?.text?.trim()) && !changed;
    if (changed) sessionStorage.setItem(key,editor.value);
    else sessionStorage.removeItem(key);
    restore.hidden = !changed || !priorConfirmed;
    result.hidden = !ready;
    heading.textContent = changed ? '详细描述 · 编辑中' : row && !ready && state?.status === 'draft'
      ? '详细描述 · 待翻译' : originalTitle;
    if (translate) {
      translate.hidden = target.hidden = ready;
      confirm.hidden = !ready;
      translate.disabled = optimize.disabled = !editor.value.trim();
    }
  }
  editor.oninput = update;
  update();
}
function renderProject() {
  const p = book.project;
  const projectId = book.id;
  const stageIndex = { keywords: 1, title: 2, selling: 3, points: 4, description: 5 };
  const sellingReady = book.stages.selling?.status === 'confirmed' || Boolean(book.stages.points);
  const listing = confirmedOwnListing(book);
  const rawCurrentStep = { keywords: 1, title: 2, selling: 3, points: 4, description: 5, complete: listing ? 6 : 5 }[p.flow] ?? 1;
  const currentStep = p.flow === 'points' && !sellingReady ? 3 : rawCurrentStep;
  const available = Math.max(
    currentStep,
    book.stages.title?.status === 'confirmed' ? 3 : 0,
    ...Object.keys(book.stages).map((k) => stageIndex[k] ?? 0)
  );
  const step = Math.min(viewed ?? pendingExcelStep(book) ?? currentStep, available);
  if (history.state?.project !== projectId || history.state?.step !== step)
    history.replaceState({...history.state, project:projectId, step}, '');
  const market = p.market.toUpperCase() === 'BR' ? '巴西' : '墨西哥';
  setHeader(p.name || book.id, market + '　/　' + (p.localName || p.categoryName) +
    '　·　' + p.currency + ' ' + p.price, step, 'history');
  if (!screen.controls) actions.replaceChildren();
  content.replaceChildren();
  projectNavigation({book, steps, step, available, canRender: Boolean(listing), select(index) {
    viewed = index;
    render();
  }});
  const layout = el('div');
  layout.className = 'layout';
  content.append(layout);
  const body = el('div');
  layout.append(body);
  const side = el('aside');
  side.className = 'panel side-panel';
  layout.append(side);
  side.append(el('h3', '项目资料'));
  const dl = el('dl');
  side.append(dl);
  for (const [key, val] of [
    ['目标市场', p.market.toUpperCase() === 'BR' ? '巴西' : '墨西哥'],
    ['产品类目', p.categoryName + ' · ' + p.categoryId],
    ['价格', p.price + ' ' + p.currency],
    ['本步更新时间', stepUpdatedAt(book.sheets['版本记录'] || [], step)]
  ])
    dl.append(el('dt', key), el('dd', val));
  const files = el('div');
  files.className = 'actions';
  side.append(files);
  function openFileButton(label, endpoint) {
    const button = btn(files, label, async () => {
      button.disabled = true;
      button.textContent = '正在打开…';
      try {
        const result = await post(projectPath(projectId) + '/' + endpoint);
        if (result.workbookError) status.textContent = 'Excel 入库状态尚未同步 · ' + archiveDisplayMessage(result.workbookError,true);
      } finally {
        button.disabled = false;
        button.textContent = label;
      }
    });
    button.dataset.openWorkbook = '';
  }
  openFileButton('打开本地 Excel', 'open-file');
  btn(files, '读入 Excel 修改', () => action('refresh'));
  openFileButton('打开品类资源库', 'open-case-library');
  if (step === 6) {
    archivePanel({book, listing, content:body, action, el, btn, box, confirmationRow});
    return;
  }
  if (step === 0) {
    const info = box(body, '产品信息');
    renderProductSections(info, p.name, book.sheets['本品资料'] || []);
  }
  if (book.pendingChanges) {
    const s = box(body, '采集条件已更改');
    text(s, JSON.stringify(book.pendingChanges, null, 2));
    const controls = confirmationRow(s);
    btn(controls, '保留原条件', () => action('external', { accept: false }));
    btn(controls, '确认按新条件继续', () => action('external', { accept: true }), true);
    return;
  }
  const rows = (s) => book.sheets[s] || [],
    cp = rows('采集进度').filter((r) => r.batch === p.batch && r.kind !== 'page' && r.source && r.source !== 'caseArchive');
  const panel = details(body, '采集进度');
  panel.classList.add('collection-progress');
  panel.hidden = step !== 1;
  if (step === 1) {
    renderCompetitors(body, {
      load:() => api(projectPath(projectId) + '/competitors', {cache:'no-store'}),
      archive:async data => {
        let receipt;
        await action('caseArchiveCompetitor',data,value => { receipt = value; });
        if (!receipt?.id) return false;
        return receipt;
      }
    });
  }
  const ongoingSupplement = p.flow !== 'complete' && cp.some(r=>r.supplement && r.status==='running');
  const reviewingResearch = cp.some(r=>r.supplement) && ['audit','missing','suggestions'].includes(p.flow);
  const resumable = !p.flow || ['collection','audit','missing','suggestions'].includes(p.flow);
  const needsResume = resumable && !screen.controls;
  if (p.paused || needsResume || ongoingSupplement || reviewingResearch) panel.open = true;
  const researchActions = el('div');
  if (step === 1) side.append(researchActions);
  if (p.paused) researchActions.append(el('p', '已暂停'));
  if (resumable && !p.paused) {
    const note = el('p', '调研尚未完成，当前没有任务运行。可从已保存的进度继续。');
    note.dataset.resumeNotice = '';
    note.hidden = !needsResume;
    researchActions.append(note);
  }
  if (reviewingResearch) researchActions.append(el('p',{
    audit:'补采资料已保存，接下来补译竞品原文并重新比较。',
    missing:'请核对补采后列出的本品资料缺项。',
    suggestions:'接下来核对补采后的市场关键词。'
  }[p.flow]));
  function progressRow(name, done) {
    panel.append(el('p', name + ' · ' + (done ? '已完成' : '未完成')));
  }
  function showSource(source) {
    const r = cp.find(row => row.id === p.batch + '-' + source) || cp.find(row => row.source === source && !row.kind);
    progressRow(sourceNames[source], r?.status === 'done');
    if (!r) return;
    if (['suggestions','keywordExtraction'].includes(p.flow) && r.status === 'done' && ['suggestions','mercado','bluewhale','library'].includes(r.source)) {
      btn(researchActions, '重新采集 ' + sourceNames[r.source], () => action('retry', {source:r.source,restart:true}));
    }
    if (p.flow !== 'complete' && ['failed', 'skipped'].includes(r.status)) {
      if (r.status === 'failed' && r.reason) {
        const reason = String(r.reason).split(/={3,}\s*logs\s*={3,}|\bCall log:/i, 1)[0].trim();
        if (reason) researchActions.append(el('p', sourceNames[source] + ' · ' + archiveDisplayMessage(reason,true)));
      }
      btn(researchActions, '补采 ' + (sourceNames[r.source] || r.source), () =>
        action('retry', { source: r.source })
      );
      if (r.status === 'failed' && r.page > 0)
        btn(researchActions, '从第一页重采此来源', () => action('retry', { source: r.source, restart: true }));
      if (r.status === 'failed')
        btn(researchActions, '用现有结果继续', () => action('skip', { source: r.source }));
    }
  }
  const collectionSources = ['library','bluewhale','mercado','amazon'];
  for (const source of collectionSources) showSource(source);
  const afterComparison = ['missing','suggestions','awaitingSupplement','keywordExtraction','keywords','title','selling','points','description','complete'].includes(p.flow);
  const keywordsReady = ['keywords','title','selling','points','description','complete'].includes(p.flow);
  const reviewsCollected = p.flow === 'audit' || afterComparison;
  const reviews = book.reviewProgress;
  progressRow('买家评论原文', reviewsCollected);
  progressRow('评论分析', reviewsCollected && (reviews?.total > 0 ? reviews.saved === reviews.total : afterComparison));
  progressRow('竞品参数与买家反馈对比', afterComparison);
  const questions = supplementQuestions(book);
  const waitingForSupplement = awaitingSupplement(book);
  const factsChecked = p.supplementConfirmedBatch === p.batch || book.stages.facts?.status === 'confirmed' ||
    !questions.some(row => row.confirmed === false) || (keywordsReady && !waitingForSupplement);
  progressRow('本品资料核对', afterComparison && factsChecked);
  showSource('suggestions');
  if (ongoingSupplement || ['collection', 'audit', 'missing', 'suggestions'].includes(p.flow) || !p.flow)
    btn(researchActions, '继续调研', () => action('collect'), true);
  if (step === 1 && p.flow !== 'complete') {
    const pending = Object.values(translationListings(book)).flat().reduce((n, row) => n + pendingFields(row).length,0);
    if (pending) {
      panel.open = true;
      text(researchActions, '有 ' + pending + ' 项竞品原文待翻译。');
      btn(researchActions, '补译竞品原文', () => action('translate'));
    }
    if (p.flow === 'suggestions') panel.open = true;
  }
  if (screen.progressOpen!==undefined) panel.open=screen.progressOpen;
  panel.querySelector('summary').addEventListener('click',()=>{ screen.progressOpen=!panel.open; });
  if (step === 1 && (waitingForSupplement || ((keywordsReady || ['missing','keywordExtraction'].includes(p.flow)) && questions.length))) {
    const s = box(body, '补充本品资料（可选）');
    s.classList.add('supplement-panel');
    const drafts = pendingSupplierReplies(book);
    const heading = s.querySelector('.panel-heading');
    const controls = el('div');
    controls.className = 'actions supplement-actions';
    heading.append(controls);
    const pending = [];
    for (const {number,row:r} of numberedSupplierQuestions(book)) {
      const question = supplierQuestionLabel({number,row:r});
      const draft = drafts[r.id];
      const savedAnswer = String(r.value ?? '').trim();
      if (!savedAnswer && !draft) pending.push(question);
      const group = el('div');
      group.className = 'supplement-question';
      group.append(el('p',question));
      s.append(group);
      if (draft || savedAnswer) {
        text(group,draft?.value ?? savedAnswer);
        if (draft) {
          group.append(el('small','待确认 · '+draft.file));
          btn(group,'移除此条导入回复',()=>action('discardSupplierReply',{questionId:r.id}));
        } else if (r.supplierSource?.file && r.supplierSource.value===savedAnswer) {
          group.append(el('small','已确认 · '+r.supplierSource.file));
        }
      }
    }
    if (pending.length) copyButton(controls,'复制待补问题',pending.join('\n\n'));
    if (questions.length) {
      const file = el('input');
      file.type = 'file';
      file.accept = '.docx,.xlsx,.txt';
      file.hidden = true;
      file.setAttribute('aria-label','供应商回复文件');
      controls.append(file);
      const picker = btn(controls,'导入补充内容',()=>file.click());
      picker.title = '上传 DOCX、XLSX 或 TXT 文件';
      file.onchange = () => {
        const selected = file.files[0];
        if (!selected) return;
        const form = new FormData();
        form.set('file',selected);
        form.set('expectedRevision',book.revision);
        file.value = '';
        return runTask(()=>api(projectPath(projectId)+'/import-supplier-replies',{method:'POST',body:form}),'importSupplierReplies');
      };
    } else {
      s.append(el('p','当前没有待补问题。'));
    }
    const receipt = supplierReplies(book);
    if (receipt) {
      const conflicts = numberedSupplierQuestions(book).filter(({row})=>receipt.conflicts?.includes(row.id)).map(({number})=>number);
      const reason = [conflicts.length && '第 '+conflicts.join('、')+' 题的回复有冲突，请核对后重新导入。',
        receipt.ambiguousNumbers?.length && '回复文件第 '+receipt.ambiguousNumbers.join('、')+' 题的新旧编号指向不同问题，请附上题干或参数名。',
        !receipt.matched && !conflicts.length && !receipt.ambiguousNumbers?.length && '可在文件中写明问题或对应参数后重新导入。'].filter(Boolean).join('');
      const note = el('p','《'+receipt.file+'》匹配到 '+receipt.matched+' 项回复。' + reason);
      note.className = 'supplement-receipt';
      s.append(note);
    }
    if (waitingForSupplement || keywordsReady || p.flow === 'missing') {
      const refreshKeywords = ['missing','keywords'].includes(p.flow) && book.stages.keywords?.status!=='confirmed';
      const label = waitingForSupplement ? '确认补充并提取关键词' : refreshKeywords ? '保存补充资料并更新关键词' : '保存补充资料';
      btn(confirmationRow(s),label,() => action('supply',{confirmSupplement:true}),true);
    }
  }
  for (const [stage, label] of Object.entries(names)) {
    if (step !== stageIndex[stage]) continue;
    const state = book.stages[stage],
      previous = { title: 'keywords', selling: 'title', points: 'selling', description: 'points' }[stage];
    const priorConfirmed = !previous || book.stages[previous]?.status === 'confirmed' ||
      (stage === 'points' && Boolean(state && !book.stages.selling));
    if (!state && !priorConfirmed) continue;
    if (stage === 'keywords' && (waitingForSupplement || !keywordsReady || !state || reviewingResearch)) {
      if (p.flow === 'keywordExtraction') {
        const extracting = box(body, screen.controls ? '关键词 · 提取中' : '关键词 · 待提取');
        if (!screen.controls) btn(confirmationRow(extracting),'继续提取关键词',() => action('supply'),true);
      } else {
        box(body,'关键词 · 先完成补充');
      }
      continue;
    }
    const statusText = { review: '待复核', confirmed: '已确认', draft: '待确认' }[state?.status];
    const s = box(body, statusText ? label + ' · ' + statusText : label);
    const row = rows(sheetNames[stage]).find((r) => r.id === 'current');
    if (stage === 'keywords') {
      const updateCount = selectionHeader(s, label, statusText);
      const identifiers = identifierTerms(book);
      const kw = rows(sheetNames[stage]).filter(r => r.batch === p.batch && !r.superseded && r.term && !keywordHasIdentifier(r,identifiers))
        .map(row => normalizeMarketingKeyword(reviewedKeyword(row)));
      const tags = el('ul');
      tags.className = 'tags title-keywords';
      tags.setAttribute('aria-label', '关键词');
      s.append(tags);
      const extra = input(s, '另外添加关键词');
      extra.spellcheck = false;
      extra.autocomplete = 'off';
      extra.setAttribute('autocorrect','off');
      extra.setAttribute('autocapitalize','none');
      const glosses = new Map(kw.map(r => [r.term, r.zh]));
      const byTerm = new Map(kw.map(row=>[row.term,row]));
      const draftKey = 'workbench.keywords.' + book.id;
      const saved = savedTask(draftKey);
      const basis = JSON.stringify([book.projectUid,state?.revision,kw.map(row=>[row.id,row.term,keywordCandidateChecked(row)])]);
      const draft = saved.batch===p.batch && (saved.basis ? saved.basis===basis : saved.revision===book.revision) ? saved : null;
      for (const term of draft?.added || []) if (!keywordHasIdentifier({term},identifiers)) glosses.set(term,'');
      extra.value = draft?.input || '';
      let chosen = new Set((draft?.chosen || kw.filter(keywordCandidateChecked).map(row=>row.term)).filter(term=>glosses.has(term)));
      const keepDraft = () => sessionStorage.setItem(draftKey,JSON.stringify({basis,batch:p.batch,
        chosen:[...chosen],added:[...glosses.keys()].filter(term=>!byTerm.has(term)),input:extra.value}));
      extra.addEventListener('input',()=>{ extra.setCustomValidity(''); keepDraft(); });
      if (kw.length) {
        const note = el('small','勾选其余候选词即表示你已核实，可随时取消选择。');
        note.className = 'keyword-note';
        tags.after(note);
      }
      function showTerms() {
        const forms = keywordRepresentatives([...glosses.keys()], p.market);
        chosen = new Set([...chosen].map(term => forms.get(term)));
        tags.replaceChildren();
        const reviewGroup = term => {
          const row = byTerm.get(term);
          return row?.userVerification || ['待核实','不适用'].includes(row?.fit) ? 1 : 0;
        };
        const ordered = [...new Set(forms.values())].sort((a,b)=>reviewGroup(a)-reviewGroup(b));
        for (const term of ordered) {
          const item = el('li');
          const record = byTerm.get(term);
          const chip = btn(item, '', () => {
            if (chosen.has(term)) chosen.delete(term);
            else chosen.add(term);
            keepDraft();
            chip.setAttribute('aria-pressed', String(chosen.has(term)));
            updateCount(chosen.size, ordered.length);
          });
          const gloss = glosses.get(term);
          choiceText(chip, term, gloss);
          const name = [term, gloss].filter(Boolean).join('，');
          if (record?.fit === '不适用') {
            chosen.delete(term);
            chip.disabled = true;
            chip.firstChild.append(el('small', ' · ' + record.fit));
            chip.title = record.reason || record.fit;
          }
          chip.setAttribute('aria-label', chip.disabled ? name + ' · ' + record.fit : name);
          chip.setAttribute('aria-pressed', String(chosen.has(term)));
          tags.append(item);
        }
        updateCount(chosen.size, ordered.length);
      }
      function addExtra() {
        const term = extra.value.trim();
        if (!term) return true;
        if (keywordHasIdentifier({term},identifiers)) {
          extra.setCustomValidity('关键词不能包含品牌或型号。');
          extra.reportValidity();
          return false;
        }
        if (!glosses.has(term)) glosses.set(term, '');
        chosen.add(term);
        extra.value = '';
        showTerms();
        keepDraft();
        return true;
      }
      extra.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          addExtra();
        }
      });
      showTerms();
      const keywordSelection = () => ({
        stage, terms:[...chosen], verifiedTerms:[...chosen].filter(term => byTerm.get(term)?.fit === '待核实')
      });
      const titleCases = caseChoice(s,'title');
      const needsTitle = !rows(sheetNames.title).some(r => r.id === 'current' && r.text);
      const controls = confirmationRow(s);
      btn(controls,'重新分析并勾选可用词',()=>action('supply',{reanalyzeKeywords:true}));
      if (state?.reviewRefs?.includes('定稿前补采') && !needsTitle)
        btn(controls, '确认关键词并沿用已有标题', () => {
          if (!addExtra()) return;
          return action('confirm', keywordSelection());
        },true);
      btn(
        controls,
        needsTitle ? '确认关键词并生成标题' : '确认关键词并重新生成标题',
        () => {
          if (!addExtra()) return;
          return action('confirm', { ...keywordSelection(), generateTitle: true, ...titleCases() });
        },
        true
      );
      continue;
    }
    if (stage === 'selling') {
      if (!priorConfirmed) {
        s.append(el('p', '请先确认' + names[previous] + '。'));
        continue;
      }
      const storedSelling = rows(sheetNames.selling).filter(r => !r.superseded && (!r.batch || r.batch === p.batch));
      const updateCount = selectionHeader(s, label, statusText);
      const allSelling = sellingOptions(storedSelling,[...rows('本品资料'), ...confirmedKeywordFacts(book)])
        .sort((a, b) => (Number(a.rank) || Infinity) - (Number(b.rank) || Infinity));
      if (!allSelling.length) s.append(el('p', p.sellingContext ? '现有资料还没有可采用的卖点，可在第二步补充本品资料。' : '尚未提取本批候选卖点。'));
      const tags = el('ul');
      tags.className = 'tags title-keywords selling-candidates';
      const pending = el('ul');
      pending.className = tags.className;
      tags.setAttribute('aria-label','已勾选卖点');
      pending.setAttribute('aria-label','未勾选卖点');
      s.append(tags,pending);
      const extra = input(s, '另外添加卖点');
      extra.maxLength = 1000;
      const draftKey='workbench.selling.'+book.id;
      const saved=savedTask(draftKey);
      const basis = JSON.stringify([book.projectUid,state?.revision,allSelling.map(row=>[row.id,row.point,sellingCandidateChecked(row)])]);
      const draft = saved.batch===p.batch && (saved.basis ? saved.basis===basis : saved.revision===book.revision) ? saved : null;
      const added = new Map((draft?.added || []).filter(([,row]) => !containsSellingAside(row.point)));
      extra.value=draft?.input || '';
      const chosen = new Set(draft?.chosen || allSelling.filter(sellingCandidateChecked).map(r => r.id));
      const pointKey = value => value.trim().normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
      const keepDraft=()=>sessionStorage.setItem(draftKey,JSON.stringify({basis,batch:p.batch,
        chosen:[...chosen],added:[...added],input:extra.value}));
      extra.addEventListener('input',()=>{ extra.setCustomValidity(''); keepDraft(); });
      function showCandidates(focusId) {
        tags.replaceChildren();
        pending.replaceChildren();
        let focusedChip;
        for (const candidate of [...allSelling, ...added.values()]) {
          const item = el('li');
          const label = sellingCopyText(candidate.point);
          const chip = btn(item, '', () => {
            if (chosen.has(candidate.id)) chosen.delete(candidate.id);
            else chosen.add(candidate.id);
            keepDraft();
            showCandidates(candidate.id);
          });
          const benefit = sellingCopyText(candidate.benefit);
          const feature = sellingCopyText(candidate.feature);
          const summary = [benefit, feature].find(text => text && text !== label);
          const source = candidate.manual || added.has(pointKey(candidate.point)) ? '手动添加' : '来自本品资料';
          if (summary && summary.length < label.length) choiceText(chip, summary, label);
          else choiceText(chip, label, summary || candidate.decisionStage || source);
          chip.setAttribute('aria-pressed', String(chosen.has(candidate.id)));
          const tip = [
            candidate.decisionStage && '决策环节：' + candidate.decisionStage,
            candidate.feature && '解决方案：' + sellingCopyText(candidate.feature),
            candidate.proof && '本品证据：' + (candidate.factQuotes?.map(q=>[q.supplierQuestion,q.quote].filter(Boolean).join(' ')).join('\n') || candidate.proof)
          ].filter(Boolean).join('\n');
          if (tip) chip.title = tip;
          (chosen.has(candidate.id) ? tags : pending).append(item);
          if (candidate.id===focusId) focusedChip=chip;
        }
        tags.hidden = !tags.childElementCount;
        pending.hidden = !pending.childElementCount;
        updateCount(tags.childElementCount, tags.childElementCount + pending.childElementCount);
        focusedChip?.focus({preventScroll:true});
      }
      function addExtra() {
        const point = extra.value.trim();
        if (!point) return true;
        if (containsSellingAside(point)) {
          extra.setCustomValidity('请直接写产品功能或使用效果，去掉括号和购前提醒。');
          extra.reportValidity();
          return false;
        }
        const key = pointKey(point);
        let candidate = allSelling.find(row => pointKey(row.point) === key) || added.get(key);
        if (!candidate) {
          candidate = { id:'draft/'+key, point };
          added.set(key, candidate);
        }
        chosen.add(candidate.id);
        extra.value = '';
        keepDraft();
        showCandidates();
        return true;
      }
      extra.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          addExtra();
        }
      });
      showCandidates();
      if (!allSelling.length || storedSelling.some(r => !r.retired && [r.point,r.feature,r.benefit].some(containsSellingAside)))
        btn(confirmationRow(s), '提取候选卖点', () => action('write', { stage: 'selling' }), true);
      const pointCases = caseChoice(s,'points');
      const needsPoints = !rows(sheetNames.points).some(r => r.id === 'current' && r.text);
      const controls = confirmationRow(s);
      const confirmCandidates = generatePoints => {
        if (!addExtra()) return;
        return action('confirm', {
          stage, candidateIds: allSelling.filter(row => chosen.has(row.id)).map(row => row.id),
          additionalPoints: [...added.values()].filter(row => chosen.has(row.id)).map(row => row.point),
          generatePoints, ...(generatePoints ? pointCases() : {})
        });
      };
      if (state?.reviewRefs?.includes('定稿前补采') && !needsPoints)
        btn(controls,'确认候选卖点并沿用已有五点',()=>confirmCandidates(false),true);
      btn(
        controls,
        needsPoints ? '确认候选卖点并生成五点描述' : '确认候选卖点并重新生成五点描述',
        () => confirmCandidates(true),
        true
      );
      continue;
    }
    if (stage === 'description') {
      renderDescription(s, body, row, state, priorConfirmed);
      continue;
    }
    if (row) {
      s.classList.add(stage === 'title' ? 'title-review' : 'copy-review');
      if (stage === 'points') {
        renderDescriptionPoints(s, row, p.market.toUpperCase() === 'BR' ? 'pt-BR' : 'es-MX');
      } else {
        text(s, row.text);
        if (stage === 'title' && row.text)
          s.append(characterMeter(row.text.replace(/\s+/gu, ' ').trim(), 170, 200, '外语标题字符数'));
        text(s, row.zh);
      }
      copyButton(s.querySelector('.panel-heading'), '复制' + label, row.text);
    }
    if (!priorConfirmed) {
      s.append(el('p', '请先确认' + names[previous] + '。'));
      continue;
    }
    const fb = input(s, '继续优化', 'textarea');
    const feedbackKey = 'workbench.feedback.'+JSON.stringify([book.id,p.batch,stage,state?.revision]);
    fb.value = sessionStorage.getItem(feedbackKey) || '';
    fb.oninput = () => sessionStorage.setItem(feedbackKey,fb.value);
    const writeCases = caseChoice(s,stage);
    const writeActions = confirmationRow(s);
    writeActions.classList.add('right-actions');
    btn(
      writeActions,
      row?.text ? '优化' + label : '生成' + label,
      () => action('write', { stage, feedback: fb.value, ...writeCases() }),
      !row?.text
    );
    if (row) {
      if (stage === 'points') {
        const reuse = state?.status === 'review' && !state.excelEdited;
        const descriptionCases = reuse ? undefined : caseChoice(s,'description');
        const needsDesc = !rows(sheetNames.description).some(r => r.id === 'current' && (r.text || r.zh));
        const confirmLabel = reuse
          ? '沿用并确认'
          : needsDesc ? '确认五点描述并生成详细描述' : '确认五点描述并重新生成详细描述';
        btn(
          confirmationRow(s),
          confirmLabel,
          () => action('confirm', reuse ? { stage } : { stage, generateDescription: true, ...descriptionCases() }),
          true
        );
      } else {
        const firstTitle = stage === 'title' && !state?.titleOnlyRevision &&
          !book.stages.selling && !book.stages.points;
        btn(
          confirmationRow(body),
          state?.status === 'review' && !state.excelEdited ? '沿用并确认' :
            firstTitle ? '确认标题并提取卖点' : '确认' + label,
          () => action('confirm', { stage }),
          true
        );
      }
    }
  }
}
for (const key of Object.keys(sessionStorage).filter(key => key.startsWith(deletePrefix))) {
  const job = sessionStorage.getItem(key);
  observeDeletion(key.slice(deletePrefix.length), () => ({ job }));
}
setupDesktopReminders($('#tb-desktop-reminders'), notify);
for (const key of Object.keys(sessionStorage).filter(key => key.startsWith(reminderPrefix))) {
  void followJobReminder(key.slice(reminderPrefix.length));
}
function navigate() {
  const navigation = route();
  const here = screen;
  navigation.catch(e => { if (here === screen) setStatus(e.message, 'error'); });
}
window.addEventListener('hashchange', navigate);
navigate();
