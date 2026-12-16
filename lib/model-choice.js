import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { codexModels } from './cli-usage.js';

const choices = new AsyncLocalStorage();
export const selectedModel = () => choices.getStore();
export const withModel = (choice, operation) => choices.run(choice,operation);
const execute = promisify(execFile);
const efforts = ['none','minimal','low','medium','high','xhigh','max','ultra','persistent'];

async function listModels(provider) {
  if (provider === 'Codex') {
    const models = await codexModels();
    return models.filter(entry=>entry.visibility === 'list').map(entry=>({
      id:entry.slug, name:entry.slug.replace(/^gpt-/,'GPT-').replace(/-([a-z])/g,(_,letter)=>'-'+letter.toUpperCase()),
      efforts:entry.supported_reasoning_levels.map(level=>level.effort).filter(level=>efforts.includes(level)),
      defaultEffort:entry.default_reasoning_level
    })).filter(entry=>entry.efforts.length);
  }
  const {stdout} = await execute('agy',['models'],{cwd:tmpdir(),windowsHide:true,timeout:20000});
  const families = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const [slug,title] = line.trim().split(/\t+/);
    const match = /^([a-z0-9.-]+)-(low|medium|high|xhigh|max)$/.exec(slug);
    if (!match || !title) continue;
    const [,id,level] = match;
    if (!families.has(id)) families.set(id,{id,name:title.replace(/\s*\([^)]+\)$/,''),efforts:[],defaultEffort:'medium'});
    families.get(id).efforts.push(level);
  }
  for (const entry of families.values()) entry.efforts.sort((a,b)=>efforts.indexOf(a)-efforts.indexOf(b));
  return [...families.values()];
}

const cache = new Map();
async function catalog(provider) {
  if (!['Codex','Antigravity'].includes(provider)) throw Error('请选择有效的模型来源。');
  const saved = cache.get(provider);
  if (saved && saved.until > Date.now()) return saved.models;
  const models = listModels(provider).then(list=>{
    if (!list.length) throw Error();
    return list;
  }).catch(()=>{
    cache.delete(provider);
    throw Error('无法读取 '+provider+' 模型列表，请检查本机 CLI 或使用默认设置。');
  });
  cache.set(provider,{models,until:Date.now()+300000});
  return models;
}

export function registerModelChoices(app) {
  app.get('/api/v2/models/:provider',async (req,res)=>{
    res.set('Cache-Control','no-store').json(await catalog(req.params.provider));
  });
  app.use('/api/v2/projects',async (req,res,next)=>{
    const value = req.get('X-Workbench-Model');
    if (req.method !== 'POST' || !value) return next();
    const [provider,id,effort,...extra] = value.split('/');
    const entry = (await catalog(provider)).find(item=>item.id === id);
    if (extra.length || !entry?.efforts.includes(effort))
      return res.status(422).json({error:'所选模型或推理强度不可用，请重新选择。'});
    const model = provider === 'Antigravity' ? id+'-'+effort : id;
    res.locals.modelChoice = {provider,model,effort};
    next();
  });
}
