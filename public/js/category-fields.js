const key = value => String(value || '').normalize('NFC').trim().toLowerCase();
let categoryTableRequest;

function readCategoryTable() {
  if (!categoryTableRequest) {
    categoryTableRequest = fetch(new URL('../category-cache.json', import.meta.url))
      .then(response => {
        if (!response.ok) throw Error('读取本地类目表失败（HTTP ' + response.status + '）。');
        return response.json();
      })
      .catch(error => {
        categoryTableRequest = undefined;
        throw error;
      });
  }
  return categoryTableRequest;
}

function categoryField(name, id, onEdit) {
  const field = document.createElement('div');
  field.className = 'field category-field';
  const label = document.createElement('label');
  label.textContent = name;
  const control = document.createElement('div');
  control.className = 'category-control';
  const input = document.createElement('input');
  label.htmlFor = input.id = 'new-' + id;
  input.autocomplete = 'off';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'category-toggle';
  toggle.tabIndex = -1;
  toggle.setAttribute('aria-label', '展开' + name);
  const list = document.createElement('ul');
  list.id = input.id + '-options';
  list.className = 'category-options';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', name + '候选');
  list.hidden = true;
  input.setAttribute('aria-controls', list.id);
  const note = document.createElement('small');
  note.id = input.id + '-note';
  note.className = 'category-note';
  note.setAttribute('role', 'status');
  control.append(input, toggle, list);
  field.append(label, control, note);

  let options = [], visible = [], selected, active = -1, showAll = false;
  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }
  function setSelection(option) {
    selected = option;
    input.classList.add('has-selection');
    input.value = option.detail || option.title;
  }
  function choose(option) {
    setSelection(option);
    close();
    input.setCustomValidity('');
    onEdit();
    input.dispatchEvent(new Event('change', {bubbles:true}));
  }
  function render() {
    const query = showAll ? '' : key(input.value);
    const matches = query ? options.filter(option => option.terms.some(term => term.includes(query))) : options;
    visible = matches.slice(0, 80);
    list.replaceChildren();
    input.removeAttribute('aria-activedescendant');
    active = -1;
    for (const [index, option] of visible.entries()) {
      const li = document.createElement('li');
      li.id = list.id + '-' + index;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.append(document.createTextNode(option.title));
      const detail = document.createElement('small');
      detail.textContent = option.detail;
      li.append(detail);
      li.onclick = () => choose(option);
      list.append(li);
    }
    if (!visible.length || matches.length > visible.length) {
      const hint = document.createElement('li');
      hint.setAttribute('role', 'presentation');
      hint.className = 'category-hint';
      hint.textContent = visible.length ? '继续输入可缩小范围。' : note.textContent || '没有匹配的' + name + '。';
      list.append(hint);
    }
    list.scrollTop = 0;
  }
  function open(all) {
    showAll = all;
    render();
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  input.addEventListener('input', () => {
    selected = undefined;
    input.classList.remove('has-selection');
    input.setCustomValidity('');
    onEdit();
    open(false);
  });
  input.addEventListener('click', () => { if (list.hidden) open(Boolean(selected)); });
  input.addEventListener('blur', close);
  // Keep focus in the textbox while a pointer picks an option or toggles the list.
  control.addEventListener('mousedown', event => {
    if (event.target !== input) event.preventDefault();
  });
  toggle.onclick = () => {
    input.focus();
    if (list.hidden) open(true);
    else close();
  };
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault();
      close();
    } else if (event.key === 'Enter' && !list.hidden) {
      event.preventDefault();
      if (active >= 0) choose(visible[active]);
      else if (visible.length === 1) choose(visible[0]);
      else close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) open(Boolean(selected));
      if (!visible.length) return;
      if (active >= 0) list.children[active].setAttribute('aria-selected', 'false');
      active = event.key === 'ArrowDown' ? Math.min(active + 1, visible.length - 1) :
        active < 0 ? visible.length - 1 : Math.max(0, active - 1);
      const item = list.children[active];
      item.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', item.id);
      item.scrollIntoView({block:'nearest'});
    }
  });
  return {
    field, input, note,
    get value() { return selected?.value || input.value.trim(); },
    setOptions(next, message = '') {
      options = next;
      if (selected) {
        const current = next.find(option => option.value === selected.value);
        if (current) setSelection(current);
      }
      note.textContent = message;
      if (!list.hidden) render();
    },
    reset() {
      close();
      selected = undefined;
      input.classList.remove('has-selection');
      input.value = '';
      input.setCustomValidity('');
      input.removeAttribute('aria-invalid');
      const error = field.querySelector('.field-error');
      if (error) error.textContent = '';
      this.setOptions([]);
    }
  };
}

export function newCategoryFields(market, leaf) {
  let table, loading = false, roots = [], previousMarket = '', scope = '', ambiguousLeaves;
  let rootWhenLeafWasTyped = '';
  const root = categoryField('首级类目', 'root-category', updateRoot);

  function clearLeaf() {
    rootWhenLeafWasTyped = '';
    leaf.value = '';
    leaf.setCustomValidity('');
    leaf.removeAttribute('aria-invalid');
    const error = leaf.parentElement.querySelector('.field-error');
    if (error) error.textContent = '';
  }
  leaf.addEventListener('input', () => {
    rootWhenLeafWasTyped = key(root.value);
    leaf.setCustomValidity('');
  });

  function updateRoot() {
    const typed = key(root.value);
    const match = typed && roots.find(row => [row.rootName, row.rootLocalName].some(value => key(value) === typed));
    const nextScope = match?.rootName || '';
    ambiguousLeaves = market.value ? match?.ambiguousLeaves : undefined;
    if (!scope && rootWhenLeafWasTyped && typed !== rootWhenLeafWasTyped) clearLeaf();
    if (scope === nextScope) return;
    if (scope) clearLeaf();
    scope = nextScope;
  }
  async function loadRoots() {
    if (!table) {
      if (loading) return;
      loading = true;
      root.setOptions([], '正在读取首级类目…');
      try {
        table = await readCategoryTable();
      } catch (error) {
        root.setOptions([], '首级类目可手动填写。' + error.message);
        return;
      } finally {
        loading = false;
      }
    }
    roots = market.value ? table[market.value] : [...table.br, ...table.mx];
    const names = new Map();
    for (const {rootName, rootLocalName} of roots) {
      if (!names.has(rootName)) names.set(rootName, new Set());
      if (rootLocalName) names.get(rootName).add(rootLocalName);
    }
    root.setOptions([...names].map(([name, localNames]) => ({
      value:name, title:name, detail:[...localNames].join(' / '), terms:[name, ...localNames].map(key)
    })));
    updateRoot();
  }
  root.input.addEventListener('focus', () => {
    if (!table) loadRoots();
  });
  market.addEventListener('change', () => {
    if (previousMarket && previousMarket !== market.value) {
      root.reset();
      clearLeaf();
    }
    previousMarket = market.value;
    scope = '';
    roots = [];
    ambiguousLeaves = undefined;
    loadRoots();
  });
  return {
    root,
    validate() {
      root.input.setCustomValidity(market.value && roots.length && root.value && !scope ? '请选择或输入当前市场的完整首级类目名称。' : '');
      const query = key(leaf.value);
      const matches = ambiguousLeaves && Object.hasOwn(ambiguousLeaves, query) ? ambiguousLeaves[query] : [];
      const choices = matches.map(([id, path]) => path + '（' + id + '）');
      leaf.setCustomValidity(choices.length ? '此首级下有同名末级类目，请输入完整路径或 ID。' + choices.join('；') : '');
    }
  };
}
