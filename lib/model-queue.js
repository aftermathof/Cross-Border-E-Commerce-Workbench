import { randomUUID } from 'node:crypto';

export const defaultLimits = {total:12, Codex:6, Antigravity:6, render:6};

function configuredLimits() {
  return Object.fromEntries(Object.entries(defaultLimits).map(([key,fallback])=>{
    const name = 'WORKBENCH_CONCURRENCY_' + key.toUpperCase();
    const value = Number(process.env[name]);
    if (Number.isSafeInteger(value) && value > 0) return [key,value];
    if (process.env[name]) console.warn(name+' 需要正整数，已使用默认值 '+fallback);
    return [key,fallback];
  }));
}

// Only explicit upstream pressure affects scheduling. Never retry a request here.
export function throttled(error) {
  return error?.rateLimited === true || error?.status === 429 || error?.statusCode === 429 || error?.code === 'AGY_QUOTA' ||
    /\b429\b|too many requests|rate[ _-]?limit(?:ed| exceeded)?\b|RESOURCE_EXHAUSTED|(?:usage limit|quota) (?:reached|exceeded)|hit your usage limit|too many concurrent requests|quota exhausted|没有可用容量（503）|请求过于频繁|触发限流/iu.test(error?.message || '');
}

export function createScheduler(limits = defaultLimits, now = Date.now) {
  const queue = [];
  const providers = new Map(['Codex','Antigravity'].map(name=>
    [name,{active:0, limit:limits[name], max:limits[name], recoverAt:0}]));
  let active = 0, renders = 0;
  function drain() {
    while (active < limits.total) {
      // Oldest eligible request wins. A saturated provider or render pool cannot block other work.
      const index = queue.findIndex(({pool,render})=>
        pool.active < pool.limit && (!render || renders < limits.render));
      if (index < 0) return;
      const [{pool,render,grant}] = queue.splice(index,1);
      active++;
      pool.active++;
      if (render) renders++;
      grant(result=>{
        active--;
        pool.active--;
        if (render) renders--;
        const time = now();
        if (result === 'limited') {
          pool.limit = Math.max(1, Math.floor(pool.limit / 2));
          pool.recoverAt = time + 30000;
        } else if (result === 'ok' && pool.limit < pool.max && time >= pool.recoverAt) {
          pool.limit++;
          pool.recoverAt = time + 30000;
        }
        drain();
      });
    }
  }
  function acquire(provider,render,owner) {
    const pool = providers.get(provider);
    if (!pool) throw Error('未知模型提供方 '+provider);
    return new Promise(grant=>{
      queue.push({pool,render,grant,owner});
      drain();
    });
  }
  function cancel(owner) {
    for (let i=queue.length-1;i>=0;i--) {
      if (queue[i].owner === owner) queue.splice(i,1)[0].grant(null);
    }
  }
  function snapshot() {
    const status = {active, limit:limits.total, waiting:queue.length,
      render:{active:renders,limit:limits.render}};
    for (const [name,{active,limit,max}] of providers) status[name] = {active,limit,max};
    return status;
  }
  return {acquire,cancel,snapshot};
}

const scheduler = createScheduler(configuredLimits());
export const modelStatus = scheduler.snapshot;

// Collection workers lease capacity from the same server as writing and image tasks.
export function coordinateModels(child, shared = scheduler) {
  const leases = new Map();
  let closed = false;
  child.once('disconnect', () => {
    closed = true;
    shared.cancel(child);
    for (const release of leases.values()) release();
    leases.clear();
  });
  child.on('message', async ({reserveModel, releaseModel, provider, render, result}) => {
    if (releaseModel) {
      const release = leases.get(releaseModel);
      leases.delete(releaseModel);
      release?.(result);
    }
    if (!reserveModel || closed) return;
    const release = await shared.acquire(provider || 'Antigravity',render,child);
    if (!release) return;
    if (closed || !child.connected) return release();
    leases.set(reserveModel,release);
    child.send({modelReady:reserveModel}, error => {
      if (error && leases.delete(reserveModel)) release();
    });
  });
}

const waiting = new Map();
let parentManaged = false;
export function useParentScheduler() {
  process.on('message', ({modelReady}) => {
    waiting.get(modelReady)?.();
    waiting.delete(modelReady);
  });
  parentManaged = true;
}

async function reserve(provider,render) {
  if (!parentManaged) return scheduler.acquire(provider,render);
  const id = randomUUID();
  await new Promise(resolve => {
    waiting.set(id,resolve);
    process.send({reserveModel:id,provider,render});
  });
  return result => { if (process.connected) process.send({releaseModel:id,result}); };
}

export async function runModel(provider, render, operation) {
  const release = await reserve(provider,render);
  let result = 'ok';
  try { return await operation(); }
  catch (error) {
    result = throttled(error) ? 'limited' : 'failed';
    throw error;
  } finally { release(result); }
}
