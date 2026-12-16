const node = (tag, text) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
};
const icons = {
  studio: '<rect x="6" y="3" width="15" height="15" rx="1"/><path d="M3 7v14h14M6 15l5-5 4 4 2-2 4 4"/><circle cx="16" cy="7" r="1"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>'
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = icons[name];
  return svg;
}

const dockSize = new ResizeObserver(entries => {
  for (const {target} of entries) {
    if (target.isConnected)
      document.documentElement.style.setProperty('--project-dock-height', target.offsetHeight + 'px');
  }
});

export function projectFlowStep({project, stages}, listing) {
  if (project.flow === 'points' && stages.selling?.status !== 'confirmed' && !stages.points) return 3;
  return { keywords:1, title:2, selling:3, points:4, description:5, complete:listing ? 6 : 5 }[project.flow] ?? 1;
}

export function pendingExcelStep({stages}) {
  if (stages.title?.excelEdited) return 2;
  if (stages.points?.excelEdited) return 4;
  if (stages.description?.excelEdited) return 5;
}

export function clearProjectNavigation() {
  document.querySelector('.project-tools')?.remove();
  document.querySelector('#page-header .history-back')?.remove();
  document.querySelector('#main').classList.remove('project-page');
  dockSize.disconnect();
  document.documentElement.style.removeProperty('--project-dock-height');
}

export function projectNavigation({book, steps, step, available, canRender, select}) {
  document.querySelector('#main').classList.add('project-page');
  const header = document.querySelector('#page-header');
  if (!header.querySelector('.history-back')) {
    const back = node('a','← 返回历史项目');
    back.href = '#history';
    back.className = 'history-back';
    header.prepend(back);
  }
  const tools = node('div');
  tools.className = 'project-tools actions';
  const studio = node(canRender ? 'a' : 'button', '生图工作台');
  studio.prepend(icon('studio'));
  if (canRender) {
    studio.href = '#images/' + encodeURIComponent(book.id);
    studio.className = 'button';
  } else {
    studio.disabled = true;
    studio.title = '确认标题、五点描述和详细描述后开放';
  }
  tools.append(studio);
  header.querySelector('.project-tools')?.remove();
  document.querySelector('#actions').before(tools);

  const bar = document.querySelector('#steps');
  const stages = [null,'keywords','title','selling','points','description'];
  steps.forEach((name, index) => {
    const item = bar.children[index];
    item.removeAttribute('aria-current');
    const done = index === 0 || book.stages[stages[index]]?.status === 'confirmed';
    item.classList.toggle('done',done);
    const button = node('button');
    button.dataset.step = index;
    button.disabled = index > available;
    button.setAttribute('aria-label','第 ' + (index+1) + ' 步 ' + name);
    if (button.disabled) button.title = '完成前序步骤后开放';
    if (index === step) button.setAttribute('aria-current','step');
    const number = node('span',String(index+1).padStart(2,'0'));
    button.append(done ? icon('check') : number, name);
    button.onclick = () => {
      if (index === step || index > available) return;
      select(index);
      bar.querySelector('button[aria-current]')?.focus({preventScroll:true});
    };
    item.replaceChildren(button);
  });
  const selected = bar.children[step];
  bar.scrollLeft += selected.getBoundingClientRect().left - bar.getBoundingClientRect().left
    - (bar.clientWidth - selected.offsetWidth) / 2;
}

// Keep the real confirmation controls, including disabled states and draft handlers.
// Earlier actions (supplements, optimizations) stay with their respective fields.
export function pinProjectAction(content) {
  dockSize.disconnect();
  const rows = content.querySelectorAll('.layout > div > .confirmation-actions, .layout > div > .panel > .confirmation-actions');
  const row = Array.from(rows).findLast(el => el.querySelector(':scope > button.primary'));
  if (!row || row.classList.contains('own-archive-actions')) return;
  row.classList.add('project-dock');
  dockSize.observe(row);
}
