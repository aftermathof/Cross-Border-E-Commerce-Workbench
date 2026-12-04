import { isAmazonListing } from './listing-translation.js';
import { confirmAction, dismissOutside } from './confirmation-dialog.js';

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
    parsed.pathname = parsed.pathname.replace(/^(\/images\/I\/[^/]+?)\._[^/]+_\.(jpg|jpeg|png|webp)$/iu,'$1.$2');
  }
  return parsed.href;
}

function productImage(source, label) {
  const url = https(source,imageDomains);
  if (!url) return node('span','未采到图片','competitor-image-empty');
  const img = node('img');
  img.alt = label;
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error',() => {
    if (img.src !== url) img.src = url;
    else img.replaceWith(node('span','图片读取失败','competitor-image-empty'));
  });
  img.src = fullImage(url);
  return img;
}

function openPhoto(source, label, opener) {
  const viewer = node('dialog',null,'competitor-photo-viewer');
  viewer.setAttribute('aria-label',label);
  const close = node('button','关闭大图','button');
  close.type = 'button';
  close.onclick = () => viewer.close();
  viewer.append(close,productImage(source,label));
  opener.closest('dialog').append(viewer);
  viewer.addEventListener('close',() => { viewer.remove(); opener.focus(); },{once:true});
  dismissOutside(viewer);
  viewer.showModal();
  close.focus();
}

function price(row) {
  const value = Number(row.折后价);
  if (value > 0 && row.币种 && (row.价格核对状态 === '已核实' || !row.价格核对状态 &&
      ['美客多','Amazon'].includes(row.平台))) return value + ' ' + row.币种;
  return '折后价待核实';
}

function showCompetitor(dialog, row, opener) {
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
  const body = node('div',null,'competitor-dialog-body');
  top.append(close);
  body.append(headline);
  dialog.replaceChildren(top,body);
  const section = (label, ...items) => {
    const area = node('section',null,'competitor-detail-section');
    area.append(node('h3',label),...items);
    body.append(area);
  };
  const summary = node('div',null,'competitor-price-summary');
  summary.append(node('span',row.平台 || row.站点),node('strong',price(row)));
  body.append(summary);
  const media = node('div',null,'competitor-gallery');
  const seen = new Set();
  for (const image of [...sequence(row.主图及轮播图),row.主图,row.图片链接,...(amazon ? [] : sequence(row.详情图))]) {
    const url = https(image,imageDomains);
    if (!url || seen.has(fullImage(url))) continue;
    seen.add(fullImage(url));
    const label = '商品图片 ' + seen.size;
    const button = node('button',null,'competitor-photo');
    button.type = 'button';
    button.setAttribute('aria-label','放大查看' + label);
    button.append(productImage(url,label));
    button.onclick = () => openPhoto(url,label,button);
    media.append(button);
  }
  section('商品图片',seen.size ? media : node('p','未采到商品图片'));
  const points = sequence(row.页面要点);
  const translated = sequence(translation(row,'页面要点'));
  const bullets = node('ol',null,'competitor-bullets');
  for (const [index,point] of points.entries()) {
    const item = node('li');
    item.append(node('p',point),node('p',translated[index] || '中文待翻译','competitor-translation'));
    bullets.append(item);
  }
  const gaps = row.详情覆盖 && typeof row.详情覆盖 === 'object' ? row.详情覆盖 : {};
  section('五点描述／页面要点', points.length ? bullets : node('p',gaps.bullets || '未采到页面要点'));
  if (!amazon) {
    const columns = node('div',null,'competitor-description-pair');
    for (const [language,paragraph] of [['原文',row.详细描述 || gaps.description || '未采到详细描述'],['中文',translation(row,'详细描述') || '暂无中文译文']]) {
      const column = node('div');
      column.append(node('h4',language),node('p',paragraph,'competitor-description'));
      columns.append(column);
    }
    section('详细描述',columns);
  }
  const source = https(row.链接,['mercadolivre.com.br','mercadolibre.com.mx','amazon.com']);
  const link = source ? node('a','打开商品来源') : node('p','来源链接待核实');
  if (source) {link.href=source;link.target='_blank';link.rel='noopener noreferrer';}
  const footer = node('footer',null,'competitor-source');
  footer.append(link);
  body.append(footer);
  dialog.addEventListener('close',() => opener.focus(), {once:true});
  dialog.showModal();
  close.focus();
}

