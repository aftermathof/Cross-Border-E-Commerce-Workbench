import { photoButton } from './competitor-panel.js';
import { confirmAction, trashIconMarkup } from './confirmation-dialog.js';
import { desktopReminder } from './desktop-reminders.js';
import { clearModelChoice, modelHeaders, modelPicker } from './model-picker.js';

import {
  imageCategories as categories, slotPreset, slotReferences, isCustomSlot,
  MAX_SLOT_REFERENCES, photoRoleLabels, photoRoles, categoryGuide, refsClaimedByOthers
} from './image-categories.js';

const inFlight = new Map();
const completionLabels = {prompt:'提示词已生成', optimize:'提示词已优化', generate:'图片预览已生成'};
const projectMarkets = {BR:'巴西',MX:'墨西哥'};
const projectDate = new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric'});
let imageProjectQuery = '';
let imageProjectMarket = '';
const progress = {
  addSlot: '正在新增图位',
  deleteSlot: '正在删除图位',
  classify: '正在为参考图分类',
  setReferenceCategory: '正在保存参考图分类', setReferenceCategories: '正在保存参考图分类',
  prompt: '正在生成中文提示词', optimize: '正在优化提示词', generate: '正在生成预览',
  confirm: '正在确认图片', finish: '正在结束生图', resume: '正在恢复生图',
  archiveRef: '正在更新竞品图片库', archiveSlot: '正在更新成品图片库',
  upload: '正在保存本品实拍', deletePhoto: '正在删除本品实拍',
  setPhotoRole: '正在更新实拍角色', setSlotRefs: '正在更新本图参考图'
};

function node(tag, value, className) {
  const item = document.createElement(tag);
  if (value !== undefined) item.textContent = value;
  if (className) item.className = className;
  return item;
}
function button(label, onClick, className) {
  const control = node('button', label, className);
  control.type = 'button';
  control.onclick = onClick;
  return control;
}
function link(label, href) {
  const anchor = node('a', label, 'button');
  anchor.href = href;
  return anchor;
}
function option(value, label) {
  const item = node('option', label);
  item.value = value;
  return item;
}
function readDraft(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}
function hasConfirmedImage(slot) {
  return Boolean(slot.confirmed || slot.confirmedPreview);
}
const confirmationText = (count, total) => '已确认 ' + count + ' / ' + total + ' 张';
// A saved category already means classified: older servers omit the flag, so never lose progress over it.
const isClassified = ref => ref.classified ?? Boolean(ref.category);

const draftPrefixFor = id => 'workbench.image-draft.' + encodeURIComponent(id) + '/';
export function clearImageDrafts(id) {
  const prefix = draftPrefixFor(id);
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(prefix)) localStorage.removeItem(key);
  }
  for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key);
}

function projectList(content, projects, api, isCurrent) {
  if (!projects.length) {
    const empty = node('section', undefined, 'panel');
    empty.append(node('h2', '暂无项目'), link('新建项目', '#new'));
    content.append(empty);
    return;
  }
  const gallery = node('div', undefined, 'gallery');
  gallery.setAttribute('aria-label', '选择生图项目');
  const view = node('section',undefined,'history-view image-project-list');
  view.innerHTML = `
    <div class="history-main">
      <div class="history-filters">
        <input type="search" class="history-search-input" aria-label="搜索生图项目" placeholder="搜索项目名称、类目或编号">
        <select aria-label="筛选市场"><option value="">全部市场</option><option value="BR">巴西</option><option value="MX">墨西哥</option></select>
      </div>
      <div class="history-list">
        <div class="history-columns" aria-hidden="true"><span>项目 / 类目</span><span>市场</span><span>生图进度</span><span>操作</span></div>
      </div>
      <p class="history-count muted" role="status"></p>
    </div>`;
  const list = view.querySelector('.history-list');
  const input = view.querySelector('input');
  const market = view.querySelector('select');
  const countLine = view.querySelector('.history-count');
  list.append(gallery);
  input.value = imageProjectQuery;
  market.value = imageProjectMarket;
  const rows = [];
  function update() {
    const query = imageProjectQuery.trim().toLowerCase();
    let count = 0;
    for (const row of rows) {
      row.card.hidden = !row.ready || !row.search.includes(query) || Boolean(imageProjectMarket && row.market !== imageProjectMarket);
      if (!row.card.hidden) count++;
    }
    countLine.textContent = count ? '共 '+count+' 个项目' :
      rows.some(row=>!row.ready) ? '正在读取项目资料…' : '没有匹配的生图项目。';
  }
  // Hidden rows cannot trigger an intersection observer. Read them in list order.
  let next = 0;
  let reading = 0;
  async function readProgress(row) {
    const {id, line} = row;
    const confirmations = [...(inFlight.get(id)?.values() || [])].filter(task => task.action === 'confirm');
    if (confirmations.length) await Promise.allSettled(confirmations.map(task => task.request));
    if (!isCurrent()) return;
    const path = 'projects/' + encodeURIComponent(id);
    const {slots,project} = await api(path + '/images/workbook?view=progress');
    if (!isCurrent()) return;
    line.textContent = confirmationText(slots.filter(hasConfirmedImage).length, slots.length);
    const info = project || (await api(path).catch(()=>null))?.project;
    if (!info || !isCurrent()) return;
    row.market = info.market?.toUpperCase();
    const country = projectMarkets[row.market] || row.market;
    row.name.textContent = info.name || id;
    row.marketCell.textContent = country || '—';
    row.meta.textContent = [info.localName || info.categoryName,country,row.date].filter(Boolean).join(' · ');
    row.search = [id,info.name,info.localName,info.categoryName,info.categoryId,country].join(' ').toLowerCase();
  }
  function drain() {
    while (isCurrent() && next < rows.length && reading < 2) {
      const row = rows[next++];
      reading++;
      readProgress(row).catch(() => {
        row.line.textContent = '暂时无法读取确认进度';
      }).finally(() => {
        reading--;
        if (!isCurrent()) return;
        row.ready = true;
        update();
        drain();
      });
    }
  }
  for (const project of projects) {
    const card = node('article', undefined, 'history-card');
    const href = '#images/' + encodeURIComponent(project.id);
    const title = node('h2',undefined,'break');
    const name = link(project.id,href);
    name.className = 'history-name';
    name.title = project.id;
    title.append(name);
    const date = project.updated ? projectDate.format(project.updated) : '';
    const meta = node('span',date,'history-meta');
    const identity = node('div',undefined,'history-identity');
    identity.append(title,meta);
    const marketCell = node('span','—','history-market');
    const line = node('span',undefined,'history-phase');
    const controls = node('div',undefined,'history-actions');
    const open = link('↗',href);
    open.setAttribute('aria-label','打开生图项目');
    controls.append(open);
    card.append(identity,marketCell,line,controls);
    gallery.append(card);
    rows.push({id:project.id,card,line,name,meta,marketCell,date,search:project.id.toLowerCase()});
  }
  function filter() {
    imageProjectQuery = input.value;
    imageProjectMarket = market.value;
    update();
  }
  input.oninput = market.onchange = filter;
  content.append(view);
  filter();
  drain();
}

