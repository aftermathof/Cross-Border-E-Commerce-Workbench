import { sellingCandidateChecked } from './selling-selection.js';
import { supplementQuestions } from './supplement-questions.js';
import { confirmAction } from './confirmation-dialog.js';
import { translationListings, pendingFields } from './listing-translation.js';
import { keywordRepresentatives } from './keyword-number.js';
import { renderCompetitors } from './competitor-panel.js';
import { archivePanel, confirmedOwnListing } from './case-panel.js';
import { jobLabel } from './job-labels.js';
import { renderProductSections, stepUpdatedAt } from './project-details.js';
import { newCategoryFields } from './category-fields.js';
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
function savedTask(key) {
  const raw = sessionStorage.getItem(key);
  if (!raw) return {};
  try { return JSON.parse(raw); }
  catch { return { job: raw }; }
}
async function api(path, opts) {
  const r = await fetch('/api/v2/' + path, opts);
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
function btn(parent, label, fn, primary = false) {
  const b = el('button', label);
  b.type = 'button';
  if (primary) b.className = 'primary';
  b.onclick = async () => {
    try {
      await fn();
    } catch (e) {
      status.textContent = e.message;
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
function characterMeter(value, limit, label) {
  const count = [...value.normalize('NFC')].length;
  const meter = el('div');
  meter.className = 'meter';
  const progress = el('progress');
  progress.max = limit;
  progress.value = count;
  progress.setAttribute('aria-label', label);
  meter.append(progress, el('span', count + ' / ' + limit));
  return meter;
}
function sellingCandidateLabel(candidate) {
  const point = candidate.point.trim();
  const benefit = candidate.benefit?.trim();
  const pending = candidate.status === '待核实' || point.startsWith('待核实');
  if (pending && candidate.questionForPoint === point && candidate.confirmationQuestion) return candidate.confirmationQuestion;
  if (pending && /(?:是否|能否|可否).+[？?]$/u.test(point)) return point;
  let label = point;
  if (benefit && benefit !== point) {
    if (pending) {
      const sentence = point.replace(/[，,；;：:、]+$/u,'');
      label = sentence + (/[。！？.!?…]$/u.test(sentence) ? '' : '。') + '\n' + benefit;
    } else {
      label += (/[。，！？；：、,.!?;:…][”’」』）)]*$/u.test(point) ? '' : '，') + benefit;
    }
  }
  label = label.replace(/([。！？])[，,]+/gu,'$1');
  return pending ? label.replace(/([。！？])\s*(?=核实后)/gu,'$1\n').replace(/[，,；;]\s*(?=核实后)/gu,'。\n') : label;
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
      controls.append(characterMeter(original, row.points?.[i]?.limit ?? 120, '第 ' + number + ' 条外语字符数'));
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
      await api('projects', { method: 'POST', body: fd });
      if (screen === here) location.hash = '#history';
      else if (location.hash === '#history') await historyPage();
    } catch (err) {
      start.disabled = false;
      if (screen === here) status.textContent = err.message;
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
  $('#notifications').append(notice);
  return notice;
}

// Keep following accepted deletions across navigation and reloads.
const deletePrefix = 'workbench.trash.';
function observeDeletion(id, submit) {
  if (pendingDeletes.has(id)) return;
  deleteNotices.get(id)?.remove();
  deleteNotices.delete(id);
  pendingDeletes.set(id, true);
  async function follow() {
    const key = deletePrefix + id;
    let accepted = false;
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
            return;
          }
          if (err.status && err.status < 500) throw err;
          await wait(2000);
          continue;
        }
        if (result.state === 'done') return;
        if (result.state === 'error') throw Error(result.error);
        await wait(650);
      }
    } catch (err) {
      deleteNotices.set(id, notify('「' + id + '」' + (accepted ? '未能确认移入回收站。' : '删除请求未确认。') + err.message));
    } finally {
      pendingDeletes.delete(id);
      sessionStorage.removeItem(key);
      if (location.hash === '#history') historyPage().catch(err => notify(err.message));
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
  if (!content.querySelector('.gallery') && !content.querySelector('[data-empty]')) content.replaceChildren();
  actions.replaceChildren();
  status.textContent = '';
  setHeader('历史项目', '查看已生成的文案，或继续未完成的项目。', -1, 'history');
  const add = el('a', '新建项目');
  add.className = 'button primary';
  add.href = '#new';
  actions.append(add);
  const items = await api('projects?includeCreations=1');
  if (screen !== here || here.listRead !== read || location.hash !== '#history') return;
  content.replaceChildren();
  const gallery = el('div');
  gallery.className = 'gallery';
  content.append(gallery);
  function showEmpty(currentGallery) {
    if (!currentGallery.childElementCount && !content.querySelector('[data-empty]'))
      box(content, '暂无历史项目').dataset.empty = '';
  }
  for (const p of items) {
    if (p.action === 'trash') observeDeletion(p.id, () => ({job:p.job}));
    if (pendingDeletes.has(p.id)) continue;
    const card = el('article');
    card.className = 'history-card';
    if (p.creation) {
      card.append(el('h2', p.title), el('small', p.error || p.progress || '已提交，正在建立项目'));
      gallery.append(card);
      continue;
    }
    const link = el('a');
    link.href = projectHash(p.id);
    const title = el('h2', p.id);
    title.className = 'break';
    link.append(title, el('small', p.archived ? '本品已入库 · 正在复盘' : p.job ? (p.progress || jobLabel(p.action, p.stage)) : new Date(p.updated).toLocaleString('zh-CN')));
    card.append(link);
    if (p.creationError) card.append(el('small', p.creationError));
    const trashId = 'trash-' + p.id;
    const getTrash = () => document.getElementById(trashId);
    const trash = btn(card, '🗑', async () => {
      const confirmed = await confirmAction({action:'删除', question:'将这个项目及其 Excel 和项目文件移入回收站？',
        subject:p.id, getOpener:getTrash});
      const current = getTrash();
      if (!confirmed || screen !== here || location.hash !== '#history' || !current || current.disabled || pendingDeletes.has(p.id)) return;
      const currentCard = current.closest('.history-card');
      const currentGallery = currentCard.parentElement;
      currentCard.remove();
      showEmpty(currentGallery);
      observeDeletion(p.id, () => api(projectPath(p.id), { method: 'DELETE', keepalive: true }));
    });
    trash.id = trashId;
    trash.className = 'trash';
    trash.disabled = Boolean(p.job);
    trash.title = p.job ? '项目正在运行，请先暂停或等待完成' : '删除项目：' + p.id;
    trash.setAttribute('aria-label', '删除项目：' + p.id);
    gallery.append(card);
  }
  showEmpty(gallery);
  if (items.some(p => p.job && p.action !== 'trash'))
    setTimeout(() => {
      if (screen === here && here.listRead === read && location.hash === '#history')
        historyPage().catch(err => notify(err.message));
    }, 2500);
}
async function route() {
  const here = screen = {};
  const hash = location.hash;
  viewed = null;
  book = null;
  actions.replaceChildren();
  content.replaceChildren();
  status.textContent = '';
  if (hash === '#history') return historyPage();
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
    const submitting = submissions.get(taskKey(id));
    if (submitting) return runTask(() => submitting.promise, submitting.operation, {stage:submitting.stage}, null, true);
    const saved = savedTask(taskKey(id));
    const job = active.job || saved.job;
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
  if (screen === here) book = snapshot;
}
function lockTaskControls(here) {
  const { disabled, browsing, readOnly } = here.controls;
  const selector = readOnly ? 'button:enabled' : 'button:enabled, input:enabled, textarea:enabled, select:enabled';
  for (const control of content.querySelectorAll(selector)) {
    if (browsing && control.closest('.step-navigation')) continue;
    if (here.controls.archived && control.dataset.openWorkbook !== undefined) continue;
    if (control.dataset.copy !== undefined) continue;
    disabled.add(control);
    control.disabled = true;
  }
}
async function runTask(submit, operation, data = {}, callback, resumed = false) {
  const here = screen;
  if (here.running) return false;
  here.running = true;
  const owner = here.project;
  const key = taskKey(owner);
  const previousActions = [...actions.childNodes];
  const categoryActions = ['ruleList', 'ruleReview'];
  const readOnly = ['cases', 'libraryList', 'ruleList'].includes(operation);
  const disabled = new Set();
  const initialStep = viewed;
  const entryStep = history.state?.step;
  here.controls = operation === 'caseArchiveCompetitor' && !resumed ? null :
    { disabled, readOnly, browsing: !callback && Boolean(owner) };
  if (here.controls) lockTaskControls(here);
  const resumeNotice = content.querySelector('[data-resume-notice]');
  if (resumeNotice) resumeNotice.hidden = true;
  status.textContent = jobLabel(operation, data.stage);
  actions.replaceChildren();
  let id, changed = false, paused = false, pauseButton;
  try {
    const promise = Promise.resolve(submit());
    if (!resumed) submissions.set(key, { promise, operation, stage:data.stage });
    try { id = (await promise).job; }
    finally { if (!resumed) submissions.delete(key); }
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
      if (screen !== here) return;
      operation = result.action || operation;
      const stage = result.stage || data.stage;
      if (result.state !== 'running') {
        here.researchPhase = '';
        here.researchMessage = '';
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
          throw Error(result.archive ? '本品已入库。后续复盘未完成。' + result.error : result.error);
        }
        if (result.value?.sheets) {
          const target = result.value.id;
          if (resumed) await readCurrent(target, here);
          else book = result.value;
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
          if (owner && (resumed || !['cases', 'libraryList', 'caseArchiveCompetitor', ...categoryActions].includes(operation))) {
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
            status.textContent = receipt.duplicate ? '该版本已入库。' : receipt.updated ? '本品入库记录已更新。' : '本品已入库。';
          } else if (operation === 'caseReviewOwn') {
            status.textContent = result.value?.reviewFailures?.length ? '复盘仍有待处理的栏目，请查看原因。' : '复盘已完成。';
          } else {
            status.textContent = result.progress === '已暂停' ? '已暂停' : operation === 'refresh' ? '已读入 Excel 修改。' : '';
          }
        }
        return true;
      }
      const progress = result.progress || jobLabel(operation, stage);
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
      if (research) {
        here.researchMessage = progress;
        const live = content.querySelector('[data-research-progress]');
        if (live) { live.textContent = progress; live.hidden = false; }
      }
      if (archived) {
        changed = true;
        status.textContent = '本品已入库。后台正在复盘，可查看品类库或离开此页。';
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
    if (screen === here) status.textContent = err.message;
    else notify(err.message);
  } finally {
    here.running = false;
    here.researchPhase = '';
    here.researchMessage = '';
    if (screen===here) {
      const live = content.querySelector('[data-research-progress]');
      if (live) live.hidden = true;
    }
    here.controls = null;
    if (screen === here) {
      if (!changed) actions.replaceChildren(...previousActions);
      const note = content.querySelector('[data-resume-notice]');
      if (note) {
        note.hidden = false;
        note.closest('details').open = true;
      }
      for (const control of disabled) control.disabled = false;
    }
  }
}
function action(a, data = {}, cb) {
  if (!book) return;
  return runTask(() => post(projectPath(book.id) + '/' + a, {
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
  renderProject();
  if (screen.controls) lockTaskControls(screen);
}
function pendingExcelStep(book) {
  if (book.stages.title?.excelEdited) return 2;
  if (book.stages.points?.excelEdited) return 4;
  if (book.stages.description?.excelEdited) return 5;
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
  setHeader(
    book.id,
    p.name +
      ' · ' +
      (p.market.toUpperCase() === 'BR' ? '巴西 / pt-BR' : '墨西哥 / es-MX') +
      ' · ' +
      p.categoryName,
    step,
    'history'
  );
  if (!screen.controls) actions.replaceChildren();
  content.replaceChildren();
  const back = el('a', '← 返回历史项目');
  back.className = 'button history-back';
  back.href = '#history';
  content.append(back);
  const nav = el('div');
  nav.className = 'actions step-navigation';
  if (step > 0)
    btn(nav, '← 返回上一步', () => {
      viewed = step - 1;
      render();
    });
  if (step < available) {
    const next = btn(nav, '下一步 →', () => {
      viewed = step + 1;
      render();
    });
    next.dataset.forward = '';
  }
  const navigationRow = el('div');
  navigationRow.className = 'layout';
  navigationRow.append(nav);
  const layout = el('div');
  layout.className = 'layout';
  content.append(navigationRow, layout);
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
        if (result.workbookError) status.textContent = 'Excel 入库状态尚未同步 · ' + result.workbookError;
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
  const panel = details(body, p.paused ? '采集进度 · 已暂停' : '采集进度');
  panel.classList.add('collection-progress');
  panel.hidden = step !== 1;
  const ongoingSupplement = p.flow !== 'complete' && cp.some(r=>r.supplement && r.status==='running');
  const reviewingResearch = cp.some(r=>r.supplement) && ['audit','missing','suggestions'].includes(p.flow);
  const resumable = !p.flow || ['collection','audit','missing','suggestions'].includes(p.flow);
  const needsResume = resumable && !screen.controls;
  if (p.paused || needsResume || ongoingSupplement || reviewingResearch) panel.open = true;
  if (resumable && !p.paused) {
    const note = el('p', '调研尚未完成，当前没有任务运行。可从已保存的进度继续。');
    note.dataset.resumeNotice = '';
    note.hidden = !needsResume;
    panel.append(note);
  }
  if (reviewingResearch) panel.append(el('p',{
    audit:'补采资料已保存，接下来补译竞品原文并重新比较。',
    missing:'请核对补采后列出的本品资料缺项。',
    suggestions:'接下来核对补采后的市场关键词。'
  }[p.flow]));
  function showSource(r) {
    const blue = r.source === 'bluewhale';
    const sameAttempt = entry => entry.batch === p.batch && (entry.attempt || '') === (r.attempt || '');
    let counts = '';
    if (blue) {
      const saved = new Set(rows('蓝鲸候选').filter(entry=>entry.collector==='bluewhale' && !entry.superseded && sameAttempt(entry)).map(entry=>entry.商品ID).filter(Boolean)).size;
      const coverage = typeof r.coverage==='string' ? JSON.parse(r.coverage || '{}') : r.coverage;
      counts = ' · 已采集 ' + saved + ' 件' + (coverage?.exhausted ? '，已到末页' : '');
    }
    const reason = r.reason?.includes('蓝鲸可见行缺少商品 ID') ? '' : r.reason?.split(/={3,}\s*logs\s*={3,}|\bCall log:/i, 1)[0].trimEnd();
    const line = el(
      'p',
      (sourceNames[r.source] || r.source) +
        ' · ' +
        ({ done: '已完成', failed: '失败', skipped: '已跳过', running: '采集中' }[r.status] ||
          r.status) + counts + (reason ? ' · ' + reason : '')
    );
    panel.append(line);
    if (p.flow === 'suggestions' && r.status === 'done' && ['suggestions','mercado','bluewhale','library'].includes(r.source)) {
      btn(panel, '重新采集 ' + sourceNames[r.source], () => action('retry', {source:r.source,restart:true}));
    }
    if (p.flow !== 'complete' && ['failed', 'skipped'].includes(r.status)) {
      btn(panel, '补采 ' + (sourceNames[r.source] || r.source), () =>
        action('retry', { source: r.source })
      );
      if (r.status === 'failed' && r.page > 0)
        btn(panel, '从第一页重采此来源', () => action('retry', { source: r.source, restart: true }));
      if (r.status === 'failed')
        btn(panel, '用现有结果继续', () => action('skip', { source: r.source }));
    }
  }
  for (const r of cp.filter(r=>r.source!=='suggestions')) showSource(r);
  if (book.reviewProgress) {
    const {reviewCount,total,saved,next} = book.reviewProgress;
    panel.append(el('p', '买家评论原文 · 已采集 ' + reviewCount + ' 条'));
    let analysis = total ? '已保存 ' + saved + ' / ' + total + ' 批' : '暂无可分析的评论';
    if (next && p.flow === 'audit' && !screen.controls) analysis += '，继续时从第 ' + next + ' 批开始';
    panel.append(el('p', '评论分析 · ' + analysis));
  }
  const afterComparison = ['missing','suggestions','keywords','title','selling','points','description','complete'].includes(p.flow);
  const keywordsReady = ['keywords','title','selling','points','description','complete'].includes(p.flow);
  const analysisReady = book.reviewProgress?.saved === book.reviewProgress?.total && Boolean(book.reviewProgress);
  const comparison = afterComparison ? '已完成' : screen.researchPhase==='comparison'?'进行中' : p.flow==='audit' && analysisReady ? '待完成' : '待开始';
  panel.append(el('p','竞品参数与买家反馈对比 · '+comparison));
  const questions = supplementQuestions(book);
  const missingCount = questions.filter(r=>r.confirmed===false).length;
  panel.append(el('p','本品资料核对 · '+(missingCount ? '可补充 '+missingCount+' 项' : afterComparison?'已完成':'待开始')));
  const suggestions = cp.find(r=>r.source==='suggestions');
  if (suggestions) showSource(suggestions);
  else panel.append(el('p','站内推荐词 · '+(screen.researchPhase==='suggestions'?'采集中':'待开始')));
  panel.append(el('p','关键词提取 · '+(keywordsReady?'已完成':screen.researchPhase==='keywords'?'进行中':p.flow==='suggestions' && ['done','skipped'].includes(suggestions?.status)?'待继续':'待开始')));
  const live = el('p','');
  live.dataset.researchProgress = '';
  live.hidden = !screen.researchMessage;
  live.textContent = screen.researchMessage || '';
  panel.append(live);
  if (ongoingSupplement || ['collection', 'audit', 'missing', 'suggestions'].includes(p.flow) || !p.flow)
    btn(panel, '继续调研', () => action('collect'), true);
  if (step === 1 && p.flow !== 'complete') {
    const pending = Object.values(translationListings(book)).flat().reduce((n, row) => n + pendingFields(row).length,0);
    if (pending) {
      panel.open = true;
      text(panel, '有 ' + pending + ' 项竞品原文待翻译。');
      btn(panel, '补译竞品原文', () => action('translate'));
    }
    if (p.flow === 'suggestions') panel.open = true;
  }
  if (screen.progressOpen!==undefined) panel.open=screen.progressOpen;
  panel.querySelector('summary').addEventListener('click',()=>{ screen.progressOpen=!panel.open; });
  if (step === 1) {
    renderCompetitors(body, {
      load:() => api(projectPath(projectId) + '/competitors', {cache:'no-store'}),
      remove:async id => {
        let receipt;
        await action('caseRemove',{id,confirmed:true},value => { receipt = value; });
        return receipt?.id === id;
      },
      archive:async data => {
        let receipt;
        await action('caseArchiveCompetitor',data,value => { receipt = value; });
        if (!receipt?.id) return false;
        try {
          const current = await api(projectPath(projectId));
          if (book?.id === current.id) book = current;
          return current;
        } catch {
          return receipt;
        }
      }
    });
  }
  const draftKey = 'workbench.supplements.' + JSON.stringify([projectId,p.batch]);
  const drafts = savedTask(draftKey);
  const edits = {};
  for (const r of questions) {
    const draft = drafts[r.id];
    if (draft && draft.base === (r.value || '') && draft.value !== draft.base) edits[r.id] = draft;
  }
  function persistDrafts() {
    if (Object.keys(edits).length) sessionStorage.setItem(draftKey,JSON.stringify(edits));
    else sessionStorage.removeItem(draftKey);
  }
  persistDrafts();
  const answerChanges = () => Object.fromEntries(Object.entries(edits).map(([id,draft])=>[id,draft.value]));
  if (step === 1 && afterComparison && questions.length) {
    const s = box(body, '补充本品资料（可选）');
    const titles = new Set([...rows('竞品分析').map(row=>row.competitor),...rows('官网竞品').map(row=>row.标题)].filter(Boolean));
    const sortedTitles = [...titles].sort((a,b)=>b.length-a.length);
    for (const r of questions) {
      const base = r.value || '';
      const group = el('div');
      group.className = 'supplement-question';
      s.append(group);
      const field = input(group,r.field,'textarea',edits[r.id]?.value ?? base);
      const sources = new Set(), reasons = new Set();
      for (const line of String(r.evidence || '').split('\n').filter(Boolean)) {
        const title = sortedTitles.find(name=>line.startsWith(name+' · '));
        if (title) sources.add(title);
        reasons.add(title ? line.slice(title.length+3) : line);
      }
      for (const reason of reasons) field.before(el('small',reason));
      if (sources.size) {
        const reference = details(group,'参考竞品（'+sources.size+'）');
        for (const title of sources) reference.append(el('p',title));
      }
      field.addEventListener('input',()=>{
        if (field.value === base) delete edits[r.id];
        else edits[r.id] = {base,value:field.value};
        persistDrafts();
      });
    }
    const refreshKeywords = ['missing','keywords'].includes(p.flow) && book.stages.keywords?.status!=='confirmed';
    btn(confirmationRow(s),refreshKeywords ? '保存补充资料并更新关键词' : '保存补充资料',
      () => action('supply',{answers:answerChanges()}),true);
  }
  for (const [stage, label] of Object.entries(names)) {
    if (step !== stageIndex[stage]) continue;
    const state = book.stages[stage],
      previous = { title: 'keywords', selling: 'title', points: 'selling', description: 'points' }[stage];
    const priorConfirmed = !previous || book.stages[previous]?.status === 'confirmed' ||
      (stage === 'points' && Boolean(state && !book.stages.selling));
    if (!state && !priorConfirmed) continue;
    if (stage === 'keywords' && (!state || reviewingResearch)) continue;
    const s = box(
      body,
      label + ({ review: ' · 待复核', confirmed: ' · 已确认', draft: ' · 待确认' }[state?.status] || '')
    );
    const row = rows(sheetNames[stage]).find((r) => r.id === 'current');
    if (stage === 'keywords') {
      const kw = rows(sheetNames[stage]).filter(r => r.batch === p.batch && !r.superseded && r.term);
      const tags = el('ul');
      tags.className = 'tags title-keywords';
      s.append(tags);
      const extra = input(s, '另外添加关键词');
      extra.spellcheck = false;
      extra.autocomplete = 'off';
      extra.setAttribute('autocorrect','off');
      extra.setAttribute('autocapitalize','none');
      const glosses = new Map(kw.map(r => [r.term, r.zh]));
      let chosen = new Set(kw.filter(r => r.active !== false).map(r => r.term));
      function showTerms() {
        const forms = keywordRepresentatives([...glosses.keys()], p.market);
        chosen = new Set([...chosen].map(term => forms.get(term)));
        tags.replaceChildren();
        for (const term of new Set(forms.values())) {
          const item = el('li');
          const chip = btn(item, [term, glosses.get(term)].filter(Boolean).join('，'), () => {
            if (chosen.has(term)) chosen.delete(term);
            else chosen.add(term);
            chip.setAttribute('aria-pressed', String(chosen.has(term)));
          });
          chip.setAttribute('aria-pressed', String(chosen.has(term)));
          tags.append(item);
        }
      }
      function addExtra() {
        const term = extra.value.trim();
        if (!term) return;
        if (!glosses.has(term)) glosses.set(term, '');
        chosen.add(term);
        extra.value = '';
        showTerms();
      }
      extra.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          addExtra();
        }
      });
      showTerms();
      const titleCases = caseChoice(s,'title');
      const needsTitle = !rows(sheetNames.title).some(r => r.id === 'current' && r.text);
      const controls = confirmationRow(s);
      if (state?.reviewRefs?.includes('定稿前补采') && !needsTitle)
        btn(controls, '确认关键词并沿用已有标题', () => {
          addExtra();
          return action('confirm', { stage, terms: [...chosen], answers:answerChanges() });
        },true);
      btn(
        controls,
        needsTitle ? '确认关键词并生成标题' : '确认关键词并重新生成标题',
        () => {
          addExtra();
          return action('confirm', { stage, terms: [...chosen], answers:answerChanges(), generateTitle: true, ...titleCases() });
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
      const allSelling = rows(sheetNames.selling)
        .filter(r => (!r.batch || r.batch === p.batch) && !r.retired && r.point)
        .sort((a, b) => (Number(a.rank) || Infinity) - (Number(b.rank) || Infinity));
      if (!allSelling.length) s.append(el('p', '尚未提取本批候选卖点。'));
      const tags = el('ul');
      tags.className = 'tags title-keywords selling-candidates';
      s.append(tags);
      const extra = input(s, '另外添加卖点');
      extra.maxLength = 1000;
      const added = new Map();
      if (allSelling.length) tags.before(el('p','可写卖点已默认勾选，可取消。待核实项默认不选，勾选表示确认「是」。'));
      const chosen = new Set(allSelling.filter(sellingCandidateChecked).map(r => r.id));
      const pointKey = value => value.trim().normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
      function showCandidates() {
        tags.replaceChildren();
        for (const candidate of [...allSelling, ...added.values()]) {
          const item = el('li');
          const label = sellingCandidateLabel(candidate);
          const chip = btn(item, label, () => {
            if (chosen.has(candidate.id)) chosen.delete(candidate.id);
            else chosen.add(candidate.id);
            chip.setAttribute('aria-pressed', String(chosen.has(candidate.id)));
          });
          chip.setAttribute('aria-pressed', String(chosen.has(candidate.id)));
          const tip = [
            candidate.decisionStage && '决策环节：' + candidate.decisionStage,
            candidate.feature && '解决方案：' + candidate.feature,
            candidate.painpoint && '痛点/痒点：' + candidate.painpoint,
            candidate.proof && '本品证据：' + candidate.proof,
            candidate.status === '待核实' && candidate.reason
          ].filter(Boolean).join('\n');
          if (tip) chip.title = tip;
          tags.append(item);
        }
      }
      function addExtra() {
        const point = extra.value.trim();
        if (!point) return;
        const key = pointKey(point);
        let candidate = allSelling.find(row => pointKey(row.point) === key) || added.get(key);
        if (!candidate) {
          candidate = { id: Symbol(), point };
          added.set(key, candidate);
        }
        chosen.add(candidate.id);
        extra.value = '';
        showCandidates();
      }
      extra.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          addExtra();
        }
      });
      showCandidates();
      if (!allSelling.length)
        btn(confirmationRow(s), '提取候选卖点', () => action('write', { stage: 'selling' }), true);
      const pointCases = caseChoice(s,'points');
      const needsPoints = !rows(sheetNames.points).some(r => r.id === 'current' && r.text);
      const controls = confirmationRow(s);
      const confirmCandidates = generatePoints => {
        addExtra();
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
    if (row) {
      s.classList.add(stage === 'title' ? 'title-review' : 'copy-review');
      if (stage === 'points') {
        renderDescriptionPoints(s, row, p.market.toUpperCase() === 'BR' ? 'pt-BR' : 'es-MX');
      } else {
        text(s, row.text);
        if (stage === 'title' && row.text)
          s.append(characterMeter(row.text.replace(/\s+/gu, ' ').trim(), 200, '外语标题字符数'));
        text(s, row.zh);
      }
      copyButton(s.querySelector('.panel-heading'), '复制' + label, row.text);
    }
    if (!priorConfirmed) {
      s.append(el('p', '请先确认' + names[previous] + '。'));
      continue;
    }
    const fb = input(s, '继续优化', 'textarea');
    const writeCases = caseChoice(s,stage);
    const writeActions = confirmationRow(s);
    writeActions.classList.add('right-actions');
    btn(
      writeActions,
      row?.text ? '优化' + label : '生成' + label,
      () => action('write', { stage, feedback: fb.value, ...(stage==='title' && {answers:answerChanges()}), ...writeCases() }),
      !row?.text
    );
    if (row) {
      if (stage === 'points') {
        const reuse = state?.status === 'review' && !state.excelEdited;
        const descriptionCases = reuse ? undefined : caseChoice(s,'description');
        const needsDesc = !rows(sheetNames.description).some(r => r.id === 'current' && r.text);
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
        btn(
          confirmationRow(body),
          state?.status === 'review' && !state.excelEdited ? '沿用并确认' : '确认' + label,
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
function navigate() {
  const navigation = route();
  const here = screen;
  navigation.catch(e => { if (here === screen) status.textContent = e.message; });
}
window.addEventListener('hashchange', navigate);
navigate();
