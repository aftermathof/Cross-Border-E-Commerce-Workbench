/* Integrated frameless topbar, unified collapsible sidebar, and in-history search */
import { initFindInPage } from './find-in-page.js';

const COLLAPSED_KEY = 'workbench.sidebarCollapsed';
const $ = (s) => document.querySelector(s);

// History now filters its own cards by status, market and query together.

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

  window.addEventListener('hashchange', syncTopbarTitle);

  setupDesktopWindowControls();
  syncTopbarTitle();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initShell, { once: true });
} else {
  initShell();
}
