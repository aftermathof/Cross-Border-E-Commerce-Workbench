import { referenceCategory } from './image-categories.js';

// Only unacknowledged edits are kept in this tab. The workbook remains authoritative.
const active = new Map();
const storageKey = id => 'workbench.reference-selection.' + encodeURIComponent(id);

export function forgetReferenceSelection(id) {
  active.get(id)?.clear();
  sessionStorage.removeItem(storageKey(id));
}

export function referenceSelection(id, api, post, endpoint) {
  if (active.has(id)) return active.get(id);
  const key = storageKey(id);
  let restored;
  try { restored = JSON.parse(sessionStorage.getItem(key)); } catch { /* No usable edits. */ }
  const pending = new Map();
  for (const item of Array.isArray(restored) ? restored : []) {
    if (typeof item?.refId !== 'string') continue;
    if (item.category !== undefined) {
      const category = referenceCategory(item.category);
      if (category) item.category = category;
      else delete item.category;
    }
    if (item.category !== undefined || typeof item.selected === 'boolean') pending.set(item.refId,item);
  }
  let timer, refreshBeforeRetry = false, confirmRestored = pending.size > 0;
  function persist() {
    if (pending.size) {
      active.set(id,queue);
      sessionStorage.setItem(key,JSON.stringify([...pending.values()]));
    } else {
      if (active.get(id) === queue) active.delete(id);
      sessionStorage.removeItem(key);
    }
  }
  const queue = {
    book:null, running:null, error:'', notify:() => {},
    get count() { return pending.size; },
    apply(ref) {
      const change = pending.get(ref.id);
      return change ? {...ref,...change} : ref;
    },
    edit(book, refId, patch) {
      if (!queue.running) queue.book = book;
      pending.set(refId,{...pending.get(refId),refId,...patch});
      queue.error = '';
      persist();
      if (!queue.running) {
        clearTimeout(timer);
        timer = setTimeout(() => queue.flush().catch(() => {}),300);
      }
    },
    clear() {
      clearTimeout(timer);
      pending.clear();
      persist();
    },
    flush() {
      clearTimeout(timer);
      if (queue.running) return queue.running;
      if (!pending.size) return Promise.resolve(queue.book);
      queue.error = '';
      queue.running = drain().catch(error => {
        queue.error = error.message;
        refreshBeforeRetry = true;
        throw error;
      }).finally(() => {
        queue.running = null;
        queue.notify();
      });
      queue.notify();
      return queue.running;
    }
  };
  if (pending.size) active.set(id,queue);
  return queue;

  async function drain() {
    let conflicts = 0;
    const confirmPending = refreshBeforeRetry || confirmRestored;
    if (refreshBeforeRetry) {
      queue.book = await api(endpoint+'/workbook');
      queue.notify(queue.book,true);
      refreshBeforeRetry = false;
    }
    while (pending.size) {
      const batch = [...pending.values()].slice(0,256);
      const changes = [];
      const refs = new Map(queue.book.refs.map(ref => [ref.id,ref]));
      for (const patch of batch) {
        const ref = refs.get(patch.refId);
        if (!ref) continue;
        const category = patch.category ?? ref.category;
        const selected = patch.selected ?? (ref.selected !== false);
        if (confirmPending || category !== ref.category || selected !== (ref.selected !== false))
          changes.push({refId:ref.id,category,selected});
      }
      try {
        if (changes.length) queue.book = await post(endpoint,{
          action:'setReferences', choices:changes, revision:queue.book.revision
        });
      } catch (error) {
        if (error.status !== 409 || !/正在处理图片|生图资料已有更新/u.test(error.message) || conflicts++ >= 1) throw error;
        // Rebase only the fields this tab edited onto the latest saved project.
        if (/正在处理图片/u.test(error.message)) {
          while ((await api(endpoint+'/activity',{cache:'no-store'})).activity)
            await new Promise(resolve => setTimeout(resolve,600));
        }
        queue.book = await api(endpoint+'/workbook');
        queue.notify(queue.book,true);
        continue;
      }
      conflicts = 0;
      for (const patch of batch)
        if (pending.get(patch.refId) === patch) pending.delete(patch.refId);
      persist();
      queue.notify(queue.book);
    }
    confirmRestored = false;
    return queue.book;
  }
}
