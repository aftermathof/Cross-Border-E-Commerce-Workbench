import { AsyncLocalStorage } from 'node:async_hooks';
import { modelStatus } from './model-queue.js';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { agyContext, codexWindows, registerQuota } from './cli-usage.js';
import { contextUsage } from '../public/js/context-usage.js';

const task = new AsyncLocalStorage();
const call = new AsyncLocalStorage();
const keep = 100;
const byteLimit = 24 * 1024 * 1024;

function clean(value) {
  return String(value ?? '').replace(/Bearer\s+\S+|sk-[a-zA-Z0-9_-]{12,}|((?:api[_-]?key|password|access_token)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
    (_, key) => (key || '') + '***');
}

export function installRunTrace(app) {
  registerQuota(app);
  const windows = codexWindows().catch(()=>new Map());
  function usage(row,limits) {
    if (row.provider === 'Codex' && !row.window && limits.has(row.model))
      return contextUsage({...row,window:limits.get(row.model),windowSource:'Codex 本机有效窗口'});
    return contextUsage(row);
  }
  const records = new Map();
  const checks = new WeakMap();
  let bytes = 0;
  function receive(context, update) {
    let row = records.get(update.id);
    if (!row) {
      if (!update.started) return;
      row = {project:context.project, job:context.job, label:context.label(), size:0};
      records.set(update.id,row);
    }
    Object.assign(row,update);
    if ('prompt' in update || 'output' in update) {
      bytes -= row.size;
      row.size = Buffer.byteLength(row.prompt || '') + Buffer.byteLength(row.output || '');
      bytes += row.size;
    }
    for (const [key, oldest] of records) {
      if (records.size <= keep && bytes <= byteLimit) break;
      if (!oldest.ended) continue;
      bytes -= oldest.size;
      records.delete(key);
    }
  }
  app.get('/api/v2/runs', async (req,res) => {
    const limits = await windows;
    const rows = Array.from(records.values()).reverse()
      .filter(row => !req.query.project || row.project === req.query.project)
      .map(({prompt,output,size,...summary}) => usage(summary,limits));
    // Preserve the existing array response. Capacity is global, independent of project filters.
    res.set('X-Workbench-Concurrency',JSON.stringify(modelStatus()));
    res.set('Cache-Control','no-store').json(rows);
  });
  app.get('/api/v2/runs/:id', async (req,res) => {
    const row = records.get(req.params.id);
    if (!row) return res.sendStatus(404);
    res.set('Cache-Control','no-store').json(usage(row,await windows));
  });
  app.get('/api/v2/runs/:id/context',async (req,res)=>{
    const row = records.get(req.params.id);
    if (!row || !row.ended || row.provider !== 'Antigravity' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.session)) return res.sendStatus(404);
    if (!checks.has(row)) {
      checks.set(row,agyContext(row.session).then(snapshot=>{
        if (snapshot) Object.assign(row,snapshot,{windowSource:'Antigravity /usage 实测'});
      }).catch(()=>{}));
    }
    await checks.get(row);
    res.set('Cache-Control','no-store').json({used:row.used,window:row.window,windowSource:row.windowSource});
  });
  return {
    run(context, operation) {
      let ordinal = 0;
      const accept = update => {
        if (update.started) update.ordinal = ++ordinal;
        receive(context,update);
      };
      return task.run(accept, async () => {
        try {
          const result = await operation();
          for (const row of records.values()) if (row.job === context.job) {
            row.taskState = '已完成';
            row.revision = result?.bookRevision ?? result?.revision;
          }
          return result;
        } catch (error) {
          for (const row of records.values()) if (row.job === context.job) {
            row.taskState = '失败';
            row.taskError = clean(error.message).slice(0,1000);
          }
          throw error;
        } finally {
          for (const row of records.values()) if (row.job === context.job && !row.ended) {
            row.ended = Date.now();
            row.error = '任务结束时未收到调用回执';
          }
        }
      });
    },
    bind(job, project) {
      for (const row of records.values()) if (row.job === job) row.project = project;
    }
  };
}

export function forwardTraces(child) {
  const receive = task.getStore();
  if (receive) child.on('message', message => {
    if (message.trace) receive(message.trace);
  });
}

export function traceWorker(operation) {
  return task.run(trace => {
    if (process.connected) process.send({trace}, () => {});
  },operation);
}

export async function traceModel(info, operation) {
  const receive = task.getStore();
  if (!receive) return operation();
  const id = randomUUID();
  const update = fields => receive({id,...fields});
  const {images = [], prompt, ...meta} = info;
  update({...meta, started:Date.now(), prompt:clean(prompt), chars:String(prompt ?? '').length,
    images:images.map(file => basename(file))});
  return call.run(update,async () => {
    try {
      const value = await operation();
      update({ended:Date.now()});
      return value;
    } catch (error) {
      update({ended:Date.now(),error:clean(error.message).slice(0,1200) || '调用失败'});
      throw error;
    }
  });
}

export function traceReply(output) {
  call.getStore()?.({output:clean(output)});
}

// Read only provider metadata and the final answer. Never store reasoning or tool payloads.
export function traceStream(child, prompt) {
  const update = call.getStore();
  if (!update || !child.stdout) return;
  update({prompt:clean(prompt),chars:prompt.length});
  const lines = createInterface({input:child.stdout,crlfDelay:Infinity});
  const children = new Set();
  let session;
  lines.on('error', () => lines.close());
  lines.on('line', line => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (!event || typeof event !== 'object') return;
    const fields = {};
    const id = event.thread_id || event.conversation_id || event.result?.conversation_id;
    if (!session && typeof id === 'string') fields.session = session = id;
    const agents = event.step_update?.subagent_info?.subagents;
    if (Array.isArray(agents)) {
      for (const agent of agents) {
        if (agent?.type_name === 'image-generator' && typeof agent.conversation_id === 'string')
          children.add(agent.conversation_id);
      }
      if (children.size) fields.children = [...children];
    }
    const step = event.step_update;
    if (step?.conversation_id && session && step.conversation_id !== session) return;
    const result = event.result || step || event;
    if (typeof event.init?.model === 'string') fields.model = event.init.model;
    const usage = result.usage || result.token_usage || result.usage_metadata || event.usage || {};
    const values = {
      input:usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokenCount ?? result.input_tokens,
      outputTokens:usage.output_tokens ?? usage.completion_tokens ?? usage.candidatesTokenCount ?? result.output_tokens,
      cached:usage.cached_input_tokens ?? usage.cache_read_tokens ?? usage.cachedContentTokenCount,
      thinking:usage.thinking_tokens ?? usage.reasoning_output_tokens,
      turns:result.num_turns,
      lastStepTokens:step?.usage?.total_tokens ?? event.info?.last_token_usage?.total_tokens,
      window:usage.context_window ?? result.model_context_window ?? result.context_window ?? event.init?.context_window ?? event.info?.model_context_window,
      used:usage.context_tokens ?? result.context_tokens ?? result.context_tokens_used
    };
    for (const [key,value] of Object.entries(values))
      if (Number.isSafeInteger(value) && value >= 0) fields[key] = value;
    if ([event.type,event.event,event.item?.type,step?.type,step?.step_type].some(type =>
      /^(context[._ ](?:compacted|compaction|compression)|compacted|auto_compaction)$/i.test(type)))
      fields.compacted = true;
    if (fields.compacted) fields.lastStepTokens = null;
    if (result.compacted === true) fields.compacted = true;
    if (event.event === 'result' && typeof result.response === 'string') fields.output = clean(result.response);
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') fields.output = clean(event.item.text);
    if (Object.keys(fields).length) update(fields);
  });
}
