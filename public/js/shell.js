/* Integrated frameless topbar, unified collapsible sidebar, and in-history search */
import { initFindInPage } from './find-in-page.js';

const COLLAPSED_KEY = 'workbench.sidebarCollapsed';
const $ = (s) => document.querySelector(s);

// History now filters its own cards by status, market and query together.
const projectSearch = new Map([['#images', '']]);

function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  const btn = $('#tb-toggle-sidebar');
  if (btn) btn.setAttribute('aria-expanded', String(!collapsed));
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {}
}

function setupSidebarResize() {
  const sidebar = $('#app-sidebar');
  const handle = $('#sidebar-resizer');
  const root = document.documentElement;
  let drag;

  function limits() {
    return [150, Math.min(420, Math.floor(window.innerWidth * 0.42))];
  }

  function syncWidth() {
    const [min, max] = limits();
    handle.setAttribute('aria-valuemin', min);
    handle.setAttribute('aria-valuemax', max);
    handle.setAttribute('aria-valuenow', sidebar.offsetWidth);
  }

  function setWidth(width) {
    const [min, max] = limits();
    root.style.setProperty('--sidebar-custom', Math.min(max, Math.max(min, width)) + 'px');
    syncWidth();
  }

  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, width: sidebar.offsetWidth };
    document.body.classList.add('sidebar-resizing');
  });
  handle.addEventListener('pointermove', event => {
    if (drag?.id === event.pointerId) setWidth(drag.width + event.clientX - drag.x);
  });
  handle.addEventListener('lostpointercapture', event => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    document.body.classList.remove('sidebar-resizing');
  });
  handle.addEventListener('keydown', event => {
    const width = sidebar.offsetWidth;
    const [min, max] = limits();
    const destination = { ArrowLeft: width - 10, ArrowRight: width + 10, Home: min, End: max }[event.key];
    if (destination === undefined) return;
    event.preventDefault();
    setWidth(destination);
  });
  handle.addEventListener('dblclick', () => {
    root.style.removeProperty('--sidebar-custom');
    syncWidth();
  });
  window.addEventListener('resize', syncWidth);
  syncWidth();
}

function getCurrentProjectId() {
  const hash = location.hash || '';
  if (!hash.startsWith('#project/')) return null;
  try {
    return decodeURIComponent(hash.slice(9));
  } catch {
    return null;
  }
}

function syncTopbarTitle() {
  const titleEl = $('#tb-title');
  if (!titleEl) return;
  const projectId = getCurrentProjectId();
  if (projectId) titleEl.textContent = projectId;
  else if (location.hash === '#history') titleEl.textContent = '历史项目 · 跨境电商工作台';
  else if (location.hash === '#images' || location.hash.startsWith('#images/')) titleEl.textContent = '生图工作台 · 跨境电商工作台';
  else titleEl.textContent = '跨境电商工作台';
}

function filterProjects(gallery, emptyEl, query) {
  const q = query.trim().toLowerCase();
  const cards = Array.from(gallery.querySelectorAll('.history-card'));
  let shown = 0;
  for (const card of cards) {
    const text = (card.querySelector('h2')?.textContent || card.textContent || '').toLowerCase();
    const match = !q || text.includes(q);
    card.hidden = !match;
    if (match) shown++;
  }
  if (emptyEl) {
    emptyEl.hidden = !(q && cards.length > 0 && shown === 0);
  }
}

function mountProjectSearch() {
  const route = location.hash;
  if (!projectSearch.has(route)) return;
  const label = route === '#images' ? '生图项目' : '历史项目';
  const content = $('#content');
  const gallery = content?.querySelector('.gallery');
  if (!content || !gallery) return;

  let bar = content.querySelector('.history-search-bar');
  let emptyEl = content.querySelector('.history-search-empty');

  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'history-search-bar';

    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 18 18');
    icon.setAttribute('width', '15');
    icon.setAttribute('height', '15');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '1.6');
    icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('stroke-linejoin', 'round');
    icon.setAttribute('aria-hidden', 'true');
    icon.classList.add('history-search-icon');
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '4.75');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', '11.6');
    line.setAttribute('y1', '11.6');
    line.setAttribute('x2', '15');
    line.setAttribute('y2', '15');
    icon.append(circle, line);

    const input = document.createElement('input');
    input.type = 'search';
    input.id = route === '#images' ? 'image-project-search-input' : 'history-search-input';
    input.className = 'history-search-input';
    input.placeholder = '搜索' + label + '…';
    input.setAttribute('aria-label', '搜索' + label);
    input.value = projectSearch.get(route);

    bar.append(icon, input);
    content.insertBefore(bar, gallery);

    emptyEl = document.createElement('p');
    emptyEl.className = 'history-search-empty muted';
    emptyEl.textContent = '没有匹配的' + label + '。';
    emptyEl.hidden = true;
    gallery.after(emptyEl);

    input.addEventListener('input', () => {
      projectSearch.set(route, input.value);
      filterProjects(gallery, emptyEl, input.value);
    });
  }

  filterProjects(gallery, emptyEl, projectSearch.get(route));
}

function setupDesktopWindowControls() {
  const pakeWin = window.__PAKE_NATIVE__?.window?.getCurrentWindow?.();
  if (!pakeWin) return;

  document.body.classList.add('is-pake-desktop');
  const controls = $('#tb-win-controls');
  if (controls) controls.hidden = false;

  const drag = $('#tb-drag');
  if (drag) {
    drag.addEventListener('mousedown', (e) => {
      if (e.buttons === 1 && e.detail === 1) {
        e.preventDefault();
        pakeWin.startDragging().catch(() => {});
      }
    });
    drag.addEventListener('dblclick', () => {
      pakeWin.toggleMaximize().catch(() => {});
    });
  }

  $('#tb-min')?.addEventListener('click', () => pakeWin.minimize().catch(() => {}));
  $('#tb-max')?.addEventListener('click', () => pakeWin.toggleMaximize().catch(() => {}));
  $('#tb-close')?.addEventListener('click', () => pakeWin.close().catch(() => {}));
}

function initShell() {
  initFindInPage();
  setSidebarCollapsed(localStorage.getItem(COLLAPSED_KEY) === '1');
  setupSidebarResize();

  $('#tb-toggle-sidebar')?.addEventListener('click', () => {
    setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
  });
  $('#tb-back')?.addEventListener('click', () => history.back());
  $('#tb-forward')?.addEventListener('click', () => history.forward());
  $('#tb-reload')?.addEventListener('click', () => location.reload());

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
    }
  });

  window.addEventListener('hashchange', () => {
    syncTopbarTitle();
    mountProjectSearch();
  });

  const content = $('#content');
  if (content) {
    new MutationObserver(() => mountProjectSearch()).observe(content, { childList: true });
  }

  setupDesktopWindowControls();
  syncTopbarTitle();
  mountProjectSearch();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initShell, { once: true });
} else {
  initShell();
}
