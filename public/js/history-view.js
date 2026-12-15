import { confirmedOwnListing } from './case-panel.js';
import { stageLabels } from './job-labels.js';

const markets = { BR: '巴西', MX: '墨西哥' };
const labels = ['全部', '进行中', '待确认', '已入库'];
const summaries = new Map();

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
  if (listing) phase = archived ? '文案已入库' : '本品入库';
  else if (project.paused) phase = '调研已暂停';
  else if (book.externalDirty || book.pendingChanges) phase = '待核对 Excel 修改';
  else if (flow === 'complete') phase = '待确认文案';
  return {
    name: project.name, market: project.market.toUpperCase(), category: project.categoryId,
    keywords: [project.categoryName, project.localName, project.categoryPath, project.localPath],
    phase: listing ? phase + '　·　' + count + ' / 3 栏' : phase,
    pending, archived
  };
}

export function createHistoryView(content, read) {
  // Keep selections across polling, but don't hide newly submitted projects
  // behind filters left over from a previous visit.
  const filters = { tab: 0, market: '', query: '' };
  const root = document.createElement('section');
  root.className = 'history-view';
  root.setAttribute('aria-label', '历史项目列表');
  root.innerHTML = `
    <div class="history-filters">
      <div class="history-tabs" role="group" aria-label="项目状态"></div>
      <select aria-label="筛选市场"><option value="">全部市场</option><option value="BR">巴西</option><option value="MX">墨西哥</option></select>
    </div>
    <div class="history-search-bar">
      <svg class="history-search-icon" aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="6"/><path d="m12.5 12.5 5 5"/></svg>
      <input type="search" id="history-search-input" class="history-search-input" aria-label="搜索历史项目" placeholder="搜索产品、项目编号或类目">
    </div>
    <div class="gallery"></div>
    <p class="history-search-empty muted" aria-live="polite" hidden></p>`;
  content.replaceChildren(root);
  const gallery = root.querySelector('.gallery');
  const input = root.querySelector('input');
  const market = root.querySelector('select');
  const message = root.querySelector('.history-search-empty');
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
    const heading = card.querySelector('h2');
    const meta = document.createElement('span');
    meta.className = 'history-meta';
    const phase = document.createElement('span');
    phase.className = 'history-phase';
    heading.before(meta);
    heading.after(phase);
    function paint(info) {
      const location = markets[info.market] || info.market;
      meta.textContent = [info.category, location].filter(Boolean).join('　/　');
      heading.textContent = info.name || id;
      phase.textContent = item.creationError ? '建档异常' : item.job ? '任务进行中' : info.phase;
      card.dataset.market = info.market || '';
      card.dataset.search = [id, info.name, location, info.category, ...(info.keywords || [])].join(' ').toLowerCase();
      if (info.name && !card.querySelector('.history-id')) {
        const code = document.createElement('small');
        code.className = 'history-id';
        code.textContent = id;
        code.title = id;
        phase.after(code);
      }
      if (info.archived && !item.job) card.dataset.archived = 'true';
      if (info.pending && !item.job) card.dataset.pending = 'true';
      delete card.dataset.loading;
    }
    if (!item.updated) {
      paint({phase:'请打开项目核对文件'});
      return;
    }
    card.dataset.loading = 'true';
    phase.textContent = '正在读取进度…';
    queue.push({card, item, paint});
    drain();
  }
  return { gallery, describe, update };
}
