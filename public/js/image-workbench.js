import { photoButton } from './competitor-panel.js';
import { confirmAction } from './confirmation-dialog.js';
import { forgetReferenceSelection, referenceSelection } from './reference-selection.js';

import { imageCategories as categories, preferredReferences, slotCategory, isLibraryReference } from './image-categories.js';
const inFlight = new Map();
const progress = {
  classify: '正在按画面分类', setReferences: '正在保存参考图选择', prompt: '正在拟写中文提示词', optimize: '正在优化提示词', generate: '正在生成预览',
  confirm: '正在确认图片', finish: '正在结束生图', resume: '正在恢复生图',
  archiveRef: '正在更新竞品图片库', archiveSlot: '正在更新成品图片库', upload: '正在保存本品实拍', deletePhoto: '正在删除本品实拍'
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
function projectList(content, projects) {
  if (!projects.length) {
    const empty = node('section', undefined, 'panel');
    empty.append(node('h2', '暂无项目'), link('新建项目', '#new'));
    content.append(empty);
    return;
  }
  const gallery = node('div', undefined, 'gallery');
  gallery.setAttribute('aria-label', '选择生图项目');
  for (const project of projects) {
    const card = node('article', undefined, 'history-card');
    const anchor = node('a');
    anchor.href = '#images/' + encodeURIComponent(project.id);
    anchor.append(node('h2', project.id, 'break'));
    if (project.updated) anchor.append(node('small', new Date(project.updated).toLocaleString('zh-CN')));
    card.append(anchor);
    gallery.append(card);
  }
  content.append(gallery);
}

function readDraft(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}
function option(value, label) {
  const item = node('option', label);
  item.value = value;
  return item;
}
function hasConfirmedImage(slot) {
  return Boolean(slot.confirmed || slot.confirmedPreview);
}

const draftPrefixFor = id => 'workbench.image-draft.' + encodeURIComponent(id) + '/';
export function clearImageDrafts(id) {
  forgetReferenceSelection(id);
  const prefix = draftPrefixFor(id);
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(prefix)) localStorage.removeItem(key);
  }
  sessionStorage.removeItem(prefix + 'active');
}

