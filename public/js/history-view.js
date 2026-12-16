import { confirmedOwnListing } from './case-panel.js';
import { stageLabels } from './job-labels.js';
import { pendingExcelStep, projectFlowStep } from './project-navigation.js';

const markets = { BR: '巴西', MX: '墨西哥' };
const labels = ['全部', '进行中', '待确认', '已入库'];
const summaries = new Map();
const dateFormat = new Intl.DateTimeFormat('zh-CN', {month:'long', day:'numeric'});
const node = (tag, value, className) => {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  if (className) element.className = className;
  return element;
};

// Count current, confirmed copy only. A competitor archive or a previous
// revision in 案例引用 does not mean that the product is ready.
function archivedColumns(book, listing) {
  if (!listing) return 0;
  const { project, stages, sheets } = book;
  const records = (sheets.案例引用 || []).filter(r => r.kind === 'own' && r.status === '已入库');
  return ['title', 'bullets', 'description'].filter((stage, index) => {
    const record = records.findLast(r => r.stage === stage || (!r.stage && (!r.activeStages || r.activeStages.includes(stage))));
    if (!record || record.price !== project.price || record.priceCurrency !== project.currency ||
        record.market !== project.market.toLowerCase() || record.categoryId !== project.categoryId) return false;
    const key = stage === 'bullets' ? 'points' : stage;
    const current = sheets[['标题', '五点', '详细描述'][index]].find(row => row.id === 'current');
    const version = (current.version || key) + '@' + stages[key].revision;
    const saved = record.stage ? record.copyVersion : record.copyVersion?.split('/')[index];
    const value = key === 'points' ? listing.points.split(/\r\n?|\n/u).map(s => s.trim()).filter(Boolean) : listing[key].trim();
    return version === saved && JSON.stringify(record.finalListing?.[stage]) === JSON.stringify(value);
  }).length;
}

function summarize(book) {
  const { project, stages } = book;
  const listing = confirmedOwnListing(book);
  const count = archivedColumns(book, listing);
  const archived = count === 3;
  const edited = ['title','points','description'].find(key => stages[key]?.excelEdited);
  const flow = edited || project.flow;
  const pending = Boolean(edited || book.pendingChanges || book.externalDirty ||
    (listing && !archived) || stages[flow]?.status === 'review' ||
    ['audit','missing','suggestions'].includes(flow));
  let phase = stageLabels[flow] || '调研与关键词';
  if (['draft','review'].includes(stages[flow]?.status)) phase += '待确认';
  if (listing) phase = archived ? '文案已入库' : '本品入库';
  else if (project.paused) phase = '调研已暂停';
  else if (book.externalDirty || book.pendingChanges) phase = '待核对 Excel 修改';
  else if (flow === 'complete') phase = '待确认文案';
  return {
    name: project.name, market: project.market.toUpperCase(), category: project.categoryId,
    categoryName: project.localName || project.categoryName,
    price: project.price == null ? '' : [project.currency, project.price].filter(Boolean).join(' '),
    step: pendingExcelStep(book) ?? projectFlowStep(book,listing),
    keywords: [project.categoryName, project.localName, project.categoryPath, project.localPath],
    phase: listing ? phase + '　·　' + count + ' / 3 栏' : phase,
    pending, archived
  };
}