function confirmArchive(row, action, opener) {
  const questions = {出库:'将这款竞品从当前品类案例库移除？',入库:'将这款竞品保存到当前品类案例库？',
    更新入库:'用当前项目已保存的竞品快照覆盖品类库中的原商品页？'};
  const details = [];
  if (action === '更新入库') {
    details.push(node('p',[row.平台,row.商品ID || row.ASIN,price(row),row.采集时间].filter(Boolean).join(' · ')));
    const url = https(row.链接,['mercadolivre.com.br','mercadolibre.com.mx','amazon.com']);
    if (url) {
      const link = node('a','查看商品来源');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      details.push(link);
    }
    const copy = node('details');
    const points = sequence(row.页面要点);
    copy.append(node('summary','查看将写入的原文'),node('p',points.join('\n') || '未采到页面要点','competitor-description'));
    if (!isAmazonListing(row)) copy.append(node('p',row.详细描述 || '未采到详细描述','competitor-description'));
    details.push(copy);
  }
  return confirmAction({action, question:questions[action], subject:row.标题 || '商品标题待补采',
    getOpener:() => opener, details});
}

export async function renderCompetitors(parent, {load,archive,remove}) {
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
  async function reload() {
    if (refresh.disabled) return;
    refresh.disabled = true;
    status.textContent = '正在读取已保存的竞品';
    try {
      const result = await load();
      if (!area.isConnected) return;
      status.textContent = [result.inventoryError && '品类库状态暂不可用 · ' + result.inventoryError,
        result.workbookError && 'Excel 入库状态尚未同步 · ' + result.workbookError,
        !result.entries.length && '暂无已保存的竞品'].filter(Boolean).join('。');
      list.replaceChildren();
      for (const entry of result.entries.toSorted((a,b)=>Number(isAmazonListing(a.row))-Number(isAmazonListing(b.row)))) {
        const {row,archived,available} = entry;
        const card = node('article',null,'competitor-card');
        const opener = node('button',null,'competitor-open');
        opener.type = 'button';
        const title = row.标题 || '商品标题待补采';
        const gallery = sequence(row.主图及轮播图);
        const identity = node('span',null,'competitor-title-group');
        identity.append(node('strong',title,'competitor-title'),
          node('span',translation(row,'标题') || (row.标题 ? '中文待翻译' : ''),'competitor-translation'));
        opener.append(productImage(gallery[0] || row.主图 || row.图片链接,'商品主图'),identity,node('span',price(row),'competitor-price'));
        opener.onclick = () => showCompetitor(dialog,row,opener);
        const actions = node('div',null,'competitor-archive-actions');
        if (entry.reused) actions.append(node('span',entry.status,'competitor-library-status'));
        const labels = entry.reused ? (archived ? ['出库'] : []) :
          archived ? ['更新入库','出库'] : [available ? '入库' : '待补详情'];
        for (const label of labels) {
          const removing = label === '出库';
          const button = node('button',label,'button competitor-archive');
          button.type = 'button';
          button.disabled = (!removing && !available) || Boolean(result.inventoryError);
          button.setAttribute('aria-label',label + ' · ' + title);
          if (!available && !removing) button.title = '缺少可核实的商品身份、来源链接或官网详情';
          button.onclick = async () => {
            if (running || refresh.disabled) return;
            if (!await confirmArchive(row,label,button) || !button.isConnected || running || refresh.disabled) return;
            running = true;
            refresh.disabled = true;
            button.disabled = true;
            button.textContent = label + '中';
            button.setAttribute('aria-busy','true');
            let done;
            try {
              done = removing ? await remove(entry.id) : await archive({rowId:row.id,batch:result.batch,expectedRevision:result.revision});
              if (done?.revision != null) result.revision = done.revision;
            } catch (error) {
              status.textContent = '资源库更新失败 · ' + error.message;
            } finally {
              button.textContent = label;
              button.removeAttribute('aria-busy');
              button.disabled = false;
              running = false;
              refresh.disabled = false;
            }
            if (done) await reload();
          };
          actions.append(button);
        }
        card.append(opener,actions);
        list.append(card);
      }
    } catch (error) {
      status.textContent = '竞品读取失败 · ' + error.message;
    } finally {
      refresh.disabled = false;
    }
  }
  refresh.onclick = reload;
  await reload();
}