export async function renderImageWorkbench({ id, content, actions, status, api, post, isCurrent, setProjectName, listProjects }) {
  status.textContent = id ? '正在读取生图项目' : '正在读取项目列表';
  if (!id) {
    const projects = await listProjects();
    if (isCurrent()) {
      status.textContent = '';
      projectList(content, projects);
    }
    return;
  }
  const endpoint = 'projects/' + encodeURIComponent(id) + '/images';
  const metadata = endpoint + '/workbook';
  const draftPrefix = draftPrefixFor(id);
  const activeKey = draftPrefix + 'active';
  const back = link('切换项目', '#images');
  actions.append(back);
  const previous = inFlight.get(id);
  const selection = referenceSelection(id,api,post,endpoint);
  let state;
  try {
    state = previous ? previous.snapshot() : selection.book || await api(metadata);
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
  let refsOpen = true;
  let source = 'all';
  let group = state.refs.some(ref => ref.category) ? effectiveSlot(selectedSlot()).category : '';
  let galleryMessage = '';
  let photoMessage = '';
  let busy = false;
  let classifying = false;
  let activity = null;
  let operationStart = 0;
  let watcher = 0;
  let message = '';
  let wallScroll = 0;
  let syncEditor = () => {};
  const visibleChoices = () => state.refs.map(ref => selection.apply(ref));
  const matchesSource = ref => source === 'all' || (source === 'library' ? isLibraryReference(ref) : !ref.libraryOnly);
  selection.book = state;
  selection.notify = (saved, rebuild = false) => {
    if (!isCurrent()) return;
    if (saved) state = saved;
    if (rebuild) render();
    else syncSelection();
  };

  function syncSelection() {
    const refs = visibleChoices();
    const inventory = refs.filter(matchesSource);
    for (const filter of content.querySelectorAll('[data-ref-filter]')) {
      const type = filter.dataset.refFilter;
      const members = inventory.filter(ref => (ref.category || '') === type);
      const selected = members.filter(ref => ref.selected).length;
      filter.textContent = (type || '待分类') + '（' + (type ? selected + ' / ' : '') + members.length + '）';
      filter.title = type ? '已选 ' + selected + ' 张，共 ' + members.length + ' 张' : '待分类的参考图';
    }
    const notice = content.querySelector('.image-selection-notice');
    if (notice) {
      notice.textContent = selection.error ? '参考图选择尚未保存。' + selection.error :
        selection.count ? (state.finished ? '恢复生图后将保存参考图选择。' : '正在后台保存参考图选择…') : '';
      content.querySelector('.image-selection-retry').hidden = !selection.error;
    }
    syncEditor();
  }
  function editChoice(refId, patch) {
    if (busy || state.finished) return;
    selection.edit(state,refId,patch);
    if (patch.category !== undefined) render();
    else syncSelection();
  }

  function updateProgress() {
    const meter = content.querySelector('.image-classification-progress');
    if (!meter) return;
    const saved = state.refs.filter(ref => ref.category).length;
    const batch = classifying ? activity : null;
    const total = state.refs.length;
    const classified = Math.min(total, Math.max(saved, (batch?.baseClassified ?? saved) + (batch?.classified || 0)));
    meter.querySelector('progress').value = classified;
    meter.querySelector('.image-classification-count').textContent = '已分类 ' + classified + ' / ' + total + ' 张，剩余 ' + (total - classified) + ' 张';
    let stage = '';
    if (classifying) {
      if (batch?.phase === 'reading') stage = '正在读取参考图，本批已读取 ' + batch.loaded + ' / ' + batch.total + ' 张';
      else if (batch?.phase === 'analyzing') stage = '模型正在判断 ' + batch.groupSize + ' 张，本批已处理 ' + batch.processed + ' / ' + batch.total + ' 张';
      else if (batch?.phase === 'saving') stage = '正在保存分类';
      else stage = '正在准备分类';
      if (batch?.failed) stage += '，本批有 ' + batch.failed + ' 张保留为待分类';
      const start = batch?.phaseStartedAt || batch?.startedAt || operationStart;
      stage += ' · 已用 ' + Math.max(0, Math.floor((Date.now() - start) / 1000)) + ' 秒';
    }
    meter.querySelector('.image-classification-stage').textContent = stage;
  }

  const readActivity = async () => (await api(endpoint + '/activity', {cache:'no-store'})).activity;
  async function watchActivity(untilIdle = false) {
    const token = ++watcher;
    const reconnecting = '进度暂时无法读取，正在重新连接。';
    let lastMessage = status.textContent;
    let lastSavedCount = state.refs.filter(ref => ref.category).length;
    while (isCurrent() && token === watcher) {
      try {
        const current = await readActivity();
        if (!isCurrent() || token !== watcher) return false;
        activity = current;
        if (!current && untilIdle) return true;
        if (status.textContent === reconnecting) status.textContent = lastMessage;
        if (untilIdle && current) {
          classifying = current.action === 'classify';
          lastMessage = (progress[current.action] || '正在处理上一次操作') + '，可以继续查看项目。';
          status.textContent = lastMessage;
          if (classifying && current.baseClassified > lastSavedCount) {
            const saved = await api(metadata);
            if (!isCurrent() || token !== watcher) return false;
            state = saved;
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

  function selectedSlot() { return state.slots.find(slot => slot.index === active); }
  function effectiveSlot(slot) {
    const category = localStorage.getItem(draftPrefix + slot.index + '/type');
    if (state.finished || slot.index === 1 || hasConfirmedImage(slot) ||
        !categories.slice(1).includes(category) || category === slot.category) return slot;
    return {index:slot.index, category, prompt:''};
  }
  function refreshSlot(focusSelector) {
    const panel = content.querySelector('.image-studio');
    const top = panel.getBoundingClientRect().top;
    const slot = effectiveSlot(selectedSlot());
    if (group !== slot.category) {
      group = slot.category;
      wallScroll = 0;
      renderReferences(content.querySelector('.image-references'));
    }
    renderStudio(panel);
    content.querySelector(focusSelector)?.focus({preventScroll:true});
    window.scrollBy({top:content.querySelector('.image-studio').getBoundingClientRect().top - top,behavior:'instant'});
  }
  function selectSlot(index, focusSelector) {
    active = index;
    sessionStorage.setItem(activeKey, String(index));
    message = '';
    refreshSlot(focusSelector);
  }
  const textDraftKey = slot => draftPrefix + slot.index + '/' + slot.category;
  function legacyDraft(slot) {
    const saved = readDraft(draftPrefix + slot.index);
    const category = saved?.category ? slotCategory(saved.category,slot.index) : selectedSlot().category;
    return category === slot.category ? saved : null;
  }
  function draftFor(slot) {
    const saved = !state.finished && (readDraft(textDraftKey(slot)) || legacyDraft(slot));
    const draft = saved || {};
    return {
      prompt:draft.promptZh ?? draft.prompt ?? slot.prompt ?? '',
      suggestion:draft.suggestion || ''
    };
  }
  function saveDraft(slot, draft) {
    const key = textDraftKey(slot);
    if (legacyDraft(slot)) localStorage.removeItem(draftPrefix + slot.index);
    if (draft.prompt !== (slot.prompt || '') || draft.suggestion)
      localStorage.setItem(key, JSON.stringify({...draft, category:slot.category}));
    else localStorage.removeItem(key);
  }
  async function classify() {
    const skipped = new Set();
    const pending = () => state.refs.filter(ref => !ref.category && !skipped.has(ref.id));
    let remaining = pending();
    while (remaining.length && isCurrent()) {
      activity = null;
      operationStart = Date.now();
      updateProgress();
      const refIds = remaining.slice(0,4).map(ref=>ref.id);
      state = await post(endpoint, {action:'classify', refIds, revision:state.revision});
      for (const ref of state.refs) {
        if (refIds.includes(ref.id) && !ref.category && (ref.readError || ref.classificationError)) skipped.add(ref.id);
      }
      const next = pending();
      if (next.length >= remaining.length) throw Error('本批未能归类。');
      remaining = next;
      if (remaining.length && isCurrent()) render();
    }
    if (!remaining.length && !group) group = effectiveSlot(selectedSlot()).category;
    return state;
  }
  async function mutate(action, data = {}, opener, upload) {
    if (busy || !isCurrent()) return;
    busy = true;
    classifying = action === 'classify';
    operationStart = Date.now();
    const focusKey = opener?.dataset.focus;
    const savesSlot = ['prompt', 'optimize', 'generate'].includes(action);
    const slot = savesSlot && effectiveSlot(selectedSlot());
    const key = savesSlot ? textDraftKey(slot) : null;
    const typeKey = savesSlot && draftPrefix + slot.index + '/type';
    const legacyKey = savesSlot && legacyDraft(slot) && draftPrefix + slot.index;
    const legacySnapshot = legacyKey && localStorage.getItem(legacyKey);
    const inGallery = ['classify','archiveRef'].includes(action);
    const inPhotos = action === 'upload' || action === 'deletePhoto';
    const snapshot = key && localStorage.getItem(key);
    status.textContent = '';
    const notice = content.querySelector(inPhotos ? '.product-photos .image-feedback' : inGallery ? '.image-gallery-status' : '.image-studio .image-feedback');
    notice.textContent = progress[action] + '…';
    if (opener?.tagName === 'BUTTON' && action !== 'deletePhoto') opener.textContent = progress[action] + '…';
    disablePendingControls();
    const request = (async () => {
      if (action === 'resume') await selection.running?.catch(() => {});
      else if (selection.count || selection.running) state = await selection.flush();
      return action === 'classify' ? classify() : upload ? upload() : post(endpoint, {
        ...data, ...(savesSlot ? {category:slot.category} : {}), action, revision:state.revision
      });
    })().then(result => {
      if (key && snapshot === localStorage.getItem(key)) localStorage.removeItem(key);
      if (legacyKey && localStorage.getItem(legacyKey) === legacySnapshot) localStorage.removeItem(legacyKey);
      if (typeKey && localStorage.getItem(typeKey) === slot.category) localStorage.removeItem(typeKey);
      return result;
    });
    const operation = {action, request, startedAt:operationStart, snapshot:() => state};
    inFlight.set(id, operation);
    if (classifying) void watchActivity();
    try {
      state = await request;
      if (inGallery) galleryMessage = '';
      if (inPhotos) photoMessage = '';
      message = action === 'confirm' ? '已确认第 ' + data.index + ' 张。' : '';
    } catch (error) {
      message = error.message;
      if (isCurrent() && (error.status === 409 || classifying)) {
        try {
          state = await api(metadata);
          if (error.status === 409) message += ' 已读取最新项目，可以核对后重试。';
        } catch (refreshError) { message += ' ' + refreshError.message; }
      }
      if (inPhotos) {
        photoMessage = message;
        message = '';
      }
      if (inGallery) {
        galleryMessage = action === 'classify' ? '自动分类已暂停。' + message + ' 重新进入项目会从未分类图片继续。' : message;
        message = '';
      }
    } finally {
      if (inFlight.get(id) === operation) inFlight.delete(id);
      watcher++;
      activity = null;
      busy = false;
      classifying = false;
      if (isCurrent()) {
        render();
        if (action === 'resume' && !state.finished) resumeWork();
        if (focusKey) document.querySelector('[data-focus="' + CSS.escape(focusKey) + '"]:enabled')?.focus({preventScroll:true});
      }
    }
  }
  function disablePendingControls() {
    for (const control of content.querySelectorAll('[data-focus],input[type=file]')) {
      if (control.dataset.focus !== 'slot-category' || !classifying) control.disabled = true;
    }
    if (!classifying) for (const input of content.querySelectorAll('.image-editor textarea')) input.readOnly = true;
    for (const control of actions.querySelectorAll('button')) control.disabled = true;
  }
  function startClassification() {
    if (!state.finished && state.refs.some(ref => !ref.category)) void mutate('classify');
  }
  function resumeWork() {
    if (!state.finished && selection.count && !selection.running) {
      selection.book = state;
      void selection.flush().catch(() => {});
    }
    startClassification();
  }
  function archive(action, item, title) {
    const verb = item.archived ? '出库' : '入库';
    const target = action === 'archiveRef' ? {refId:item.id, category:item.category} : {index:item.index};
    const opener = button(verb, async () => {
      const accepted = await confirmAction({
        action: verb, subject: title, getOpener: () => opener,
        question: item.archived ? '从品类图片库移除这张图片？' : action === 'archiveRef' ?
          '将这张图片存入当前品类的「' + item.category + '」参考图库？' : '将这张图片存入当前市场和末级类目的图片库？'
      });
      if (accepted) await mutate(action, {
        ...target, archived: !item.archived
      }, opener);
    });
    opener.dataset.focus = action + '-' + (item.id || item.index);
    opener.setAttribute('aria-label', title + verb);
    return opener;
  }
  function renderReferences(previous) {
    const references = node('details', undefined, 'panel image-references competitor-panel');
    references.open = refsOpen;
    references.ontoggle = () => { if (references.isConnected) refsOpen = references.open; };
    references.append(node('summary', '参考图片（' + state.refs.length + '）'));
    const refs = visibleChoices();
    const pending = refs.filter(ref => !ref.category).length;
    if (!pending && !group) group = effectiveSlot(selectedSlot()).category;
    if (!state.refs.length) {
      references.append(node('p', '当前项目和案例库暂无可用参考图。', 'muted'));
      if (previous) previous.replaceWith(references);
      else content.append(references);
      return references;
    }
    const toolbar = node('div', undefined, 'actions image-gallery-controls');
    if (state.refs.some(isLibraryReference)) {
      const label = node('label', undefined, 'image-ref-target');
      const select = node('select');
      select.setAttribute('aria-label','图片来源');
      select.append(option('all','全部来源'), option('current','当前竞品'), option('library','案例库'));
      select.value = source;
      select.onchange = () => {
        source = select.value;
        render();
        content.querySelector('[aria-label="图片来源"]').focus({preventScroll:true});
        content.querySelector('.image-wall').scrollTop = 0;
      };
      label.append(node('span','图片来源'), select);
      toolbar.append(label);
    } else source = 'all';
    toolbar.append(node('span','同类优先采用已勾选的案例库图片；未选库图时采用已勾选的当前竞品图片。','muted'));
    const filters = node('div', undefined, 'image-group-filters');
    filters.setAttribute('role','group');
    filters.setAttribute('aria-label','参考图分类');
    const inventory = refs.filter(matchesSource);
    for (const category of pending ? [...categories, ''] : categories) {
      const filter = button('', () => {
        group = category;
        render();
        content.querySelector('.image-group-filters [aria-pressed=true]').focus({preventScroll:true});
        content.querySelector('.image-wall').scrollTop = 0;
      });
      filter.setAttribute('aria-pressed', String(group === category));
      filter.dataset.refFilter = category;
      filters.append(filter);
    }
    const unreadable = state.refs.filter(ref=>!ref.category && ref.readError).length;
    const uncertain = state.refs.filter(ref=>!ref.category && ref.classificationError).length;
    const issues = [];
    if (unreadable) issues.push(unreadable + ' 张参考图暂时读不到');
    if (uncertain) issues.push(uncertain + ' 张模型复核后仍未确定类别');
    const summary = issues.length ? issues.join('，') + '。在「待分类」可查看原因或手动选类，重新进入会自动重试。' : '';
    const feedback = node('p',[galleryMessage,summary].filter(Boolean).join(' '),'image-gallery-status image-feedback');
    feedback.setAttribute('role','status');
    const selectionNotice = node('span',undefined,'image-selection-notice');
    selectionNotice.setAttribute('role','status');
    const retry = button('重试保存',() => selection.flush().catch(() => {}),'image-selection-retry');
    retry.hidden = !selection.error;
    retry.dataset.focus = 'retry-selections';
    const meter = node('div', undefined, 'image-classification-progress');
    const bar = node('progress');
    bar.max = state.refs.length;
    bar.setAttribute('aria-label','参考图分类进度');
    meter.append(node('span',undefined,'image-classification-count'), bar, node('span',undefined,'image-classification-stage'));
    const wall = node('div', undefined, 'competitor-gallery image-wall');
    const visible = inventory.filter(ref => (ref.category || '') === group);
    visible.forEach((ref, i) => {
      const name = (ref.libraryOnly ? '案例库图片 ' : '竞品图片 ') + (i + 1);
      const cell = node('div', undefined, 'competitor-card image-ref');
      const media = photoButton(ref.url, name, {local:ref.url.startsWith('/')});
      const tools = node('div', undefined, 'image-ref-tools');
      const category = node('select');
      category.setAttribute('aria-label',name + '的分类');
      if (!ref.category) category.append(option('','选择分类'));
      const allowedTypes = ref.galleryPosition === 1 ? categories.slice(0,1) : ref.galleryPosition > 1 ? categories.slice(1) : categories;
      for (const type of allowedTypes) category.append(option(type,type));
      category.value = ref.category || '';
      category.disabled = state.finished || ref.galleryPosition === 1;
      category.dataset.focus = 'category-' + ref.id;
      category.onchange = () => editChoice(ref.id,{category:category.value});
      const choice = node('label', undefined, 'image-ref-choice');
      const pick = node('input');
      pick.type = 'checkbox';
      pick.checked = ref.selected !== false;
      pick.onchange = () => editChoice(ref.id,{selected:pick.checked});
      pick.setAttribute('aria-label', '选用' + name);
      pick.dataset.focus = 'pick-' + ref.id;
      pick.disabled = state.finished || !ref.category;
      choice.append(pick, node('span','选用'));
      tools.append(choice);
      if (!ref.libraryOnly) {
        const store = archive('archiveRef',ref,name);
        store.disabled = !ref.category && !ref.archived;
        tools.append(store);
      }
      cell.append(media, category, tools);
      if (!ref.category && ref.readError) cell.append(node('small','图片读取失败：' + ref.readError));
      if (!ref.category && ref.classificationError) cell.append(node('small','待复核：' + ref.classificationError));
      wall.append(cell);
    });
    if (!visible.length) wall.append(node('p', '此分类和来源下暂无参考图。', 'muted'));
    references.append(meter, toolbar, filters, feedback, selectionNotice, retry, wall);
    if (previous) previous.replaceWith(references);
    else content.append(references);
    wall.scrollTop = wallScroll;
    return references;
  }
  function renderOwnPhotos() {
    const section = node('section', undefined, 'panel product-photos');
    const heading = node('div', undefined, 'panel-heading');
    const group = node('div', undefined, 'actions');
    const photos = state.ownPhotos ?? (state.ownPhoto ? [state.ownPhoto] : []);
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
        data.set('revision',state.revision);
        return api(endpoint + '/product-photo', {method:'POST', body:data});
      });
    };
    group.append(file, choose);
    heading.append(node('h2', '产品图片'),group);
    const feedback = node('p', photoMessage, 'image-feedback');
    feedback.setAttribute('role','status');
    const gallery = node('div', undefined, 'product-photo-grid');
    for (const [i,url] of photos.entries()) {
      const item = node('div', undefined, 'product-photo-item');
      const label = '本品实拍 ' + (i+1);
      const open = photoButton(url,label,{local:true});
      const remove = button('×', () => mutate('deletePhoto',{url},remove), 'product-photo-delete');
      remove.setAttribute('aria-label','删除' + label);
      remove.title = remove.getAttribute('aria-label');
      remove.dataset.focus = 'delete-photo-' + url;
      remove.disabled = state.finished;
      item.append(open,remove);
      gallery.append(item);
    }
    section.append(heading,feedback,gallery);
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
    const slots = state.slots.filter(hasConfirmedImage).sort((a,b) => a.index-b.index);
    packing = true;
    downloadNotice = '正在打包…';
    syncDownload();
    try {
      await import('../vendor/jszip/jszip.min.js');
      const zip = new window.JSZip();
      for (const slot of slots) {
        const response = await fetch(slot.confirmedPreview || slot.preview);
        const mime = response.headers.get('content-type')?.split(';')[0];
        if (!response.ok || !['image/png','image/jpeg'].includes(mime))
          throw Error('第 ' + slot.index + ' 张原图读取失败，请重试。');
        zip.file(String(slot.index).padStart(2,'0') + '-' + slot.category +
          (mime === 'image/png' ? '.png' : '.jpg'), await response.arrayBuffer());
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
      setTimeout(() => URL.revokeObjectURL(url),60000);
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
    const oldWall = content.querySelector('.image-wall');
    if (oldWall) wallScroll = oldWall.scrollTop;
    setProjectName(state.projectName || id);
    content.replaceChildren();
    actions.replaceChildren(back);
    renderReferences();
    renderOwnPhotos();
    renderStudio();
    window.scrollTo(position);
  }
  function renderStudio(previous) {
    const slot = effectiveSlot(selectedSlot());
    const confirmed = state.slots.filter(hasConfirmedImage).length;
    const blocker = state.slots.find(previous => previous.index < active && !hasConfirmedImage(previous));
    const draft = draftFor(slot);
    const panel = node('section', undefined, 'panel image-studio');
    const heading = node('div', undefined, 'panel-heading');
    const description = node('div');
    description.append(node('h2', '生成图片'), node('p', (state.finished ? '已结束 · ' : '') + '已确认 ' + confirmed + ' / 9 张', 'muted'));
    heading.append(description);
    panel.append(heading);
    const rail = node('div', undefined, 'image-slots');
    rail.setAttribute('role', 'group');
    rail.setAttribute('aria-label', '选择图位');
    for (const item of state.slots) {
      const pick = button('第 ' + item.index + ' 张' + (hasConfirmedImage(item) ? ' ✓' : ''), () =>
        selectSlot(item.index, '.image-slots [aria-pressed="true"]'));
      pick.setAttribute('aria-pressed', String(item.index === active));
      pick.title = effectiveSlot(item).category + (hasConfirmedImage(item) ? ' · 有已确认图' : '');
      rail.append(pick);
    }
    const feedback = node('p', message, 'image-feedback');
    feedback.setAttribute('role', 'status');
    panel.append(rail, feedback);
    const pair = node('div', undefined, 'image-pair');
    const editor = node('div', undefined, 'image-editor');
    const type = node('select');
    type.setAttribute('aria-label','本张图片类型');
    const slotTypes = slot.index === 1 ? categories.slice(0,1) : categories.slice(1);
    for (const category of slotTypes) type.append(option(category,category));
    type.value = slot.category;
    type.disabled = slot.index === 1 || state.finished || hasConfirmedImage(slot);
    type.dataset.focus = 'slot-category';
    type.onchange = () => {
      const key = draftPrefix + active + '/type';
      if (type.value === selectedSlot().category) localStorage.removeItem(key);
      else localStorage.setItem(key,type.value);
      message = '';
      refreshSlot('[data-focus="slot-category"]');
    };
    const typeField = node('label', undefined, 'field image-type-field');
    typeField.append(node('span','本张图片类型'),type);
    editor.append(node('h3', '第 ' + active + ' 张'), typeField);
    function promptField(label, key, placeholder, rows) {
      const field = node('label', undefined, 'field');
      const input = node('textarea');
      input.value = draft[key];
      input.placeholder = placeholder;
      input.readOnly = state.finished;
      input.rows = rows;
      input.oninput = () => {
        draft[key] = input.value;
        saveDraft(slot,draft);
        sync();
      };
      field.append(node('span',label),input);
      return field;
    }
    const composition = node('div', undefined, 'image-prompt-column');
    composition.append(promptField('提示词','prompt','根据本类参考图反推中文提示词，也可以补充你的构图要求。',7));
    const suggestion = promptField('优化建议','suggestion','',2);
    const nav = node('div', undefined, 'actions');
    const refsLink = button('', () => {
      group = slot.category;
      refsOpen = true;
      source = 'all';
      render();
      const references = content.querySelector('.image-references');
      references.querySelector('summary').focus();
      references.scrollIntoView({block:'start'});
    });
    nav.append(refsLink);
    const commands = node('div', undefined, 'actions');
    const derive = button('反推提示词', () => mutate('prompt', {
      index:active, prompt:draft.prompt, suggestion:draft.suggestion
    }, derive));
    composition.append(derive);
    const suggest = button('按建议优化提示词', () => mutate('optimize', {
      index:active, prompt:draft.prompt, suggestion:draft.suggestion
    }, suggest));
    const generate = button('确认提示词并生成图片', () => mutate('generate', {
      index:active, prompt:draft.prompt
    }, generate), 'primary');
    derive.dataset.focus = 'derive';
    suggest.dataset.focus = 'suggest';
    generate.dataset.focus = 'generate';
    commands.append(suggest, generate);
    editor.append(nav, composition, suggestion, commands);

    const preview = node('div', undefined, 'image-preview');
    const previewTitle = node('h3');
    const label = '第 ' + active + ' 张预览';
    const shown = slot.preview || slot.confirmedPreview;
    const frame = shown ? photoButton(shown, label, {local:true, separateWindow:true}) : node('div', '等待生成预览', 'image-placeholder');
    const approval = node('div', undefined, 'actions');
    const confirm = button('确认这张图', () => mutate('confirm', {index:active}, confirm), 'primary');
    confirm.dataset.focus = 'confirm';
    const inventory = archive('archiveSlot', slot, '第 ' + active + ' 张成品图');
    approval.append(confirm, inventory);
    if (slot.confirmed && active < state.slots.length)
      approval.append(button('下一张', () => selectSlot(active + 1, '.image-editor textarea')));
    preview.append(previewTitle, frame);
    if (slot.preview && !slot.confirmed && slot.review?.verdict === 'duplicate') {
      const {conflictIndex,reason} = slot.review;
      const conflict = conflictIndex ? '（第 ' + conflictIndex + ' 张）' : '';
      preview.append(node('p','内容重复' + conflict + '。' + (reason || '请更新预览并检查本张内容。'),'image-review'));
    }
    preview.append(approval);
    if (slot.preview && slot.confirmedPreview && slot.preview !== slot.confirmedPreview) {
      const previous = node('div', undefined, 'image-own-photo actions');
      previous.append(photoButton(slot.confirmedPreview, '上次已确认图', {local:true, separateWindow:true}), node('span', '上次已确认', 'muted'));
      preview.append(previous);
    }
    pair.append(editor, preview);
    panel.append(pair);
    const footer = node('div',undefined,'actions image-studio-footer');
    const finish = button(state.finished ? '恢复生图' : confirmed === 9 ? '完成生图' : '提前结束生图', () =>
      mutate(state.finished ? 'resume' : 'finish', {}, finish));
    finish.dataset.focus = 'finish';
    finish.disabled = !state.finished && !confirmed;
    if (finish.disabled) finish.title = '确认至少一张图片后可以结束生图';


    if (confirmed && (state.finished || confirmed === 9)) {
      const pack = button('打包下载图片 ZIP',downloadConfirmed);
      pack.dataset.imageDownload = '';
      const notice = node('span',undefined,'muted');
      notice.dataset.downloadNotice = '';
      notice.setAttribute('role','status');
      footer.append(pack,notice);
      panel.append(footer);
    }
    if (blocker && !state.finished) editor.append(node('p', '确认第 ' + blocker.index + ' 张后，可继续生成这个图位。', 'muted'));
    function sync() {
      const changed = draft.prompt !== (slot.prompt || '') || Boolean(draft.suggestion);
      const effectiveRefs = preferredReferences(visibleChoices(),slot.category);
      const selected = effectiveRefs.length;
      refsLink.textContent = selected ? '本图采用' + (isLibraryReference(effectiveRefs[0]) ? '案例库' : '当前竞品') + ' ' + selected + ' 张参考图' : '为本类选择参考图';
      const locked = busy || state.finished || Boolean(blocker);
      const hasPrompt = Boolean(slot.prompt?.trim() && draft.prompt.trim());
      const hasSuggestion = Boolean(draft.suggestion.trim());
      derive.disabled = locked || !selected || (hasPrompt && hasSuggestion);
      suggest.disabled = locked || !selected || !hasPrompt || !hasSuggestion;
      generate.disabled = locked || !selected || !hasPrompt || hasSuggestion;
      confirm.disabled = busy || state.finished || Boolean(blocker) || !slot.preview || changed || slot.confirmed || slot.review?.verdict !== 'pass';
      confirm.textContent = slot.confirmed && !changed ? '已确认' : '确认这张图';
      inventory.disabled = busy || (!slot.archived && (!slot.confirmed || changed));
      previewTitle.textContent = !slot.preview && slot.confirmedPreview ? '上次已确认图' :
        changed && slot.preview ? '当前预览 · 草稿有修改' : slot.confirmed ? '已确认预览' : '预览';
    }
    if (previous) {
      content.querySelector('[data-focus="finish"]').replaceWith(finish);
      previous.replaceWith(panel);
    } else content.append(panel,finish);
    syncDownload();
    syncEditor = sync;
    syncSelection();
    if (busy) disablePendingControls();
    updateProgress();
  }
  // Render the saved gallery before waiting for any outstanding image/model work.
  busy = true;
  classifying = previous?.action === 'classify';
  operationStart = previous?.startedAt || Date.now();
  render();
  try {
    if (previous) {
      status.textContent = progress[previous.action] + '，可以继续查看项目。';
      if (classifying) void watchActivity();
      state = await previous.request;
    } else {
      activity = await readActivity().catch(error => {
        if (error.status !== 404) throw error;
        return null;
      });
      if (!isCurrent()) return;
      if (activity && !(activity.action === 'setReferences' && selection.running)) {
        classifying = activity.action === 'classify';
        operationStart = activity.startedAt;
        status.textContent = (progress[activity.action] || '正在处理上一次操作') + '，可以继续查看项目。';
        render();
        if (!await watchActivity(true)) return;
        state = await api(metadata);
      }
    }
  } catch (error) {
    if (!isCurrent()) return;
    status.textContent = error.message;
    state = await api(metadata);
    return;
  } finally {
    watcher++;
    busy = false;
    classifying = false;
    activity = null;
    if (isCurrent()) render();
  }
  if (isCurrent()) {
    status.textContent = '';
    resumeWork();
  }
}
