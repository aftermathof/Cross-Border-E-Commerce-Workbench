import { isAmazonListing } from './listing-translation.js';
import { confirmAction, dismissOutside } from './confirmation-dialog.js';
import { archiveDisplayMessage, archiveStages, competitorBadge } from './review-receipt.js';
import { recordedPrice } from './price-fields.js';
import { uniqueGalleryImages } from './gallery-images.js';
import { sourceLink } from './buyer-link.js';

const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const sequence = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/u) : [])
  .filter(item => typeof item === 'string' && item.trim());
const translation = (row, field) => {
  const entry = row.中文译文?.[field];
  return entry && JSON.stringify(entry.source) === JSON.stringify(row[field]) ? entry.text : undefined;
};
const imageDomains = ['mlstatic.com','media-amazon.com','ssl-images-amazon.com','images-amazon.com'];
function productPhotos(row,amazon) {
  const items=value=>Array.isArray(value) ? value : sequence(value);
  return uniqueGalleryImages([...items(row.主图及轮播图),row.主图,row.图片链接,...(amazon ? [] : items(row.详情图))],
    items(row.视频封面)).filter(url=>https(url,imageDomains));
}
function https(value, domains) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      domains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain))) return url.href;
  } catch { /* Unavailable source. */ }
}
function fullImage(url) {
  const parsed = new URL(url);
  if (parsed.hostname.endsWith('media-amazon.com') || parsed.hostname.endsWith('images-amazon.com')) {
    parsed.pathname = parsed.pathname.replace(/(\/images\/I\/[^/]+?)\._[^/]+_\.(jpg|jpeg|png|webp)$/iu,'$1.$2');
  }
  return parsed.href;
}

function productImage(source, label, local = false) {
  const url = local && typeof source === 'string' && source.startsWith('/') &&
    new URL(source,location.href).origin === location.origin ? new URL(source,location.href).href : https(source,imageDomains);
  if (!url) return node('span','未采到图片','competitor-image-empty');
  const img = node('img');
  img.alt = label;
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error',() => {
    if (img.src !== url) img.src = url;
    else img.replaceWith(node('span','图片读取失败','competitor-image-empty'));
  });
  img.src = local ? url : fullImage(url);
  return img;
}

export function openPhoto(source, label, opener, {local, separateWindow}) {
  const viewer = node('dialog',null,'competitor-photo-viewer');
  viewer.setAttribute('aria-label',label);
  const close = node('button','关闭大图','button');
  close.type = 'button';
  close.onclick = () => viewer.close();
  if (separateWindow) {
    const toolbar = node('div',null,'actions photo-viewer-actions');
    const external = node('a','独立窗口查看','button');
    external.href = source;
    external.target = '_blank';
    external.rel = 'noopener noreferrer';
    external.onclick = event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      window.open(external.href, '_blank', 'popup,width=960,height=900,noopener,noreferrer');
    };
    toolbar.append(external, close);
    viewer.append(toolbar);
  } else viewer.append(close);
  viewer.append(productImage(source,label,local));
  (opener.closest('dialog') || opener.closest('#content') || document.body).append(viewer);
  viewer.addEventListener('close',() => { viewer.remove(); if (opener.isConnected) opener.focus(); },{once:true});
  dismissOutside(viewer);
  viewer.showModal();
  close.focus();
  return viewer;
}

export function photoButton(source, label, {local = false, separateWindow = false} = {}) {
  const button = node('button',null,'competitor-photo');
  button.type = 'button';
  button.setAttribute('aria-label','放大查看' + label);
  button.append(productImage(source,label,local));
  button.onclick = () => openPhoto(source,label,button,{local,separateWindow});
  return button;
}

function price(row) {
  const value = recordedPrice(row);
  if (value > 0 && row.币种 && (row.价格核对状态 === '已核实' || !row.价格核对状态 &&
      ['美客多','Amazon'].includes(row.平台))) return value + ' ' + row.币种;
  return '价格待核实';
}

