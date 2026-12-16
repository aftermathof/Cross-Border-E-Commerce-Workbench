import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const options = {cwd:tmpdir(),windowsHide:true,timeout:15000};

export async function codexModels() {
  const home = process.env.CODEX_HOME || join(homedir(),'.codex');
  const {models} = JSON.parse(await readFile(join(home,'models_cache.json'),'utf8'));
  return models;
}

export async function codexWindows() {
  const models = await codexModels();
  const limits = new Map();
  for (const model of models) {
    const size = Math.floor(model.context_window * (model.effective_context_window_percent ?? 100) / 100);
    if (Number.isSafeInteger(size) && size > 0) limits.set(model.slug,size);
  }
  return limits;
}

async function geminiQuota() {
  const {stdout} = await execute('agy',['usage','--json'],options);
  const groups = JSON.parse(stdout).command.data.groups;
  const group = groups.find(g=>g.buckets.some(b=>b.id.startsWith('gemini-')));
  return (group?.buckets || []).filter(b=>Number.isFinite(b.remaining_fraction)).map(b=>({
    period:b.window, remaining:100*b.remaining_fraction, reset:Date.parse(b.reset_time)
  }));
}

async function rpc(command,args,handle) {
  const child = spawn(command,args,{...options,stdio:['pipe','pipe','ignore']});
  const lines = createInterface({input:child.stdout,crlfDelay:Infinity});
  try {
    return await new Promise((resolve,reject)=>{
      const send = (method,id,params) => child.stdin.write(JSON.stringify({
        jsonrpc:command === 'agy' ? '2.0' : undefined,method,id,params
      })+'\n');
      child.once('error',reject);
      child.stdin.once('error',reject);
      lines.once('error',reject);
      child.once('close',()=>reject(Error('CLI 未返回用量')));
      lines.on('line',line=>{
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message?.error) return reject(Error('CLI 用量读取失败'));
        if (message) handle(message,send,resolve);
      });
      send('initialize',1,command === 'agy' ? {protocolVersion:1,clientCapabilities:{}}
        : {clientInfo:{name:'workbench',version:'1'}});
    });
  } finally {
    lines.close();
    child.stdin.end();
  }
}

async function codexQuota() {
  const limits = await rpc('codex',['app-server','--listen','stdio://'],(message,send,resolve)=>{
    if (message.id === 1) {
      send('initialized');
      send('account/rateLimits/read',2);
    }
    if (message.id === 2) resolve(message.result?.rateLimits);
  });
  return [limits?.primary,limits?.secondary].filter(b=>Number.isFinite(b?.usedPercent)).map(b=>({
    period:({300:'5h',10080:'weekly'})[b.windowDurationMins] || (b.windowDurationMins ? b.windowDurationMins+' 分钟' : '当前周期'),
    remaining:100-b.usedPercent, reset:b.resetsAt*1000
  }));
}

// ACP /usage is a local command. Only send it after this session advertises support.
export async function agyContext(sessionId) {
  let ready = false, supported = false, sent = false, reply = '';
  return rpc('agy',['acp'],(message,send,resolve)=>{
    if (message.id === 1) send('session/resume',2,{sessionId,cwd:tmpdir(),mcpServers:[]});
    if (message.id === 2) ready = true;
    const update = message.params?.update;
    if (message.params?.sessionId && message.params.sessionId !== sessionId) return;
    if (update?.sessionUpdate === 'available_commands_update') {
      supported = update.availableCommands?.some(item=>item.name === 'usage');
      if (!supported) return resolve(null);
    }
    if (ready && supported && !sent) {
      sent = true;
      send('session/prompt',3,{sessionId,prompt:[{type:'text',text:'/usage'}]});
    }
    if (sent && update?.sessionUpdate === 'agent_message_chunk') reply += update.content?.text || '';
    if (message.id === 3) {
      const match = /Context:\s*([\d,]+)\s*\/\s*([\d,]+)\s*tokens/i.exec(reply);
      if (!match) return resolve(null);
      const used = Number(match[1].replaceAll(',',''));
      const window = Number(match[2].replaceAll(',',''));
      resolve(used > 0 && window > 0 ? {used,window} : null);
    }
  });
}

export function registerQuota(app) {
  let pending, expires = 0;
  app.get('/api/v2/cli-usage',async (req,res)=>{
    if (Date.now() >= expires) {
      expires = Date.now()+60000;
      pending = Promise.allSettled([geminiQuota(),codexQuota()]).then(results=>({
        at:Date.now(), gemini:results[0].value || [], codex:results[1].value || []
      }));
    }
    res.set('Cache-Control','no-store').json(await pending);
  });
}
