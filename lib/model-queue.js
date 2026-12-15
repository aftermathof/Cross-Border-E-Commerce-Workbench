import { randomUUID } from 'node:crypto';

// The web server owns the budget, including work delegated to collection processes.
const queue = [];
let active = 0;
let renders = 0;
function drain() {
  while (active < 4) {
    const index = queue.findIndex(item => !item.render || renders < 2);
    if (index < 0) return;
    const [item] = queue.splice(index,1);
    active++;
    if (item.render) renders++;
    item.grant(() => {
      active--;
      if (item.render) renders--;
      drain();
    });
  }
}

function acquire(render) {
  return new Promise(grant => {
    queue.push({render,grant});
    drain();
  });
}

export function coordinateModels(child) {
  const leases = new Map();
  let closed = false;
  child.once('disconnect', () => {
    closed = true;
    for (const release of leases.values()) release();
    leases.clear();
  });
  child.on('message', async ({reserveModel, releaseModel}) => {
    if (releaseModel) {
      const release = leases.get(releaseModel);
      leases.delete(releaseModel);
      release?.();
    }
    if (!reserveModel) return;
    const release = await acquire(false);
    if (closed || !child.connected) return release();
    leases.set(reserveModel,release);
    child.send({modelReady:reserveModel}, error => {
      if (error && leases.delete(reserveModel)) release();
    });
  });
}

const waiting = new Map();
export function useParentScheduler() {
  process.on('message', ({modelReady}) => {
    waiting.get(modelReady)?.();
    waiting.delete(modelReady);
  });
  parentManaged = true;
}
let parentManaged = false;
export async function runModel(operation, render = false) {
  if (parentManaged) {
    const id = randomUUID();
    await new Promise(resolve => {
      waiting.set(id,resolve);
      process.send({reserveModel:id});
    });
    try { return await operation(); }
    finally { if (process.connected) process.send({releaseModel:id}); }
  }
  const release = await acquire(render);
  try { return await operation(); }
  finally { release(); }
}
