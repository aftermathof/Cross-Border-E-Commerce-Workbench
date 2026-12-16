import { fork } from 'node:child_process';
import { coordinateModels } from './model-queue.js';
import { forwardTraces } from './run-trace.js';
import { selectedModel } from './model-choice.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CollectionPages } from './browser.js';
import { execute } from '../skills/mercado-workbench/scripts/run.js';

const bridge = new URL('../skills/mercado-workbench/scripts/bridge.js', import.meta.url);
const collectionActions = new Set(['create', 'collect', 'retry', 'skip', 'resumeSource', 'supply']);

export async function runWorkbenchCLI(request, controls = {}, services = {}) {
  if (request.action === 'probe') return {available:true};
  if (!collectionActions.has(request.action)) {
    return execute(request, null, {...services, onProgress:controls.progress, onArchived:controls.archived});
  }
  // Each concurrent collection owns its browser connection, tabs and pause marker.
  const dir = await mkdtemp(join(tmpdir(), 'workbench-job-'));
  const tabFile = join(dir, 'targets.json');
  try {
    await writeFile(join(dir, 'request.json'), JSON.stringify({...request, tabFile, modelChoice:selectedModel()}));
    controls.attach?.(dir);
    const child = fork(bridge, [dir, '--parent-model-queue'], {
      execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    });
    coordinateModels(child);
    forwardTraces(child);
    let diagnostic = '';
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-400); });
    child.on('message', message => {
      if (message.progress) controls.progress?.(message.progress);
      if (message.created) controls.created?.(message.created);
    });
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (code !== 0) throw Error('本地采集进程异常退出（' + code + '）。' + diagnostic);
    const receipt = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
    if (receipt.error) throw Object.assign(Error(receipt.error), {status:receipt.status || 422});
    return receipt.value;
  } finally {
    controls.attach?.(null);
    try { await new CollectionPages(tabFile).close(); }
    finally { await rm(dir, {recursive:true, force:true}); }
  }
}