function showCompetitor(dialog, row, getOpener, addButton) {
  const wasOpen = dialog.open;
  const scrollTop = dialog.querySelector('.competitor-dialog-body')?.scrollTop || 0;
  const amazon = isAmazonListing(row);
  const title = row.标题 || '商品标题待补采';
  const titleNode = node('h2',title);
  titleNode.id = 'competitor-detail-title';
  const top = node('header',null,'competitor-detail-header');
  const close = node('button','关闭','button');
  close.type = 'button';
  close.onclick = () => dialog.close();
  const headline = node('div');
  headline.append(titleNode, node('p',translation(row,'标题') || (row.标题 ? '中文待翻译' : '')));
  addButton(headline,'title');
  const body = node('div',null,'competitor-dialog-body');
  const inventoryNotice = node('p',null,'competitor-detail-inventory');
  inventoryNotice.setAttribute('role','status');
  top.append(close);
  body.append(inventoryNotice,headline);
  dialog.replaceChildren(top,body);
  const section = (label, ...items) => {
    const area = node('section',null,'competitor-detail-section');
    area.append(node('h3',label),...items);
    body.append(area);
    return area;
  };
  const summary = node('div',null,'competitor-price-summary');
  summary.append(node('span',row.平台 || row.站点),node('strong',price(row)));
  body.append(summary);
  const media = node('div',null,'competitor-gallery');
  const images = productPhotos(row,amazon);
  for (const [index,url] of images.entries()) {
    const label = '商品图片 ' + (index + 1);
    media.append(photoButton(url,label));
  }
  section('商品图片',images.length ? media : node('p','未采到商品图片'));
  const points = sequence(row.页面要点);
  const translated = sequence(translation(row,'页面要点'));
  const bullets = node('ol',null,'competitor-bullets');
  for (const [index,point] of points.entries()) {
    const item = node('li');
    item.append(node('p',point),node('p',translated[index] || '中文待翻译','competitor-translation'));
    bullets.append(item);
  }
  const gaps = row.详情覆盖 && typeof row.详情覆盖 === 'object' ? row.详情覆盖 : {};
  addButton(section('五点描述／页面要点', points.length ? bullets : node('p',gaps.bullets || '未采到页面要点')),'bullets');
  if (!amazon) {
    const columns = node('div',null,'competitor-description-pair');
    for (const [language,paragraph] of [['原文',row.详细描述 || gaps.description || '未采到详细描述'],['中文',translation(row,'详细描述') || '暂无中文译文']]) {
      const column = node('div');
      column.append(node('h4',language),node('p',paragraph,'competitor-description'));
      columns.append(column);
    }
    addButton(section('详细描述',columns),'description');
  }
  const source = https(row.链接,['mercadolivre.com.br','mercadolibre.com.mx','amazon.com']);
  const link = source ? sourceLink(source,'打开商品来源') : node('p','来源链接待核实');
  const footer = node('footer',null,'competitor-source');
  footer.append(link);
  body.append(footer);
  dialog.onclose = () => getOpener()?.focus();
  if (wasOpen) body.scrollTop = scrollTop;
  else {
    dialog.showModal();
    close.focus();
  }
}

const stageCopy = (row,stage) => ({title:row.标题,bullets:sequence(row.页面要点).join('\n'),description:row.详细描述}[stage] || '').trim();

function confirmArchive(row, action, opener, stage) {
  const question = action === '入库' ? '将这款竞品的'+archiveStages[stage]+'原文保存到当前品类案例库？' :
    '将这款竞品的'+archiveStages[stage]+'从当前品类案例库移除？';
  const details = [];
  if (action === '入库') {
    const copy = node('details');
    copy.append(node('summary','查看将写入的原文'),node('p',stageCopy(row,stage),'competitor-description'));
    details.push(copy);
  }
  return confirmAction({action, question, subject:row.标题 || '商品标题待补采',
    getOpener:() => opener, details});
}