export function createHistoryView(content, read) {
  // Keep selections across polling, but don't hide newly submitted projects
  // behind filters left over from a previous visit.
  const filters = { tab: 0, market: '', query: '' };
  const details = new WeakMap();
  let selectedId;
  let displayedSummary;
  const root = document.createElement('section');
  root.className = 'history-view';
  root.setAttribute('aria-label', '历史项目列表');
  root.innerHTML = `
    <div class="history-main">
      <div class="history-tabs" role="group" aria-label="项目状态"></div>
      <div class="history-filters">
        <input type="search" id="history-search-input" class="history-search-input" aria-label="搜索历史项目" placeholder="搜索项目名称、类目或编号">
        <select aria-label="筛选市场"><option value="">全部市场</option><option value="BR">巴西</option><option value="MX">墨西哥</option></select>
      </div>
      <div class="history-list">
        <div class="history-columns" aria-hidden="true"><span>项目 / 类目</span><span>市场</span><span>当前阶段</span><span>操作</span></div>
        <div class="gallery"></div>
        <p class="history-search-empty muted" aria-live="polite" hidden></p>
      </div>
      <p class="history-count muted"></p>
    </div>
    <aside class="history-summary" aria-label="所选项目" hidden></aside>`;
  content.replaceChildren(root);
  const gallery = root.querySelector('.gallery');
  const input = root.querySelector('input');
  const market = root.querySelector('select');
  const message = root.querySelector('.history-search-empty');
  const list = root.querySelector('.history-list');
  const countLine = root.querySelector('.history-count');
  const summary = root.querySelector('.history-summary');
  const tabs = labels.map((label, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    const count = document.createElement('span');
    button.append(label, count);
    button.onclick = () => { filters.tab = i; update(); };
    root.querySelector('.history-tabs').append(button);
    return { button, count };
  });
  market.value = filters.market;
  market.onchange = () => { filters.market = market.value; update(); };
  input.value = filters.query;
  input.oninput = () => { filters.query = input.value; update(); };

  function renderSummary() {
    const available = Array.from(gallery.children).filter(card => !card.hidden && details.has(card));
    const selected = available.find(card => details.get(card).id === selectedId) || available[0];
    for (const card of gallery.children) card.classList.toggle('is-selected', card === selected);
    const info = selected && details.get(selected);
    summary.hidden = !info;
    const next = info ? JSON.stringify(info) : '';
    if (next === displayedSummary) return;
    displayedSummary = next;
    summary.replaceChildren();
    if (!info) return;

    const resume = node('section',undefined,'history-resume');
    const title = node('h2', info.name);
    resume.append(node('p', info.archived ? '查看项目' : '继续处理', 'history-eyeline'),title,
      node('p',info.phase,'muted'));
    if (info.step != null) {
      const segments = node('div',undefined,'history-segments');
      segments.setAttribute('aria-hidden','true');
      for (let i = 0; i < 7; i++)
        segments.append(node('span',undefined,(info.archived || i < info.step) ? 'done' : undefined));
      resume.append(segments, node('p', info.archived ? '7 / 7 步已完成' : '第 ' + (info.step + 1) + ' / 7 步','muted'));
    }
    const open = node('a','打开项目','button');
    open.href = info.href;
    const arrow = node('span','↗');
    arrow.setAttribute('aria-hidden','true');
    open.append(arrow);
    resume.append(open);

    const facts = node('section',undefined,'history-facts');
    const fields = node('dl');
    for (const [key,value] of [
      ['目标市场',info.location], ['产品类目',[info.categoryName,info.category].filter(Boolean).join(' · ')],
      ['项目售价',info.price], ['最近更新',info.date]
    ]) fields.append(node('dt',key),node('dd',value || '—'));
    facts.append(node('h2','项目资料'),fields);
    summary.append(resume,facts);
  }

  function update() {
    const query = filters.query.trim().toLowerCase();
    const counts = labels.map(() => 0);
    let shown = 0, loading = 0;
    for (const card of gallery.children) {
      const data = card.dataset;
      const matches = [true, !data.archived, !!data.pending, !!data.archived];
      const inMarket = !filters.market || data.market === filters.market;
      if (inMarket) matches.forEach((match, i) => { if (match) counts[i]++; });
      card.hidden = !(inMarket && matches[filters.tab] && data.search.includes(query));
      if (!card.hidden) shown++;
      if (data.loading) loading++;
    }
    tabs.forEach(({button,count}, i) => {
      button.setAttribute('aria-pressed', String(filters.tab === i));
      count.textContent = counts[i];
    });
    message.hidden = !!shown || !gallery.childElementCount;
    message.textContent = loading ? '正在读取项目资料…' : '没有匹配的历史项目。';
    list.hidden = !gallery.childElementCount;
    countLine.hidden = !gallery.childElementCount;
    countLine.textContent = '共 ' + shown + ' 个项目';
    renderSummary();
  }

  // Show links and task controls immediately. Limit background reads and keep
  // only display fields, never the full workbook or its large history.
  const queue = [];
  let running = 0;
  function drain() {
    while (queue.length && running < 2 && root.isConnected) {
      const { card, item, paint } = queue.shift();
      if (!card.isConnected) continue;
      running++;
      let cached = summaries.get(item.id);
      // Active jobs can update the workbook repeatedly. Read their identity
      // once and refresh the stage only after the job has finished.
      if (!cached || (!item.job && cached.updated !== item.updated)) {
        const result = read(item.id).then(summarize);
        cached = { updated: item.job ? null : item.updated, result };
        summaries.set(item.id, cached);
        if (summaries.size > 200) summaries.delete(summaries.keys().next().value);
      }
      cached.result.then(info => {
        if (card.isConnected) paint(info);
      }).catch(() => {
        if (summaries.get(item.id) === cached) summaries.delete(item.id);
        if (card.isConnected) paint({phase:'暂时无法读取进度'});
      }).finally(() => {
        running--;
        if (card.isConnected) update();
        drain();
      });
    }
  }

  function describe(card, item) {
    const id = item.id || item.title;
    card.dataset.search = id.toLowerCase();
    if (item.creation) {
      card.classList.add('history-creation');
      card.dataset.market = Object.keys(markets).find(k => item.title.endsWith(markets[k])) || '';
      return;
    }
    const link = card.querySelector('a');
    const [heading, note] = link.children;
    const trash = card.querySelector('.trash');
    const error = card.querySelector(':scope > small');
    const identity = node('div',undefined,'history-identity');
    const name = node('a', id, 'history-name');
    name.href = link.getAttribute('href');
    name.title = id;
    function showSummary() {
      selectedId = id;
      renderSummary();
    }
    card.onpointerenter = event => { if (event.pointerType === 'mouse') showSummary(); };
    name.onfocus = showSummary;
    heading.replaceChildren(name);
    const meta = node('span',undefined,'history-meta');
    const marketCell = node('span',undefined,'history-market');
    const phase = node('span',undefined,'history-phase');
    const actions = node('div',undefined,'history-actions');
    const date = item.updated ? dateFormat.format(item.updated) : '';
    link.textContent = '↗';
    identity.append(heading,meta);
    if (item.job) identity.append(note);
    if (error) identity.append(error);
    actions.append(link,trash);
    card.replaceChildren(identity,marketCell,phase,actions);
    function paint(info) {
      const location = markets[info.market] || info.market || '';
      meta.textContent = [info.categoryName || info.category, location, date].filter(Boolean).join(' · ');
      name.textContent = info.name || id;
      marketCell.textContent = location;
      phase.textContent = item.creationError ? '建档异常' : item.job ? '任务进行中' : info.phase;
      link.setAttribute('aria-label', '打开项目：' + name.textContent);
      card.dataset.market = info.market || '';
      card.dataset.search = [id, info.name, location, info.category, ...(info.keywords || [])].join(' ').toLowerCase();
      if (info.archived && !item.job) card.dataset.archived = 'true';
      if (info.pending && !item.job) card.dataset.pending = 'true';
      details.set(card, {...info, id, location, date, name:name.textContent, phase:phase.textContent, href:link.getAttribute('href')});
      delete card.dataset.loading;
    }
    if (!item.updated) {
      paint({phase:'请打开项目核对文件'});
      return;
    }
    paint({phase:'正在读取进度…'});
    card.dataset.loading = 'true';
    queue.push({card, item, paint});
    drain();
  }
  return { gallery, describe, update };
}
