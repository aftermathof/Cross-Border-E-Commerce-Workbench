import { createInterface } from 'node:readline';
import { useParentScheduler } from '../../../lib/model-queue.js';
import { traceWorker } from '../../../lib/run-trace.js';
import { withModel } from '../../../lib/model-choice.js';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
const dir = process.argv[2];
let pending;
async function execute() {
  const {modelChoice,...request} = JSON.parse(await readFile(join(dir, 'request.json'), 'utf8'));
  let result;
  try {
    const value = await withModel(modelChoice,async ()=>{
      if (request.action === 'probe') return {available:true};
      const workflow = await import('./run.js');
      return workflow.execute(request, dir, process.send ? {
        sliceMs: Infinity,
        onProgress: progress => process.send({progress}),
        onCreated: created => process.send({created})
      } : {});
    });
    result = { value };
  } catch (e) {
    result = { error: e.message, status: e.status };
  }
  await writeFile(join(dir, 'finished.tmp'), JSON.stringify(result));
  await rename(join(dir, 'finished.tmp'), join(dir, 'result.json'));
  return {
    content: [{ type: 'text', text: result.error || '本次操作已完成并保存。' }],
    isError: Boolean(result.error)
  };
}
if (process.send) {
  if (process.argv.includes('--parent-model-queue')) useParentScheduler();
  await traceWorker(execute);
  // Flush IPC after the receipt is durable. A shared CDP socket can keep this worker alive.
  await new Promise((resolve, reject) => process.send({finished:true}, error => error ? reject(error) : resolve()));
  process.exit(0);
} else for await (const line of createInterface({ input: process.stdin })) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    continue;
  }
  if (m.id === undefined) continue;
  let result;
  switch (m.method) {
    case 'initialize':
      result = {
        protocolVersion: m.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'workbench', version: '1.0' }
      };
      break;
    case 'tools/list':
      result = {
        tools: [
          {
            name: 'execute',
            description: 'Execute the single authorized local Workbench action and save its result.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false }
          }
        ]
      };
      break;
    case 'tools/call':
      if (m.params.name === 'execute') {
        pending ??= execute();
        result = await pending;
      }
      break;
    case 'ping':
      result = {};
      break;
  }
  process.stdout.write(
    JSON.stringify(
      result
        ? { jsonrpc: '2.0', id: m.id, result }
        : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Unknown method' } }
    ) + '\n'
  );
}