export async function renderImageWorkbench({ id, content, actions, status, api, post, isCurrent, setProjectName, listProjects }) {
  status.textContent = id ? '正在读取生图项目' : '正在读取项目列表';
  if (!id) {
    const projects = await listProjects();
    if (isCurrent()) {
      status.textContent = '';
      projectList(content, projects, api, isCurrent);
    }
    return;
  }
  const endpoint = 'projects/' + encodeURIComponent(id) + '/images';
  const metadata = endpoint + '/workbook';
  const draftPrefix = draftPrefixFor(id);
  const activeKey = draftPrefix + 'active';
  const back = link('切换项目', '#images');
  actions.append(back);
  const tasks = inFlight.get(id) || new Map();
  const previous = tasks.get('classify') || tasks.values().next().value;
  const slotBusy = index => tasks.has('slot:'+index) || remote.some(item=>item.index===index);
  let remote = [];
  const slotMessages = new Map();
  function accept(result) {
    if (result.bookRevision < state.bookRevision) return;
    state = result;
    if (!state.slots.some(slot => slot.index === active)) {
      active = state.slots.findLast(slot=>slot.index < active)?.index ?? state.slots[0].index;
      sessionStorage.setItem(activeKey,String(active));
      pickFor = null;
    }
  }
  let state;
  try {
    state = previous ? previous.snapshot() : await api(metadata);
  } catch (error) {
    if (error.status !== 404) throw error;
    const projectExists = (await api('projects')).some(project => project.id === id);
    if (isCurrent()) {
      if (projectExists) status.textContent = '生图已改为保存在项目 Excel 中。请重启本地工作台服务，再刷新本页。';
      else location.replace('#images');
    }
    return;
  }
  if (!isCurrent()) return;
  status.textContent = '';
  let active = Number(sessionStorage.getItem(activeKey));
  if (!state.slots.some(slot => slot.index === active)) active = state.slots.find(slot => !slot.confirmed)?.index || 1;
  let source = 'all';
  // The chosen bucket survives a refresh, like the active slot.
  const groupKey = draftPrefix + 'group';
  const savedGroup = sessionStorage.getItem(groupKey);
  let group = savedGroup === null ? '' : savedGroup;
  let groupTouched = savedGroup !== null;
  let wallScroll = 0;
  let pickFor = null; // slot index currently choosing its references in the gallery
  let galleryMessage = '';
  let photoMessage = '';
  const ending = () => tasks.has('finish') || tasks.has('resume') || tasks.has('deleteSlot');
  let classifying = false;
  let activity = null;
  let operationStart = 0;
  let classifyStart = 0;
  let watcher = 0;
  let message = '';
  // Light edits are written one at a time, behind the paint, so a click never waits on a save.
  let saveQueue = Promise.resolve();
  const enqueue = task => {
    const run = saveQueue.then(task);
    saveQueue = run.catch(() => {});
    return run;
  };

  const matchesSource = ref => source === 'all' || (source === 'library' ? Boolean(ref.libraryOnly || ref.archived) : !ref.libraryOnly);

  function updateProgress() {
    const meter = content.querySelector('.image-classification-progress');
    if (!meter) return;
    const total = state.refs.length;
    const saved = state.refs.filter(isClassified).length;
    const remaining = total - saved;
    const batch = classifying && remaining > 0 ? activity : null;
    // The bar counts only images the workbook already holds. Judged-but-unsaved rows from the running
    // batch stay inside the stage line, so a full bar always means the save finished.
    const classified = saved;
    meter.querySelector('progress').value = classified;
    meter.querySelector('.image-classification-count').textContent = '已分类 ' + classified + ' / ' + total + ' 张，剩余 ' + remaining + ' 张';
    const elapsed = Math.max(0, Math.floor((Date.now() - (classifyStart || operationStart)) / 1000));
    let stage = '';
    if (classifying && batch) {
      if (batch.phase === 'reading') stage = '正在读取参考图，本批已读取 ' + batch.loaded + ' / ' + batch.total + ' 张';
      else if (batch.phase === 'analyzing') stage = '模型正在判断 ' + batch.groupSize + ' 张，本批已处理 ' + batch.processed + ' / ' + batch.total + ' 张';
      else if (batch.phase === 'saving') stage = '正在保存分类';
      else stage = '正在准备分类';
      if (batch.failed) stage += '，本批有 ' + batch.failed + ' 张保留为待分类';
      stage += ' · 已用 ' + elapsed + ' 秒';
    } else if (classifying && remaining) {
      stage = '正在准备分类 · 已用 ' + elapsed + ' 秒';
    }
    meter.querySelector('.image-classification-stage').textContent = stage;
  }

  async function readActivity() {
    const response = await api(endpoint + '/activity', {cache:'no-store'});
    remote = (response.activities || []).filter(item=>item.index && !tasks.has('slot:'+item.index));
    return response.activity;
  }
  async function watchActivity(untilIdle = false) {
    const token = ++watcher;
    const reconnecting = '进度暂时无法读取，正在重新连接。';
    let lastMessage = status.textContent;
    let lastSavedCount = state.refs.filter(isClassified).length;
    while (isCurrent() && token === watcher) {
      try {
        const prior = remote.map(item=>item.index);
        const current = await readActivity();
        if (!isCurrent() || token !== watcher) return false;
        activity = current;
        if (!current && untilIdle) return true;
        if (prior.some(index=>!remote.some(item=>item.index===index))) {
          const latest = await api(metadata);
          if (!isCurrent() || token !== watcher) return false;
          accept(latest);
          render();
        } else if (remote.some(item=>!prior.includes(item.index))) render();
        if (status.textContent === reconnecting) status.textContent = lastMessage;
        if (untilIdle && current) {
          classifying = current.action === 'classify';
          lastMessage = (progress[current.action] || '正在处理上一次操作') + '，可以继续查看项目。';
          status.textContent = lastMessage;
          if (classifying && current.baseClassified > lastSavedCount) {
            const saved = await api(metadata);
            if (!isCurrent() || token !== watcher) return false;
            accept(saved);
            lastSavedCount = current.baseClassified;
            render();
          }
        }
      } catch (error) {
        if (!isCurrent() || token !== watcher) return false;
        if (error.status === 404) return untilIdle;
        status.textContent = reconnecting;
      }
      updateProgress();
      await new Promise(resolve => setTimeout(resolve,1000));
    }
    return false;
  }

  // Slot IDs remain stable for drafts and archives. Visible numbers follow the current order.
  const slotNumber = index => state.slots.findIndex(slot=>slot.index===index)+1;
  function selectedSlot() { return state.slots.find(slot => slot.index === active); }
  function effectiveSlot(slot) {
    if (isCustomSlot(slot.index)) return slot;
    const category = localStorage.getItem(draftPrefix + slot.index + '/type');
    if (state.finished || slot.index === 1 || hasConfirmedImage(slot) ||
        !categories.slice(1).includes(category) || category === slot.category) return slot;
    return {...slot, category, prompt:'', preview:'', topic:'', evidence:''};
  }
  function selectSlot(index, focusSelector) {
    active = index;
    sessionStorage.setItem(activeKey, String(index));
    message = '';
    if (isCustomSlot(index)) pickFor = null;
    if (pickFor) {
      pickFor = index;
      group = effectiveSlot(selectedSlot()).category;
      groupTouched = true;
    }
    render();
    content.querySelector(focusSelector)?.focus({preventScroll:true});
  }
  const textDraftKey = slot => draftPrefix + slot.index + '/' + slot.category;
  function draftFor(slot) {
    const saved = !state.finished && readDraft(textDraftKey(slot));
    const draft = saved || {};
    return {
      prompt: draft.prompt ?? slot.prompt ?? '',
      suggestion: draft.suggestion || '',
      secondaryRefFocus: slot.selectedRefs?.[1] && (draft.secondaryRefId === undefined || draft.secondaryRefId === slot.selectedRefs[1])
        ? draft.secondaryRefFocus ?? slot.secondaryRefFocus ?? '' : slot.secondaryRefFocus || ''
    };
  }
  function saveDraft(slot, draft) {
    const key = textDraftKey(slot);
    if (draft.prompt !== (slot.prompt || '') || draft.suggestion || draft.secondaryRefFocus !== (slot.secondaryRefFocus || ''))
      localStorage.setItem(key, JSON.stringify({...draft, category:slot.category, secondaryRefId:slot.selectedRefs?.[1] || null}));
    else localStorage.removeItem(key);
  }

  async function submitBackground(payload,headers) {
    let response = await post(endpoint,{...payload,background:true},headers);
    while (response.job) {
      await new Promise(resolve=>setTimeout(resolve,500));
      response = await api(endpoint+'/jobs/'+response.job,{cache:'no-store'});
    }
    return response;
  }

  async function classify() {
    const headers = modelHeaders([id,'classify']);
    const skipped = new Set();
    const pending = () => state.refs.filter(ref => !isClassified(ref) && !skipped.has(ref.id));
    const postBatch = async refIds => {
      for (let busyWaits = 0, retries = 0;;) {
        try {
          return await submitBackground({action:'classify', refIds, revision:state.revision},headers);
        } catch (error) {
          if (error.status !== 409) throw error;
          if (/正在处理图片/u.test(error.message)) {
            if (busyWaits++ >= 120) throw Error('项目长时间被其他分类任务占用，请稍后重新进入项目。');
            await new Promise(resolve => setTimeout(resolve, 1000));
            activity = await readActivity().catch(() => null);
          } else if (retries++ >= 5) throw error;
          accept(await api(metadata));
          updateProgress();
        }
      }
    };
    let remaining = pending();
    while (remaining.length && isCurrent()) {
      // The elapsed clock runs for the whole run: starting the next batch must not reset it.
      activity = null;
      updateProgress();
      const refIds = remaining.slice(0,4).map(ref => ref.id);
      accept(await postBatch(refIds));
      for (const ref of state.refs) {
        if (refIds.includes(ref.id) && !isClassified(ref)) skipped.add(ref.id);
      }
      const next = pending();
      if (next.length >= remaining.length) throw Error('本批未能归类。');
      remaining = next;
      if (remaining.length && isCurrent()) render();
    }
    return state;
  }

  // 选用/取消/设为主 is local-first: the click paints at once and the save runs behind it.
  // Every round trip re-reads and rewrites the workbook (seconds), so waiting would freeze the page.
  // Rapid clicks collapse into the fewest possible writes: one in flight, newest choice after it.
  const pendingRefs = new Map();
  function paintSelection(slot) {
    const ids = slot.selectedRefs;
    const counter = content.querySelector('[data-ref-pick="'+slot.index+'"]');
    if (counter) counter.textContent = counter.textContent.replace(/已选 \d+/u,'已选 '+ids.length);
    if (pickFor===slot.index) {
      const claimed = refsClaimedByOthers(state.slots,slot.index);
      for (const pick of content.querySelectorAll('[data-ref-id]')) {
        const id = pick.dataset.refId;
        const selected = ids.includes(id);
        const disabled = claimed.has(id) || (!selected && ids.length>=MAX_SLOT_REFERENCES);
        if (pick.disabled !== disabled) pick.disabled = disabled;
        if (pick.classList.contains('primary') === selected) continue;
        pick.textContent = selected ? '取消' : '选用';
        pick.classList.toggle('primary',selected);
        pick.closest('.image-ref').classList.toggle('is-picked',selected);
      }
    }
    content.querySelector('.image-studio')?.remove();
    content.querySelector('[data-focus="finish"]')?.remove();
    renderStudio();
  }
  function showSlotRefs(index, refIds) {
    const slot = state.slots.find(item => item.index === index);
    if (!slot) return;
    if ((slot.selectedRefs || []).length === refIds.length && refIds.every((refId,i) => refId === slot.selectedRefs[i])) return;
    if (slot.selectedRefs?.[1] !== refIds[1]) slot.secondaryRefFocus = '';
    slot.selectedRefs = [...refIds];
    slot.preview = '';
    slot.confirmed = false;
  }
  function applySlotRefs(index, refIds) {
    const slot = state.slots.find(item => item.index === index);
    if (!slot || slotBusy(index) || ending() || state.finished) return;
    // Bind existing local notes, including older stored drafts, to the actual secondary image.
    if (slot.selectedRefs?.[1] !== refIds[1]) {
      for (const category of categories) {
        const key = textDraftKey({index, category});
        const draft = readDraft(key);
        if (draft && draft.secondaryRefId === undefined) {
          draft.secondaryRefId = slot.selectedRefs?.[1] || null;
          localStorage.setItem(key, JSON.stringify(draft));
        }
      }
    }
    const previous = pendingRefs.get(index);
    const storageKey = draftPrefix + 'refs/' + index;
    const serialized = JSON.stringify({refIds,base:slot.renderRevision});
    if (slot.renderRevision) sessionStorage.setItem(storageKey,serialized);
    const choice = {refIds};
    pendingRefs.set(index, choice);
    galleryMessage = '';
    message = '';
    showSlotRefs(index,refIds);
    slotMessages.delete(index);
    paintSelection(slot);
    choice.saved = (async () => {
      await previous?.saved;
      if (pendingRefs.get(index) !== choice) return;
      if (state.bookRevision!=null) await new Promise(resolve=>setTimeout(resolve,220));
      if (pendingRefs.get(index) !== choice) return;
      try {
        const save = async () => {
          if (pendingRefs.get(index) !== choice) return;
          accept(await post(endpoint, {action:'setSlotRefs', index, refIds, revision:state.revision,
            renderRevision:state.slots.find(item=>item.index===index).renderRevision}));
        };
        if (state.bookRevision==null) await enqueue(save);
        else await save();
      } catch (error) {
        choice.error = Error('第 ' + index + ' 张参考图未保存。' + error.message);
        galleryMessage = choice.error.message;
        try { accept(await api(metadata)); } catch { /* show the write error below */ }
      } finally {
        if (!choice.error && pendingRefs.get(index) === choice) {
          pendingRefs.delete(index);
          if (sessionStorage.getItem(storageKey)===serialized) sessionStorage.removeItem(storageKey);
        }
        if (isCurrent()) render();
      }
    })();
  }

  // Edits the user just made but the server has not acknowledged yet. They are re-applied after
  // every render, so a slow save can never visually undo a newer click.
  const localCategories = new Map();
  const localRoles = new Map();
  let categoryBatch;
  function applyOverrides() {
    for (const [index, choice] of pendingRefs) showSlotRefs(index, choice.refIds);
    for (const [refId, category] of localCategories) {
      const ref = state.refs.find(item => item.id === refId);
      if (ref) { ref.category = category; ref.classified = true; delete ref.classifyError; }
    }
    for (const [url, role] of localRoles) {
      const name = state.ownPhotoItems?.find(item => item.url === url)?.name;
      if (!name) continue;
      if (role) (state.ownPhotoMeta ||= {})[name] = {role};
      else delete (state.ownPhotoMeta || {})[name];
      const item = state.ownPhotoItems.find(item => item.url === url);
      if (item) item.role = role;
    }
  }

  async function saveEdit(action, data, applyLocal, focusKey) {
    if (!isCurrent()) return;
    applyLocal();
    if (action === 'setReferenceCategory') localCategories.set(data.refId, data.category);
    if (action === 'setPhotoRole') localRoles.set(data.url, data.role);
    render();
    const changingCategory = action === 'setReferenceCategory';
    if (changingCategory && categoryBatch) {
      categoryBatch.set(data.refId,{...data,previous:categoryBatch.get(data.refId)?.previous ?? data.previous});
      return;
    }
    if (changingCategory) categoryBatch = new Map([[data.refId, data]]);
    await enqueue(async () => {
      let payload = {...data, action};
      if (changingCategory) {
        await new Promise(resolve => setTimeout(resolve, 400));
        const choices = [...categoryBatch.values()];
        categoryBatch = null;
        payload = {action:'setReferenceCategories', choices};
      }
      for (let attempt = 0; ; attempt++) {
        try {
          accept(await post(endpoint, {...payload, revision:state.revision}));
          break;
        } catch (error) {
          if (error.status === 409 && /正在处理图片/u.test(error.message) && attempt < 30) {
            await new Promise(resolve => setTimeout(resolve, 800));
            continue;
          }
          if (changingCategory) galleryMessage = error.message;
          else photoMessage = error.message;
          try { accept(await api(metadata)); } catch { /* keep the write error visible */ }
          break;
        }
      }
      if (changingCategory) {
        for (const {refId, category} of payload.choices)
          if (localCategories.get(refId) === category) localCategories.delete(refId);
      } else if (localRoles.get(data.url) === data.role) localRoles.delete(data.url);
      if (isCurrent()) {
        render();
        if (focusKey && document.activeElement===document.body) content.querySelector('[data-focus="' + CSS.escape(focusKey) + '"]')?.focus({preventScroll:true});
      }
    });
  }

  async function mutate(action, data = {}, opener, upload) {
    const taskKey = data.index && action !== 'deleteSlot' ? 'slot:'+data.index : data.refId ? 'archive:'+data.refId : action;
    if (!isCurrent() || tasks.has(taskKey) || ending() || (data.index && slotBusy(data.index))) return;
    const classification = action === 'classify';
    if (classification) {
      classifying = true;
      classifyStart = operationStart = Date.now();
    }
    const focusKey = opener?.dataset.focus;
    const fromSlot = active;
    const position = data.index && slotNumber(data.index);
    let added = false;
    const savesSlot = ['prompt', 'optimize', 'generate'].includes(action);
    const headers = savesSlot && modelHeaders([id,'image',data.index]);
    const slot = savesSlot && effectiveSlot(selectedSlot());
    const key = savesSlot ? textDraftKey(slot) : null;
    const typeKey = savesSlot && draftPrefix + slot.index + '/type';
    const inGallery = ['classify','archiveRef','setReferenceCategory','setReferenceCategories'].includes(action);
    const inPhotos = ['upload','deletePhoto','setPhotoRole'].includes(action);
    const snapshot = key && localStorage.getItem(key);
    const submittedDraft = savesSlot && draftFor(slot);
    const choice = pendingRefs.get(data.index);
    status.textContent = '';
    const notice = content.querySelector(inPhotos ? '.product-photos .image-feedback' : inGallery ? '.image-gallery-status' : '.image-studio .image-feedback');
    if (notice) notice.textContent = progress[action] + '…';
    const request = (async () => {
      if (choice) {
        await choice.saved;
        if (choice.error) throw choice.error;
      }
      if (classification) return classify();
      const submit = savesSlot ? payload=>submitBackground(payload,headers) : payload=>post(endpoint,payload);
      const send = () => upload ? upload() : submit({
        ...data, ...(savesSlot ? {category:slot.category} : {}), action, revision:state.revision,
        renderRevision:state.slots.find(item=>item.index===data.index)?.renderRevision
      });
      return savesSlot || action==='archiveRef' || action==='archiveSlot' ? send() : enqueue(send);
    })().then(result => {
      if (key) {
        if (snapshot === localStorage.getItem(key)) localStorage.removeItem(key);
        else {
          const savedSlot = result.slots.find(item => item.index === slot.index);
          const edited = draftFor(slot);
          saveDraft(savedSlot, {
            prompt:edited.prompt === submittedDraft.prompt ? savedSlot.prompt : edited.prompt,
            suggestion:edited.suggestion === submittedDraft.suggestion ? '' : edited.suggestion,
            secondaryRefFocus:edited.secondaryRefFocus === submittedDraft.secondaryRefFocus
              ? savedSlot.secondaryRefFocus || '' : edited.secondaryRefFocus
          });
        }
      }
      if (typeKey && localStorage.getItem(typeKey) === slot.category) localStorage.removeItem(typeKey);
      if (action === 'deleteSlot') {
        clearModelChoice([id,'image',data.index]);
        const prefix = draftPrefix + data.index + '/';
        for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
        sessionStorage.removeItem(draftPrefix + 'refs/' + data.index);
      }
      return result;
    });
    const operation = {action, request, startedAt:Date.now(), snapshot:() => state};
    tasks.set(taskKey, operation);
    inFlight.set(id,tasks);
    if (classification) void watchActivity();
    if (data.index) slotMessages.delete(data.index);
    render();
    try {
      const result = await request;
      accept(result);
      if (action === 'addSlot' && isCurrent() && active === fromSlot) {
        active = result.slots.at(-1).index;
        sessionStorage.setItem(activeKey, String(active));
        pickFor = null;
        message = '';
        added = true;
      }
      if (savesSlot) desktopReminder(completionLabels[action], state.projectName + ' · 第 ' + position + ' 张', {
        hash:'#images/' + encodeURIComponent(id)
      });
      if (inGallery) galleryMessage = '';
      if (inPhotos) photoMessage = '';
      if (action === 'confirm') slotMessages.set(data.index,'已确认第 ' + position + ' 张。');
      if (action === 'deleteSlot') {
        slotMessages.clear();
        message = '已删除第 ' + position + ' 张。';
      }
    } catch (error) {
      message = ['addSlot','deleteSlot'].includes(action) && error.message === '生图操作无效。'
        ? '请重启本地工作台服务并刷新页面，再修改图位。' : error.message;
      if (isCurrent() && (error.status === 409 || classification)) {
        try {
          accept(await api(metadata));
          if (error.status === 409) message += ' 已读取最新项目，可以核对后重试。';
        } catch (refreshError) { message += ' ' + refreshError.message; }
      }
      if (data.index) {
        slotMessages.set(data.index,message);
        if (active !== data.index) status.textContent = '第 '+position+' 张：'+message;
        message = '';
      }
      if (inPhotos) { photoMessage = message; message = ''; }
      if (inGallery) {
        galleryMessage = action === 'classify' ? '自动分类已暂停。' + message + ' 重新进入项目会从未分类图片继续。' : message;
        message = '';
      }
    } finally {
      tasks.delete(taskKey);
      if (!tasks.size) inFlight.delete(id);
      if (classification) {
        watcher++;
        activity = null;
        classifying = false;
      }
      if (isCurrent()) {
        render();
        if (added) content.querySelector('.image-editor [data-draft-key="prompt"]')?.focus();
        if (action === 'resume' && !state.finished) resumeWork();
        if (focusKey && document.activeElement===document.body && (!data.index || data.index===active)) document.querySelector('[data-focus="' + CSS.escape(focusKey) + '"]:enabled')?.focus({preventScroll:true});
      }
    }
  }

  function startClassification() {
    if (state.finished) return;
    if (!state.refs.some(ref => !isClassified(ref))) return;
    if (tasks.has('classify') || classifying) return;
    void mutate('classify');
  }
  function resumeWork() {
    startClassification();
  }

  function archive(action, item, title) {
    const verb = item.archived ? '出库' : '入库';
    const target = action === 'archiveRef' ? {refId:item.id} : {index:item.index};
    const opener = button(verb, async () => {
      const accepted = await confirmAction({
        action: verb, subject: title, getOpener: () => opener,
        question: item.archived ? '从品类图片库移除这张图片？' : action === 'archiveRef' ?
          '将这张图片存入当前品类的「' + item.category + '」参考图库？' : '将这张图片存入当前市场和末级类目的图片库？'
      });
      if (accepted) await mutate(action, {...target, archived: !item.archived}, opener);
    });
    opener.disabled = tasks.has(action==='archiveRef' ? 'archive:'+item.id : 'slot:'+item.index);
    opener.dataset.focus = action + '-' + (item.id || item.index);
    opener.setAttribute('aria-label', title + verb);
    return opener;
  }

  // Gallery: classification only. No global checkboxes, no tags.
  function renderReferences() {
    const panel = node('details', undefined, 'panel image-references competitor-panel');
    panel.open = true;
    panel.append(node('summary', '参考图片（' + state.refs.length + '）'));
    if (!state.refs.length) {
      panel.append(node('p', '当前项目和案例库暂无可用参考图。', 'muted'));
      content.append(panel);
      return panel;
    }
    const toolbar = node('div', undefined, 'actions image-gallery-controls');
    toolbar.append(modelPicker([id,'classify'],'参考图分类'));
    if (state.refs.some(ref => ref.libraryOnly)) {
      const label = node('label', undefined, 'image-ref-target');
      const select = node('select');
      select.setAttribute('aria-label','图片来源');
      select.append(option('all','全部来源'), option('current','当前竞品'), option('library','案例库'));
      select.value = source;
      select.onchange = () => { source = select.value; render(); };
      label.append(node('span','图片来源'), select);
      toolbar.append(label);
    } else source = 'all';
    toolbar.append(node('span', '这里只做初步分类（主图 / 产品展示 / 产品对比 / 用户体验）。要给某张图位选参考图，点下方「为本图选择」。', 'muted'));

    // Per-slot picking happens here, not in the slot editor, and never touches other slots.
    const picker = node('div', undefined, 'gallery-slot-picker');
    const slotButtons = node('div', undefined, 'actions gallery-slot-buttons');
    for (const item of state.slots) {
      if (isCustomSlot(item.index)) continue;
      const preset = slotPreset(item.index, effectiveSlot(item).category);
      const count = (item.selectedRefs || []).length;
      const btn = button(`${item.index}. ${preset.title}（已选 ${count}）`, () => {
        pickFor = pickFor === item.index ? null : item.index;
        // Opening a slot only starts on its default type; every other tab stays usable.
        if (pickFor) {
          active = pickFor;
          sessionStorage.setItem(activeKey, String(active));
          group = effectiveSlot(item).category;
          groupTouched = true;
          message = '';
        }
        render();
        content.querySelector('.image-references')?.setAttribute('open','');
        content.querySelector('[data-ref-pick="' + item.index + '"]')?.focus({preventScroll:true});
      });
      btn.dataset.refPick = String(item.index);
      btn.setAttribute('aria-pressed', String(pickFor === item.index));
      if (pickFor === item.index) btn.classList.add('is-active');
      slotButtons.append(btn);
    }
    picker.append(node('strong', '为本图选择参考图'), slotButtons);
    const activeSlot = pickFor ? effectiveSlot(selectedSlot()) : null;
    if (activeSlot) {
      picker.append(node('p',
        `正在为第 ${activeSlot.index} 张 · ${slotPreset(activeSlot.index, activeSlot.category).title} 选择（当前类型「${activeSlot.category}」，下方任何分类都可以选用）：本图最多 2 张，第 1 张为主参考。`,
        'gallery-pick-hint'));
    }
    toolbar.append(picker);

    const filters = node('div', undefined, 'image-group-filters');
    filters.setAttribute('role','group');
    filters.setAttribute('aria-label','参考图分类');
    // The slot's type never locks the board: it only decides the starting tab.
    // Board-style buckets: 未分类 first, then one tab per category, each showing its own count.
    const pickedSource = state.refs.filter(matchesSource);
    const pendingCount = pickedSource.filter(ref => !isClassified(ref)).length;
    // Nothing left to classify: open the active slot's own bucket instead of an empty list.
    if (!groupTouched && !pendingCount) {
      group = effectiveSlot(selectedSlot()).category;
      groupTouched = true;
    }
    // 未分类 goes last: the classified buckets are what you browse, pending is the tail.
    const buckets = [...categories.map(type =>
      [type, type, pickedSource.filter(ref => isClassified(ref) && ref.category === type).length]),
      ['', '未分类', pendingCount]];
    if (!buckets.some(([value]) => value === group)) group = '';
    for (const [value, label, count] of buckets) {
      const filter = button(label + '（' + count + '）', () => {
        group = value;
        groupTouched = true;
        sessionStorage.setItem(groupKey, value);
        // Switching tabs only changes what is browsed; the target slot stays open.
        render();
        content.querySelector('.image-group-filters [aria-pressed="true"]')?.focus({preventScroll:true});
        content.querySelector('.image-wall').scrollTop = 0;
      });
      filter.setAttribute('aria-pressed', String(group === value));
      filter.dataset.refFilter = value;
      filters.append(filter);
    }

    const unreadable = state.refs.filter(ref => !isClassified(ref) && ref.classifyError && /读取/u.test(ref.classifyError)).length;
    const uncertain = state.refs.filter(ref => !isClassified(ref) && ref.classifyError && /复核/u.test(ref.classifyError)).length;
    const issues = [];
    if (unreadable) issues.push(unreadable + ' 张参考图暂时读不到');
    if (uncertain) issues.push(uncertain + ' 张模型复核后仍未确定类别');
    const feedback = node('p',[galleryMessage, issues.length ? issues.join('，') + '。重新进入会自动重试。' : ''].filter(Boolean).join(' '),'image-gallery-status image-feedback');
    feedback.setAttribute('role','status');

    const meter = node('div', undefined, 'image-classification-progress');
    const bar = node('progress');
    bar.max = state.refs.length;
    bar.setAttribute('aria-label','参考图分类进度');
    meter.append(node('span',undefined,'image-classification-count'), bar, node('span',undefined,'image-classification-stage'));

    const wall = node('div', undefined, 'competitor-gallery image-wall');
    const pickingSlot = pickFor ? state.slots.find(slot => slot.index === pickFor) : null;
    const claimed = pickingSlot ? refsClaimedByOthers(state.slots, pickingSlot.index) : new Set();
    const chosenIds = pickingSlot ? (pickingSlot.selectedRefs || []) : [];
    let inventory = state.refs.filter(matchesSource);
    // The visible tab decides the list, even while picking for a slot: no category is locked.
    inventory = inventory.filter(ref => group ? ref.category === group : !isClassified(ref));
    inventory.forEach((ref, i) => {
      const name = (ref.libraryOnly ? '案例库图片 ' : '竞品图片 ') + (i + 1);
      const cell = node('div', undefined, 'competitor-card image-ref');
      const media = photoButton(ref.url, name, {local:ref.url.startsWith('/')});
      const category = node('select');
      category.setAttribute('aria-label', name + '的分类');
      if (!isClassified(ref)) category.append(option('', '选择分类'));
      const allowed = ref.galleryPosition === 1 ? categories.slice(0,1) : categories.slice(1);
      for (const type of allowed) category.append(option(type, type));
      category.value = ref.category || '';
      category.disabled = state.finished || ref.galleryPosition === 1;
      category.dataset.focus = 'category-' + ref.id;
      category.onchange = () => {
        const value = category.value;
        if (!value) return;
        void saveEdit('setReferenceCategory', {refId:ref.id, category:value, previous:ref.category || ''}, () => {
          ref.category = value;
          ref.classified = true;
          delete ref.classifyError;
          galleryMessage = '';
        }, 'category-' + ref.id);
      };
      const tools = node('div', undefined, 'image-ref-tools');
      if (pickingSlot) {
        const pos = chosenIds.indexOf(ref.id);
        const taken = pos < 0 && claimed.has(ref.id);
        const label = pos === 0 ? '主参考 #1' : pos === 1 ? '次参考 #2' : taken ? '已被其他图位选用' : '选用';
        const pick = button(pos >= 0 ? '取消' : label, () => {
          const next = [...pickingSlot.selectedRefs];
          const current = next.indexOf(ref.id);
          if (current >= 0) next.splice(current, 1);
          else {
            if (next.length >= MAX_SLOT_REFERENCES) {
              galleryMessage = `本图最多选用 ${MAX_SLOT_REFERENCES} 张参考图，请先取消一张。`;
              render();
              return;
            }
            next.push(ref.id);
          }
          galleryMessage = '';
          applySlotRefs(pickingSlot.index, next);
        }, pos >= 0 ? 'primary' : '');
        pick.disabled = state.finished || ending() || slotBusy(pickingSlot.index) || taken || (pos < 0 && chosenIds.length >= MAX_SLOT_REFERENCES);
        // Promotion to primary lives under the chosen references in the studio, not here.
        pick.dataset.focus = 'gallery-pick-' + ref.id;
        pick.dataset.refId = ref.id;
        tools.append(pick);
      }
      if (!ref.libraryOnly || ref.archived) {
        const store = archive('archiveRef', ref, name);
        store.disabled ||= !isClassified(ref) && !ref.archived;
        tools.append(store);
      }
      cell.append(media, category);
      if (pickingSlot && chosenIds.includes(ref.id)) cell.classList.add('is-picked');
      if (ref.classifyError) cell.append(node('small', ref.classifyError));
      if (tools.childElementCount) cell.append(tools);
      wall.append(cell);
    });
    if (!inventory.length) wall.append(node('p', (group ? '「' + group + '」' : '「未分类」') + '下暂无参考图。', 'muted'));
    panel.append(meter, toolbar, filters, feedback, wall);
    content.append(panel);
    wall.scrollTop = wallScroll;
    return panel;
  }

  function renderOwnPhotos() {
    const section = node('section', undefined, 'panel product-photos');
    const heading = node('div', undefined, 'panel-heading');
    const group = node('div', undefined, 'actions');
    const photos = state.ownPhotos ?? (state.ownPhoto ? [state.ownPhoto] : []);
    const photoItems = Array.isArray(state.ownPhotoItems) && state.ownPhotoItems.length === photos.length
      ? state.ownPhotoItems
      : photos.map(url => ({url, role:''}));
    const file = node('input');
    file.type = 'file';
    file.multiple = true;
    file.accept = 'image/jpeg,image/png,image/webp';
    file.hidden = true;
    const choose = button('上传产品图片', () => file.click());
    choose.disabled = state.finished;
    choose.dataset.focus = 'own-photo';
    file.onchange = () => {
      if (!file.files[0]) return;
      const data = new FormData();
      for (const photo of file.files) data.append('photo', photo);
      data.set('mode','append');
      void mutate('upload', {}, choose, () => {
        data.set('revision', state.revision);
        return api(endpoint + '/product-photo', {method:'POST', body:data});
      });
    };
    group.append(file, choose);
    heading.append(node('h2', '产品图片'), group);
    const feedback = node('p', photoMessage, 'image-feedback');
    feedback.setAttribute('role','status');
    const gallery = node('div', undefined, 'product-photo-grid');
    for (const [i, itemData] of photoItems.entries()) {
      const url = itemData.url;
      const item = node('div', undefined, 'product-photo-item');
      const label = '本品实拍 ' + (i + 1);
      const open = photoButton(url, label, {local:true});
      const remove = button('×', () => mutate('deletePhoto',{url},remove), 'product-photo-delete');
      remove.setAttribute('aria-label','删除' + label);
      remove.dataset.focus = 'delete-photo-' + url;
      remove.disabled = state.finished;
      const roleSelect = node('select', undefined, 'product-photo-role');
      roleSelect.setAttribute('aria-label', label + '角色');
      roleSelect.append(option('', '未标角色（自动）'));
      for (const roleKey of photoRoles) roleSelect.append(option(roleKey, photoRoleLabels[roleKey]));
      roleSelect.value = itemData.role || '';
      roleSelect.disabled = state.finished;
      roleSelect.dataset.focus = 'photo-role-' + url;
      roleSelect.onchange = () => {
        const role = roleSelect.value;
        void saveEdit('setPhotoRole', {url, role}, () => {
          itemData.role = role;
          if (role) (state.ownPhotoMeta ||= {})[itemData.name] = {role};
          else delete (state.ownPhotoMeta || {})[itemData.name];
          photoMessage = '';
        }, 'photo-role-' + url);
      };
      item.append(open, remove, roleSelect);
      gallery.append(item);
    }
    section.append(heading, feedback, gallery);
    content.append(section);
  }

  let packing = false;
  let downloadNotice = '';
  function syncDownload() {
    const pack = content.querySelector('[data-image-download]');
    if (!pack) return;
    pack.disabled = packing;
    content.querySelector('[data-download-notice]').textContent = downloadNotice;
  }
  async function downloadConfirmed() {
    if (packing) return;
    const slots = state.slots.map((slot,i)=>({slot,position:i+1})).filter(({slot})=>hasConfirmedImage(slot));
    packing = true;
    downloadNotice = '正在打包…';
    syncDownload();
    try {
      await import('../vendor/jszip/jszip.min.js');
      const zip = new window.JSZip();
      for (const {slot,position} of slots) {
        const response = await fetch(slot.confirmedPreview || slot.preview);
        const mime = response.headers.get('content-type')?.split(';')[0];
        if (!response.ok || !['image/png','image/jpeg'].includes(mime))
          throw Error('第 ' + position + ' 张原图读取失败，请重试。');
        zip.file(String(position).padStart(2,'0') + '-' + slot.category + (mime === 'image/png' ? '.png' : '.jpg'), await response.arrayBuffer());
      }
      const blob = await zip.generateAsync({type:'blob'});
      if (!isCurrent()) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = id + '-生成图片.zip';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      downloadNotice = '';
    } catch (error) {
      downloadNotice = error.message;
    } finally {
      packing = false;
      if (isCurrent()) syncDownload();
    }
  }

  function render() {
    const position = {top:window.scrollY,left:window.scrollX,behavior:'instant'};
    wallScroll = content.querySelector('.image-wall')?.scrollTop ?? wallScroll;
    // Unacknowledged clicks stay visible no matter which server snapshot render() is given.
    applyOverrides();
    setProjectName(state.projectName || id);
    const focused = document.activeElement;
    const draftKey = focused?.dataset?.draftKey;
    const focus = focused?.dataset?.focus;
    const cursor = focused?.selectionStart;
    const end = focused?.selectionEnd;
    const oldIndex = Number(content.querySelector('.image-studio')?.dataset.slot);
    content.replaceChildren();
    actions.replaceChildren(back);
    renderReferences();
    renderOwnPhotos();
    renderStudio();
    if (oldIndex===active && (draftKey || focus)) {
      const selector = draftKey ? '[data-draft-key="'+CSS.escape(draftKey)+'"]' : '[data-focus="'+CSS.escape(focus)+'"]';
      const replacement = content.querySelector(selector);
      replacement?.focus({preventScroll:true});
      if (cursor!=null) replacement?.setSelectionRange(cursor,end);
    }
    window.scrollTo(position);
  }

  function renderStudio() {
    const slotEditsBusy = () => Boolean(tasks.size || pendingRefs.size || remote.length || localCategories.size || localRoles.size);
    const slot = effectiveSlot(selectedSlot());
    const custom = isCustomSlot(slot.index);
    const needsExpansion = custom && !slot.prompt?.trim();
    const preset = slotPreset(slot.index, slot.category);
    const confirmed = state.slots.filter(hasConfirmedImage).length;
    const totalSlots = state.slots.length;
    const draft = draftFor(slot);
    const panel = node('section', undefined, 'panel image-studio');
    panel.dataset.slot = slot.index;
    const heading = node('div', undefined, 'panel-heading');
    const description = node('div');
    description.append(node('h2', '生成图片'), node('p', (state.finished ? '已结束 · ' : '') + confirmationText(confirmed,totalSlots), 'muted'));
    heading.append(description,modelPicker([id,'image',slot.index],'第 '+slotNumber(slot.index)+' 张'));
    panel.append(heading);

    const current = tasks.get('slot:'+active) || remote.find(item=>item.index===active);
    const pending = pendingRefs.get(active);
    const saving = pending?.error?.message || (pending ? '正在保存参考图…' : '');
    const feedback = node('p', current ? progress[current.action]+'…' : saving || slotMessages.get(active) || message, 'image-feedback');
    if (pending?.error) feedback.append(button('重试保存',()=>applySlotRefs(slot.index,pending.refIds)));
    feedback.setAttribute('role', 'status');
    panel.append(feedback);

    const rail = node('div', undefined, 'image-slots');
    rail.setAttribute('role', 'group');
    rail.setAttribute('aria-label', '选择图位');
    for (const [offset,item] of state.slots.entries()) {
      const pick = button('第 ' + (offset+1) + ' 张' + (hasConfirmedImage(item) ? ' ✓' : ''), () =>
        selectSlot(item.index, '.image-slots [aria-pressed="true"]'));
      pick.setAttribute('aria-pressed', String(item.index === active));
      const displayed = effectiveSlot(item);
      if (slotBusy(item.index)) {
        pick.setAttribute('aria-busy','true');
        pick.append(node('small',' · 处理中'));
      }
      pick.title = slotPreset(item.index, displayed.category).title + (isCustomSlot(item.index) ? '' : '（' + displayed.category + '）');
      if (!isCustomSlot(item.index)) {
        rail.append(pick);
        continue;
      }
      const entry = node('div',undefined,'image-custom-slot');
      const label = '删除第 ' + (offset+1) + ' 张';
      const remove = button('', async () => {
        const confirmed = await confirmAction({
          action:'删除', subject:'第 ' + (offset+1) + ' 张 · 自由创作',
          question:item.archived ? '删除项目中的图位和图稿？品类库中的已入库图片会保留。'
            : '删除此图位及其提示词和图片？',
          getOpener:()=>content.querySelector('[data-delete-slot="'+item.index+'"]')
        });
        if (confirmed && !state.finished && !slotEditsBusy())
          await mutate('deleteSlot',{index:item.index},remove);
      }, 'image-delete-slot');
      remove.innerHTML = trashIconMarkup;
      remove.dataset.deleteSlot = item.index;
      remove.setAttribute('aria-label',label);
      remove.title = label;
      remove.disabled = state.finished || slotEditsBusy();
      entry.append(pick,remove);
      rail.append(entry);
    }
    const more = button(tasks.has('addSlot') ? '添加中…' : '更多', () => mutate('addSlot', {}, more), 'image-add-slot');
    more.title = state.finished ? '请先恢复生图' : '新增第 ' + (state.slots.length + 1) + ' 张，自由创作，无需参考图';
    more.disabled = state.finished || ending() || tasks.has('addSlot');
    rail.append(more);
    panel.append(rail);

    const pair = node('div', undefined, 'image-pair');
    const editor = node('div', undefined, 'image-editor');

    const type = node('select');
    type.setAttribute('aria-label','本张图片类型');
    const slotTypes = slot.index === 1 ? categories.slice(0,1) : categories.slice(1);
    for (const category of slotTypes) type.append(option(category, category));
    type.value = slot.category;
    type.disabled = slot.index === 1 || state.finished || hasConfirmedImage(slot);
    type.dataset.focus = 'slot-category';
    type.onchange = () => {
      const key = draftPrefix + active + '/type';
      if (type.value === selectedSlot().category) localStorage.removeItem(key);
      else localStorage.setItem(key, type.value);
      message = '';
      if (pickFor === active) group = type.value;
      render();
    };
    const typeField = node('label', undefined, 'field image-type-field');
    typeField.append(node('span','本张图片类型'), type);
    editor.append(node('h3', '第 ' + slotNumber(active) + ' 张 · ' + preset.title),
      node('p', (custom ? '' : '参考规则：') + preset.summary, 'muted slot-preset-hint'));
    if (!custom) editor.append(typeField);

    // The slot itself holds no picker: it only shows what is already chosen and links upward.
    const chosen = slotReferences(slot, state.refs);
    const chosenIds = chosen.map(ref => ref.id);
    const picker = node('div', undefined, 'slot-ref-picker');
    const pickerHead = node('div', undefined, 'slot-ref-picker-head');
    pickerHead.append(node('strong', `本图参考图（已选 ${chosenIds.length} / ${MAX_SLOT_REFERENCES}）`));
    const jump = button('去上方选择参考图', () => {
      pickFor = active;
      group = slot.category;
      groupTouched = true;
      // Opening the gallery panel is what the jump asks for; the panel is always mounted.
      render();
      const panel = content.querySelector('.image-references');
      panel?.setAttribute('open', '');
      panel?.scrollIntoView({block:'start'});
      content.querySelector('[data-ref-pick="' + active + '"]')?.focus({preventScroll:true});
    }, 'primary');
    jump.dataset.focus = 'goto-refs';
    pickerHead.append(jump);
    picker.append(pickerHead);
    if (!chosen.length) {
      picker.append(node('p', '还没有为本图选择参考图。点上面的按钮回到参考图片区，只为本图勾选 1–2 张。', 'muted'));
    } else {
      const strip = node('div', undefined, 'slot-ref-strip');
      chosen.forEach((ref, idx) => {
        const card = node('div', undefined, 'slot-ref-card ' + (idx === 0 ? 'is-primary' : 'is-secondary'));
        const media = photoButton(ref.url, idx === 0 ? '主参考' : '次参考', {local:ref.url.startsWith('/')});
        const roleTag = node('span', idx === 0 ? '主参考 #1' : '次参考 #2', 'image-tag-pill ' + (idx === 0 ? 'tag-high' : ''));
        card.append(media, roleTag);
        if (idx === 1) {
          const promote = button('设为主', () => {
            const next = [ref.id, ...chosenIds.filter(id => id !== ref.id)].slice(0, MAX_SLOT_REFERENCES);
            applySlotRefs(slot.index, next);
          });
          promote.disabled = state.finished || slotBusy(active);
          promote.dataset.focus = 'promote-' + ref.id;
          card.append(promote);
        }
        strip.append(card);
      });
      picker.append(strip);
    }

    const focusField = node('label', undefined, 'field');
    const focusInput = node('input');
    focusInput.type = 'text';
    focusInput.maxLength = 1000;
    focusInput.value = draft.secondaryRefFocus;
    focusInput.readOnly = state.finished || chosenIds.length < 2;
    focusInput.placeholder = '';
    focusInput.dataset.focus = 'secondary-ref-focus';
    focusInput.oninput = () => { draft.secondaryRefFocus = focusInput.value; saveDraft(slot, draft); sync(); };
    focusField.append(node('span', '具体参考次图的点'), focusInput);
    focusField.hidden = chosenIds.length < 2;

    function promptField(label, key, placeholder, rows) {
      const field = node('label', undefined, 'field');
      const input = node('textarea');
      input.value = draft[key];
      input.placeholder = placeholder;
      input.readOnly = state.finished;
      input.rows = rows;
      input.dataset.draftKey = key;
      input.oninput = () => { draft[key] = input.value; saveDraft(slot, draft); sync(); };
      field.append(node('span', label), input);
      return field;
    }

    const composition = node('div', undefined, 'image-prompt-column');
    composition.append(promptField('提示词', 'prompt', '', 7));
    if (needsExpansion) composition.classList.add('image-idea');

    const commands = node('div', undefined, 'actions');
    const derive = button(custom ? '优化提示词' : '生成提示词', () => mutate('prompt', {
      index:active, prompt:draft.prompt, suggestion:draft.suggestion,
      secondaryRefFocus: chosenIds.length > 1 ? draft.secondaryRefFocus : ''
    }, derive), needsExpansion ? 'primary' : '');
    const suggest = button('按建议优化提示词', () => mutate('optimize', {
      index:active, prompt:draft.prompt, suggestion:draft.suggestion,
      secondaryRefFocus: chosenIds.length > 1 ? draft.secondaryRefFocus : ''
    }, suggest));
    const generate = button('确认提示词并生成图片', () => mutate('generate', {
      index:active, prompt:draft.prompt,
      secondaryRefFocus: chosenIds.length > 1 ? draft.secondaryRefFocus : '',
      renderRevision:selectedSlot().renderRevision
    }, generate), 'primary');
    derive.dataset.focus = 'derive';
    suggest.dataset.focus = 'suggest';
    generate.dataset.focus = 'generate';
    composition.append(derive);
    const suggestion = promptField('优化建议', 'suggestion', '', 2);
    commands.append(suggest, generate);
    if (!custom) editor.append(picker, focusField);
    editor.append(composition);
    if (!needsExpansion) editor.append(suggestion, commands);
    if (state.listingBlock && !state.finished) editor.append(node('p', state.listingBlock, 'muted'));

    const preview = node('div', undefined, 'image-preview');
    const previewTitle = node('h3');
    const shown = slot.preview || slot.confirmedPreview;
    const frame = shown ? photoButton(shown, '第 ' + slotNumber(active) + ' 张预览', {local:true}) : node('div', '等待生成预览', 'image-placeholder');
    const approval = node('div', undefined, 'actions');
    const confirm = button('确认这张图', () => mutate('confirm', {index:active}, confirm), 'primary');
    confirm.dataset.focus = 'confirm';
    const inventory = archive('archiveSlot', slot, '第 ' + slotNumber(active) + ' 张成品图');
    approval.append(confirm, inventory);
    const nextSlot = state.slots.find(item=>item.index > slot.index);
    if (slot.confirmed && nextSlot)
      approval.append(button('下一张', () => selectSlot(nextSlot.index, '.image-editor textarea')));
    preview.append(previewTitle, frame, approval);
    if (slot.preview && slot.confirmedPreview && slot.preview !== slot.confirmedPreview) {
      const previous = node('div', undefined, 'image-own-photo actions');
      previous.append(photoButton(slot.confirmedPreview, '上次已确认图', {local:true}), node('span', '上次已确认', 'muted'));
      preview.append(previous);
    }
    pair.append(editor);
    if (!needsExpansion || shown) pair.append(preview);
    panel.append(pair);

    const finish = button(state.finished ? '恢复生图' : confirmed === totalSlots ? '完成生图' : '提前结束生图', () =>
      mutate(state.finished ? 'resume' : 'finish', {}, finish));
    finish.dataset.focus = 'finish';
    finish.disabled = slotEditsBusy() || (!state.finished && !confirmed);

    if (confirmed && (state.finished || confirmed === totalSlots)) {
      const footer = node('div',undefined,'actions image-studio-footer');
      const pack = button('打包下载图片 ZIP', downloadConfirmed);
      pack.dataset.imageDownload = '';
      const notice = node('span',undefined,'muted');
      notice.dataset.downloadNotice = '';
      notice.setAttribute('role','status');
      footer.append(pack, notice);
      panel.append(footer);
    }

    function sync() {
      const changed = draft.prompt !== (slot.prompt || '') || Boolean(draft.suggestion) ||
        (chosenIds.length > 1 && draft.secondaryRefFocus !== (slot.secondaryRefFocus || ''));
      const busy = slotBusy(slot.index) || ending();
      const locked = busy || state.finished;
      const writingLocked = locked || Boolean(state.listingBlock);
      const hasPrompt = Boolean(draft.prompt.trim());
      const hasSuggestion = Boolean(draft.suggestion.trim());
      derive.disabled = writingLocked || (custom ? !hasPrompt || (!needsExpansion && hasSuggestion)
        : !chosenIds.length || (Boolean(slot.prompt?.trim()) && hasPrompt && hasSuggestion));
      derive.title = state.listingBlock || (!custom && !chosenIds.length ? '请先在本图选择 1–2 张参考图' : '');
      suggest.disabled = writingLocked || !hasPrompt || !hasSuggestion;
      generate.disabled = writingLocked || !hasPrompt || (custom && (needsExpansion || hasSuggestion));
      if (custom) generate.title = hasSuggestion ? '请先应用或清空优化建议' : '';
      confirm.disabled = busy || state.finished || !slot.preview || changed || slot.confirmed;
      confirm.textContent = slot.confirmed && !changed ? '已确认' : '确认这张图';
      inventory.disabled = busy || (!slot.archived && (!slot.confirmed || changed));
      previewTitle.textContent = !slot.preview && slot.confirmedPreview ? '上次已确认图' :
        changed && slot.preview ? '当前预览 · 草稿有修改' : slot.confirmed ? '已确认预览' : '预览';
      focusField.hidden = chosenIds.length < 2;
      focusInput.readOnly = state.finished || chosenIds.length < 2;
    }
    content.append(panel, finish);
    syncDownload();
    sync();

    updateProgress();
  }

  classifying = previous?.action === 'classify';
  operationStart = previous?.startedAt || Date.now();
  classifyStart = operationStart;
  render();
  for (const slot of state.slots) {
    const storageKey = draftPrefix + 'refs/' + slot.index;
    const stored = sessionStorage.getItem(storageKey);
    if (!stored) continue;
    const {refIds,base} = JSON.parse(stored);
    if (JSON.stringify(slot.selectedRefs || [])===JSON.stringify(refIds) || state.finished) {
      sessionStorage.removeItem(storageKey);
    } else if (base && base===slot.renderRevision && !previous) {
      applySlotRefs(slot.index,refIds);
    } else {
      slotMessages.set(slot.index,'上次选图未确认保存，请核对当前参考图。');
    }
  }
  try {
    if (previous) {
      status.textContent = progress[previous.action] + '，可以继续查看项目。';
      if (classifying) void watchActivity();
      await Promise.allSettled([...tasks.values()].map(async item=>{
        try { accept(await item.request); }
        finally {
          classifying = tasks.has('classify');
          if (isCurrent()) render();
        }
      }));
      accept(await api(metadata));
    } else {
      activity = await readActivity().catch(error => { if (error.status !== 404) throw error; return null; });
      if (!isCurrent()) return;
      if (activity) {
        classifying = activity.action === 'classify';
        operationStart = activity.startedAt;
        classifyStart = operationStart;
        status.textContent = (progress[activity.action] || '正在处理上一次操作') + '，可以继续查看项目。';
        render();
        if (!await watchActivity(true)) return;
        accept(await api(metadata));
      }
    }
  } catch (error) {
    if (!isCurrent()) return;
    status.textContent = error.message;
    accept(await api(metadata));
    return;
  } finally {
    if (!tasks.has('classify')) watcher++;
    remote = [];
    classifying = tasks.has('classify');
    activity = null;
    if (isCurrent()) render();
  }
  if (isCurrent()) {
    status.textContent = '';
    resumeWork();
  }
}
