/* In-page find (Ctrl+F) that also searches input/textarea contents.
   WebView2/Chrome find walks text nodes only, and Pake's own panel skips
   input/textarea/select outright, so prompt boxes were unsearchable. Pake yields
   when the page preventDefaults the shortcut, so this capture-phase handler wins. */
const PANEL_CLASS = 'page-find';
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
const SKIPPED_INPUTS = new Set(['password', 'file', 'hidden', 'checkbox', 'radio', 'submit', 'button', 'reset']);
const MAX_MATCHES = 2000;
const MATCH_HIGHLIGHT = 'find-match';
const ACTIVE_HIGHLIGHT = 'find-active';

function skippedText(element) {
  for (let current = element; current; current = current.parentElement) {
    if (SKIP_TAGS.has(current.tagName) || current.hidden ||
        current.getAttribute('aria-hidden') === 'true' ||
        current.classList.contains(PANEL_CLASS)) return true;
  }
  return false;
}

function searchableControl(control) {
  if (!control.isConnected || control.closest('.' + PANEL_CLASS)) return false;
  if (SKIPPED_INPUTS.has(control.type)) return false;
  return control.getClientRects().length > 0;
}

function collect(value) {
  const needle = value.toLocaleLowerCase();
  const found = [];
  if (!needle) return found;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && found.length < MAX_MATCHES; node = walker.nextNode()) {
    if (!node.nodeValue || skippedText(node.parentElement)) continue;
    const text = node.nodeValue.toLocaleLowerCase();
    for (let at = text.indexOf(needle); at !== -1 && found.length < MAX_MATCHES; at = text.indexOf(needle, at + needle.length)) {
      found.push({ node, start: at, end: at + needle.length });
    }
  }
  for (const control of document.querySelectorAll('textarea, input')) {
    if (found.length >= MAX_MATCHES) break;
    if (!searchableControl(control)) continue;
    const text = String(control.value || '').toLocaleLowerCase();
    for (let at = text.indexOf(needle); at !== -1 && found.length < MAX_MATCHES; at = text.indexOf(needle, at + needle.length)) {
      found.push({ el: control, start: at, end: at + needle.length });
    }
  }
  return found;
}

function rangeOf(match) {
  const range = document.createRange();
  range.setStart(match.node, match.start);
  range.setEnd(match.node, match.end);
  return range;
}

export function initFindInPage() {
  if (window.__workbenchFind) return;
  window.__workbenchFind = true;

  let matches = [];
  let active = -1;
  let previousFocus = null;
  let timer = 0;

  const panel = document.createElement('div');
  panel.className = PANEL_CLASS;
  panel.hidden = true;
  panel.setAttribute('role', 'search');

  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = '查找，含输入框内容';
  input.setAttribute('aria-label', '在当前页面查找');
  input.className = 'page-find-input';

  const counter = document.createElement('span');
  counter.className = 'page-find-counter';
  counter.setAttribute('aria-live', 'polite');

  const action = (label, title, onClick) => {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = label;
    control.title = title;
    control.setAttribute('aria-label', title);
    control.onclick = onClick;
    return control;
  };
  const previous = action('↑', '上一个 (Shift+Enter)', () => step(-1));
  const next = action('↓', '下一个 (Enter)', () => step(1));
  const closeButton = action('×', '关闭 (Esc)', () => close());
  panel.append(input, counter, previous, next, closeButton);
  document.body.append(panel);

  function supported() {
    return Boolean(window.CSS && CSS.highlights && typeof Highlight === 'function');
  }

  // Highlights never touch the DOM: the workbench re-renders its panels on every
  // save, and <mark> wrapping would be thrown away or corrupt its own nodes.
  function paint() {
    if (!supported()) return;
    CSS.highlights.delete(MATCH_HIGHLIGHT);
    CSS.highlights.delete(ACTIVE_HIGHLIGHT);
    const ranges = matches.filter(match => match.node?.isConnected).map(rangeOf);
    if (ranges.length) CSS.highlights.set(MATCH_HIGHLIGHT, new Highlight(...ranges));
    if (matches[active]?.node?.isConnected) {
      CSS.highlights.set(ACTIVE_HIGHLIGHT, new Highlight(rangeOf(matches[active])));
    }
  }

  function reveal() {
    for (const hit of document.querySelectorAll('.page-find-hit')) hit.classList.remove('page-find-hit');
    const match = matches[active];
    if (!match) return;
    if (match.el) {
      match.el.scrollIntoView({ block: 'center' });
      // Never take focus: the panel keeps it so the next keystroke keeps refining
      // the query. Value text cannot be highlighted, so the box is outlined instead.
      match.el.classList.add('page-find-hit');
      try { match.el.setSelectionRange(match.start, match.end); } catch { /* number/email inputs have no selection */ }
      return;
    }
    // scrollIntoView on the parent also handles the panel's own scroll containers.
    match.node.parentElement?.scrollIntoView({ block: 'center' });
  }

  function sync() {
    counter.textContent = (matches.length ? active + 1 : 0) + '/' + matches.length;
  }

  function search(value) {
    matches = collect(value);
    active = matches.length ? 0 : -1;
    paint();
    reveal();
    sync();
    return matches.length;
  }

  // Re-read on every step: the panel may have re-rendered since the last search.
  function step(delta) {
    matches = collect(input.value);
    if (!matches.length) { active = -1; paint(); sync(); return; }
    const from = active < 0 || active >= matches.length ? 0 : active;
    active = (from + delta + matches.length) % matches.length;
    paint();
    reveal();
    sync();
  }

  function open() {
    if (panel.hidden) previousFocus = document.activeElement;
    panel.hidden = false;
    input.focus();
    input.select();
    if (input.value) search(input.value);
    else { matches = []; active = -1; paint(); sync(); }
  }

  function close() {
    panel.hidden = true;
    clearTimeout(timer);
    matches = [];
    active = -1;
    paint();
    sync();
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    previousFocus = null;
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => search(input.value), 120);
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
  });

  // Capture phase: Pake listens on window in the bubble phase and stands down on
  // defaultPrevented, and a plain browser suppresses its own find bar the same way.
  window.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'f' && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      open();
    } else if (key === 'g' && !panel.hidden) {
      event.preventDefault();
      event.stopPropagation();
      step(event.shiftKey ? -1 : 1);
    }
  }, true);
}