export async function renderCompetitors(parent, {load,archive}) {
  const area = node('section',null,'panel competitor-panel');
  const status = node('p','正在读取已保存的竞品','competitor-notice');
  status.setAttribute('role','status');
  const list = node('div',null,'competitor-list');
  const dialog = node('dialog',null,'competitor-dialog');
  dismissOutside(dialog);
  dialog.setAttribute('aria-labelledby','competitor-detail-title');
  const header = node('div',null,'panel-heading');
  const refresh = node('button','刷新','button');
  refresh.type = 'button';
  refresh.setAttribute('aria-label','刷新竞品');
  header.append(node('h3','竞品'),refresh);
  area.append(header,status,list,dialog);
  parent.append(area);
  let running = false;
  let inventory, selectedId;
  const openers = new Map();
  const chosen = () => inventory?.entries.find(entry => entry.row.id === selectedId);

  function updateButtons() {
    const entry = chosen();
    const notice = dialog.querySelector('.competitor-detail-inventory');
    if (notice) {
      notice.hidden = !inventory?.inventoryError;
      notice.textContent = inventory?.inventoryError ? '品类库状态待核实 · '+archiveDisplayMessage(inventory.inventoryError,true) : '';
    }
    for (const button of dialog.querySelectorAll('[data-archive-stage]')) {
      const stage = button.dataset.archiveStage;
      const stored = entry?.archived!==false && entry?.archivedStages?.includes(stage);
      const own = stored && entry?.ownStages?.includes(stage);
      button.textContent = stored ? '出库' : '入库';
      button.title = own ? '本品已确认的原文保存在本品入库记录中' : !stored && !stageCopy(entry?.row || {},stage) ? '未采到该栏目原文' : '';
      button.disabled = running || refresh.disabled || !entry || Boolean(inventory?.inventoryError) || own ||
        (!stored && (!entry.available || !stageCopy(entry.row,stage)));
    }
  }

  function addButton(section,stage) {
    const controls = node('div',null,'competitor-section-actions');
    const notice = node('span');
    notice.setAttribute('role','status');
    const button = node('button',null,'button competitor-archive');
    button.type = 'button';
    button.dataset.archiveStage = stage;
    button.onclick = async () => {
      const entry = chosen();
      if (running || refresh.disabled || !entry) return;
      const removing = entry.archived!==false && entry.archivedStages?.includes(stage);
      const label = removing ? '出库' : '入库';
      if (!await confirmArchive(entry.row,label,button,stage) || !dialog.open || !button.isConnected || running) return;
      running = true;
      updateButtons();
      button.setAttribute('aria-busy','true');
      notice.textContent = '正在'+label+'…';
      let message;
      try {
        const done = await archive({rowId:entry.row.id,batch:inventory.batch,expectedRevision:inventory.revision,stage,
          operation:removing ? 'remove' : 'archive',confirmed:true});
        if (!done) message = '操作未完成，请核对项目状态。';
      } catch (error) {
        message = error.message;
      } finally {
        await reload();
        running = false;
        button.removeAttribute('aria-busy');
        updateButtons();
        notice.textContent = archiveDisplayMessage(message || inventory?.inventoryError,true);
        if (button.isConnected && dialog.open) button.focus();
      }
    };
    controls.append(notice,button);
    section.append(controls);
  }
  async function reload() {
    if (refresh.disabled) return;
    const previousRow = chosen()?.row;
    refresh.disabled = true;
    updateButtons();
    status.textContent = '正在读取已保存的竞品';
    try {
      const result = await load();
      if (!area.isConnected) return;
      inventory = result;
      status.textContent = [result.inventoryError && '品类库状态暂不可用 · ' + archiveDisplayMessage(result.inventoryError,true),
        result.workbookError && 'Excel 入库状态尚未同步 · ' + archiveDisplayMessage(result.workbookError,true),
        !result.entries.length && '暂无已保存的竞品'].filter(Boolean).join('。');
      const focusedId = [...openers].find(([,opener]) => opener === document.activeElement)?.[0];
      list.replaceChildren();
      openers.clear();
      for (const entry of result.entries.toSorted((a,b)=>Number(isAmazonListing(a.row))-Number(isAmazonListing(b.row)))) {
        const {row} = entry;
        const card = node('article',null,'competitor-card');
        const opener = node('button',null,'competitor-open');
        opener.type = 'button';
        const title = row.标题 || '商品标题待补采';
        const gallery = productPhotos(row,isAmazonListing(row));
        const identity = node('span',null,'competitor-title-group');
        identity.append(node('strong',title,'competitor-title'),
          node('span',translation(row,'标题') || (row.标题 ? '中文待翻译' : ''),'competitor-translation'));
        opener.append(productImage(gallery[0],'商品主图'),identity,node('span',price(row),'competitor-price'));
        openers.set(row.id,opener);
        opener.onclick = () => {
          selectedId = row.id;
          showCompetitor(dialog,row,() => openers.get(row.id),addButton);
          updateButtons();
          if (!running) void reload();
        };
        card.append(opener);
        const badge=competitorBadge(entry,isAmazonListing(row) ? 'amazon-us' : 'mercadolibre');
        if (badge) card.append(node('span',badge,'competitor-library-status'));
        list.append(card);
      }
      if (dialog.open && !chosen()) dialog.close();
      else if (dialog.open && JSON.stringify(previousRow) !== JSON.stringify(chosen().row)) {
        showCompetitor(dialog,chosen().row,() => openers.get(selectedId),addButton);
      } else if (!dialog.open && focusedId) openers.get(focusedId)?.focus({preventScroll:true});
    } catch (error) {
      inventory = {...inventory,inventoryError:error.message};
      status.textContent = '竞品读取失败 · ' + archiveDisplayMessage(error.message,true);
    } finally {
      refresh.disabled = false;
      updateButtons();
    }
  }
  refresh.onclick = () => { if (!running) return reload(); };
  await reload();
}
