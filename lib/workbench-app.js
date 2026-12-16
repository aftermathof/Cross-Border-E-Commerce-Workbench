import express from 'express';
import { execFile } from 'node:child_process';
import multer from 'multer';
import { competitorInventory, competitorReferences } from './competitor-archive.js';
import { readWritingCases, readOwnArchive } from '../skills/mercado-workbench/scripts/case-actions.js';
import { syncArchivedMethodSources } from '../skills/case-library/scripts/category-review.js';
import { runCaseAction } from './case-library.js';
import { registerImageStudio } from './image-studio.js';
import { stat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { projectFile, projectIds } from './project-paths.js';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runWorkbenchCLI } from './workbench-cli.js';
import { readCategoryCatalog, readProject, syncLibraryStatuses } from './project-workbook.js';
import { reviewProgress } from '../skills/competitor-analysis/scripts/analyze.js';
import { jobLabel } from '../public/js/job-labels.js';
import { installRunTrace } from './run-trace.js';
import { defaultTextModels } from './workbench-model.js';
import { registerModelChoices, withModel } from './model-choice.js';
import { buyerMarket } from '../public/js/buyer-link.js';
import { openMercadoPage } from './ziniao-page.js';
const base = fileURLToPath(new URL('../', import.meta.url));
const actions = new Set([
  'refresh',
  'external',
  'collect',
  'skip',
  'retry',
  'supply',
  'discardSupplierReply',
  'translate',
  'confirm',
  'write',
  'cases',
  'libraryList',
  'caseRemove',
  'caseArchiveOwn',
  'caseArchiveCompetitor',
  'caseReviewOwn'
]);
function openInExplorer(path) {
  return new Promise((resolve, reject) => {
    execFile('explorer.exe', [path], {windowsHide:true}, error =>
      error && error.code !== 1 ? reject(error) : resolve());
  });
}

export function createWorkbenchApp({
  root = join(base, 'projects'), run = runWorkbenchCLI, openLocal = openInExplorer,
  cases = runCaseAction, imageEngine, openBuyerPage = openMercadoPage
} = {}) {
  const app = express(),
    jobs = new Map(),
    active = new Map();
  const upload = multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8',
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 8 }
  });
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (
      !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '') ||
      (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
    )
      return res.sendStatus(403);
    res.set({
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' https://*.mlstatic.com https://*.media-amazon.com https://*.ssl-images-amazon.com https://*.images-amazon.com",
      'X-Content-Type-Options': 'nosniff'
    });
    next();
  });
  app.use(express.json({ limit: '3mb' }));
  registerModelChoices(app);
  app.get('/api/v2/model-defaults', (req,res)=>res.set('Cache-Control','no-store').json(defaultTextModels()));
  app.post('/api/v2/open-buyer-page', async (req, res) => {
    const url = req.body?.url;
    const market = typeof url === 'string' && buyerMarket(url);
    if (!market) return res.status(400).json({error:'请选择巴西站或墨西哥站的美客多买家链接。'});
    const page = await openBuyerPage(market);
    const response = await page.goto(url, {waitUntil:'domcontentloaded', timeout:45000});
    const landed = new URL(page.url());
    const login = /\/(?:gz\/account-verification|login|registration|challenge|captcha)(?:\/|$)/iu.test(landed.pathname);
    if (!login && response?.status() >= 400) throw Error('紫鸟已打开页面，美客多返回 HTTP ' + response.status() + '。');
    if (!login && buyerMarket(landed.href) !== market) throw Error('紫鸟页面已跳转，请在店铺窗口核对最终页面。');
    res.json({message:login ? '请在紫鸟页面完成登录或验证。' : '已在紫鸟打开商品来源。'});
  });
  const getFile = id => projectFile(root, id);
  const traces = installRunTrace(app);
  const processingImage = registerImageStudio(app,{getFile,cases,imageEngine,traces,
    deleting:id=>jobs.get(active.get(id))?.action==='trash'});
  const catalogPath = join(base, '品类.xlsx');
  const categoryTablePath = join(base, 'public', 'category-cache.json');
  let cachedRoots;
  const catalogs = new Map();
  const rootKey = name => name.trim().normalize('NFC').toLowerCase();
  app.get('/api/v2/category-options', async (req, res) => {
    const { market, rootCategory } = req.query;
    if (!['br', 'mx'].includes(market))
      return res.status(400).json({ error: '请选择巴西或墨西哥。' });
    if (rootCategory !== undefined && (typeof rootCategory !== 'string' || !rootCategory.trim()))
      return res.status(400).json({ error: '请填写首级类目。' });
    if (rootCategory === undefined) {
      const { mtimeMs, size } = await stat(categoryTablePath);
      if (!cachedRoots || cachedRoots.mtimeMs !== mtimeMs || cachedRoots.size !== size) {
        const table = JSON.parse(await readFile(categoryTablePath, 'utf8'));
        const markets = Object.fromEntries(Object.entries(table).map(([site, groups]) =>
          [site, groups.map(({ rootName, rootLocalName }) => ({ rootName, rootLocalName }))]));
        cachedRoots = { mtimeMs, size, markets };
      }
      return res.json({ roots: cachedRoots.markets[market] });
    }
    const { mtimeMs, size } = await stat(catalogPath);
    let catalog = catalogs.get(market);
    if (!catalog || catalog.mtimeMs !== mtimeMs || catalog.size !== size) {
      catalog = { mtimeMs, size, rows: readCategoryCatalog(market, catalogPath) };
      catalogs.set(market, catalog);
    }
    let rows;
    try {
      rows = await catalog.rows;
    } catch (error) {
      if (catalogs.get(market) === catalog) catalogs.delete(market);
      throw error;
    }
    const wanted = rootKey(rootCategory);
    const leaves = rows.filter(row => [row.rootName, row.rootLocalName].some(name => name && rootKey(name) === wanted))
      .map(({ categoryId, categoryName, localName, categoryPath, localPath }) =>
        ({ categoryId, categoryName, localName, categoryPath, localPath }));
    if (!leaves.length) return res.status(422).json({ error: '当前市场没有这个首级类目，请从下拉列表选择。' });
    res.json({ leaves });
  });
  async function archiveReceipt(job) {
    if (job?.action !== 'caseArchiveOwn' || !job.dir || job.archive) return job?.archive;
    try {
      job.archive = JSON.parse(await readFile(join(job.dir, 'archive.json'), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return job.archive;
  }
  function bindProject(job, id) {
    if (!id || job.projectId || job.state !== 'running') return;
    job.projectId = id;
    traces.bind(job.id,id);
    active.set(id, job.id);
  }
  async function bindCreatedProjects() {
    const unbound = [...jobs.values()].filter(job => job.action === 'create' && job.state === 'running' && !job.projectId && job.dir);
    await Promise.all(unbound.map(async job => {
      const id = await readFile(join(job.dir, 'project-id'), 'utf8').catch(() => '');
      bindProject(job, id);
    }));
  }
  const archiveQueue = new Map();
  function runningJobs(key) {
    if (!key) return [];
    return [...jobs.values()].filter(job=>job.state==='running' && (job.key===key || job.projectId===key));
  }
  function submit(key, request, res) {
    const existing = jobs.get(active.get(key));
    if (request.action === 'trash' && existing?.action === 'trash')
      return res.status(202).json({ job: existing.id });
    const archive = ['caseArchiveOwn','caseArchiveCompetitor','caseReviewOwn'].includes(request.action);
    const resource = archive && JSON.stringify([request.action,request.data.rowId || request.data.recordId,request.data.stage]);
    const conflict = runningJobs(key).find(job => request.action==='trash' || job.action==='trash' ||
      job.action==='external' || request.action==='external' || job.resource===resource);
    if (conflict)
      return res.status(409).json({ error: '已有操作正在执行。', job: conflict.id });
    const id = randomUUID();
    key ??= id;
    const job = { id, key, resource, action: request.action, stage: request.data?.stage, state: 'running',
        progress: jobLabel(request.action, request.data?.stage, request.data?.operation), dir: null };
    for (const [k, v] of jobs) if (v.end && Date.now() - v.end > 1800000) jobs.delete(k);
    if (request.action === 'create') {
      job.started = Date.now();
      job.title = [request.data.category || request.data.name || '新项目', {br:'巴西',mx:'墨西哥'}[request.data.market]].filter(Boolean).join(' · ');
    }
    jobs.set(id, job);
    if (!archive || !active.has(key)) active.set(key, id);
    res.status(202).json({ job: id });
    // Release the archive lane as soon as its receipt is durable, before review.
    const prior = archive && archiveQueue.get(key);
    const ticket = archive && Promise.withResolvers();
    if (archive) archiveQueue.set(key,ticket.promise);
    function release() {
      if (!archive) return;
      ticket.resolve();
      if (archiveQueue.get(key)===ticket.promise) archiveQueue.delete(key);
    }
    const context = {
      job:id, label:()=>job.progress,
      get project() { return job.projectId || (request.action === 'create' ? job.title : key); }
    };
    const execute = ()=>run(request, {
      progress: (label) => {
        if (job.timeline?.at(-1)?.label === label) return;
        job.progress = label;
        (job.timeline ??= []).push({label, at:Date.now()});
      },
      archived: receipt => { job.archive = receipt; release(); },
      created: projectId => bindProject(job, projectId),
      attach: (dir) => {
        job.dir = dir;
        if (dir && job.pause) writeFile(join(dir, 'pause'), '1').catch(() => {});
      }
    });
    Promise.resolve(prior).then(()=>withModel(res.locals.modelChoice,()=>traces.run(context,execute)))
      .then(async (value) => {
        job.value = value?.project && value?.sheets ? {...pageBook(value), reviewProgress:await reviewProgress(value)} : value;
        job.state = 'done';
      })
      .catch((e) => {
        job.error = e.message;
        job.state = 'error';
      })
      .finally(() => {
        job.end = Date.now();
        release();
        if (active.get(key)===id) {
          active.delete(key);
          const next = runningJobs(key)[0];
          if (next) active.set(key,next.id);
        }
        if (job.projectId && active.get(job.projectId) === id) active.delete(job.projectId);
      });
  }
  app.get('/api/v2/projects', async (req, res) => {
    await bindCreatedProjects();
    // Snapshot before reading the directory so a job finishing mid-read still triggers one more refresh.
    const creations = req.query.includeCreations === '1' ? [...jobs.values()]
      .filter(job => job.action === 'create' && (job.state === 'running' || job.state === 'error' && Date.now() - job.end <= 1800000))
      .map(({projectId, state, end, title, started, id, error, progress}) => ({projectId, state, end, title, started, id, error, progress})) : [];
    const list = [];
    for (const id of await projectIds(root)) {
      const job = jobs.get(active.get(id));
      try {
        const s = await stat(await getFile(id));
        list.push({ id, updated: s.mtimeMs, job: job?.id,
          tasks:runningJobs(id).map(({id,action,stage,progress})=>({id,action,stage,progress})), action: job?.action, stage: job?.stage, progress: job?.progress,
          ...(await archiveReceipt(job) ? {archived:true} : {}) });
      } catch (error) {
        // Keep a conflicting project's card accessible so opening it explains the conflict.
        if (error.status === 409) list.push({id, updated:0});
        else if (error.status !== 404 && error.code !== 'ENOENT') throw error;
      }
    }
    for (const job of creations) {
      const project = job.projectId && list.find(row => row.id === job.projectId);
      if (project) {
        if (job.error && !project.job && project.updated <= job.end) project.creationError = job.error;
        continue;
      }
      list.push({creation:true, title:job.title, updated:job.started, progress:job.progress,
        job:job.state === 'running' ? job.id : undefined, error:job.error});
    }
    res.json(list.sort((a, b) => b.updated - a.updated));
  });
  app.post('/api/v2/projects', upload.single('file'), (req, res) => {
    const data = { ...req.body };
    if (req.file)
      data.upload = { name: req.file.originalname, bytes: req.file.buffer.toString('base64') };
    submit(null, { action: 'create', root, data }, res);
  });
  function pageBook({imageStudio,referenceAnalyses,sheets,...book}) {
    const history = sheets.版本记录?.map(row=>row.reference==='生图'
      ? {reference:row.reference,time:row.time,version:row.version,id:row.id} : row);
    return {...book,sheets:history ? {...sheets,版本记录:history} : sheets};
  }
  app.get('/api/v2/projects/:id', async (req, res) => {
    const book = await readProject(await getFile(req.params.id), {readOnly:true,responseView:'page'});
    res.json({...book, reviewProgress:await reviewProgress(book)});
  });
  async function competitorStatus(book, entries) {
    let inventoryError, workbookError;
    try {
      entries = await competitorInventory(book,entries,cases);
    } catch (error) {
      inventoryError = error.message;
    }
    const changes = {};
    const referenced = new Set((book.sheets.案例引用 || []).filter(row => row.kind !== 'own').flatMap(row =>
      [row.caseId,...(row.aliases || []),row.platform + ':' + row.productId]));
    for (const entry of entries.filter(item => item.reused || item.archived || book.libraryStatuses[item.row.id] || referenced.has(item.id))) {
      entry.status = inventoryError ? '入库状态待核实' : entry.archived ? entry.status : '';
      const workbookStatus = entry.status || '待入库';
      if (workbookStatus !== book.libraryStatuses[entry.row.id]) changes[entry.row.id] = workbookStatus;
    }
    if (Object.keys(changes).length) {
      try {
        const {synced} = await syncLibraryStatuses(book.file,book.revision,changes);
        if (!synced) workbookError = '项目有待核对的 Excel 修改';
      } catch (error) {
        workbookError = error.message;
      }
    }
    return {batch:book.project.batch,revision:book.revision,inventoryError,workbookError,entries};
  }
  app.get('/api/v2/projects/:id/own-archive', async (req, res) => {
    const book = await readProject(await getFile(req.params.id), {readOnly:true,responseView:'page'});
    res.set('Cache-Control','no-store').json(await readOwnArchive(book,cases));
  });
  app.get('/api/v2/projects/:id/case-options', async (req, res) => {
    const {stage, revision} = req.query;
    if (!['title','points','description'].includes(stage)) return res.status(400).json({error:'参考案例栏目无效。'});
    const book = await readProject(await getFile(req.params.id), {readOnly:true,responseView:'page'});
    if (book.externalDirty || book.pendingChanges || String(book.revision) !== revision)
      return res.status(409).json({error:'项目已更改，请先读入 Excel 修改并核对最新资料。'});
    const result = await readWritingCases(book,stage,cases);
    res.set('Cache-Control','no-store').json({selectedIds:result.selectedIds,
      cases:result.cases.map(({id,title,productId}) => ({id,title,productId}))});
  });
  app.get('/api/v2/projects/:id/competitors', async (req, res) => {
    const book = await readProject(await getFile(req.params.id), {readOnly:true,responseView:'page'});
    const entries = competitorReferences(book);
    res.json(entries.length ? await competitorStatus(book,entries) : {entries});
  });
  async function workbookStatus(file) {
    const book = await readProject(file,{readOnly:true,responseView:'page'});
    const entries = competitorReferences(book);
    return entries.length ? competitorStatus(book,entries) : {};
  }
  app.get('/api/v2/projects/:id/download', async (req, res) => {
    const file = await getFile(req.params.id);
    // Preserve access to the original file even if Excel needs to repair it.
    await workbookStatus(file).catch(() => {});
    res.download(file);
  });
  app.delete('/api/v2/projects/:id', async (req, res) => {
    const id = req.params.id;
    const file = await getFile(id);
    await bindCreatedProjects();
    if ([...jobs.values()].some(job => job.action === 'create' && job.state === 'running' && !job.projectId))
      return res.status(409).json({ error: '正在建立项目，请稍后重试。' });
    if (processingImage(id)) return res.status(409).json({error:'项目正在处理图片，请稍后重试。'});
    submit(id, { action: 'trash', file, root }, res);
  });
  app.post('/api/v2/projects/:id/open-case-library', async (req, res) => {
    const book = await readProject(await getFile(req.params.id), { readOnly: true });
    const { workbookPath } = await syncArchivedMethodSources(book, cases);
    if (!workbookPath) {
      return res.status(404).json({ error: '当前品类还没有案例表。首次入库后会创建。' });
    }
    await openLocal(workbookPath);
    res.json({ opened: true });
  });
  app.post('/api/v2/projects/:id/open-file', async (req, res) => {
    const file = await getFile(req.params.id);
    const status = await workbookStatus(file).catch(error => ({workbookError:error.message}));
    await openLocal(file);
    res.json({opened:true,workbookError:status.workbookError});
  });
  app.post('/api/v2/projects/:id/import-supplier-replies', upload.single('file'), async (req,res)=>{
    if (!req.file) return res.status(422).json({error:'请选择供应商回复文件。'});
    submit(req.params.id, {action:'importSupplierReplies', file:await getFile(req.params.id), root,
      data:{expectedRevision:Number(req.body.expectedRevision),
        upload:{name:req.file.originalname,bytes:req.file.buffer.toString('base64')}}}, res);
  });
  // Older servers interpret every description write as a full bilingual rewrite.
  app.post(['/api/v2/projects/:id/:action','/api/v2/projects/:id/description/:action'], async (req, res) => {
    await bindCreatedProjects();
    if (!actions.has(req.params.action)) return res.sendStatus(404);
    if (['caseArchiveOwn','caseArchiveCompetitor'].includes(req.params.action) && !['title','bullets','description'].includes(req.body?.stage))
      return res.status(422).json({error:'请选择标题、五点描述或详细描述入库。'});
    submit(
      req.params.id,
      { file: await getFile(req.params.id), root, action: req.params.action, data: req.body },
      res
    );
  });
  app.get('/api/v2/jobs/:id', async (req, res) => {
    const j = jobs.get(req.params.id);
    if (!j) return res.sendStatus(404);
    const legacyProgress = j.dir && !j.timeline?.length && await readFile(join(j.dir, 'progress.txt'), 'utf8').catch(() => '');
    res.json({ id: j.id, state: j.state, action: j.action, stage: j.stage, progress: j.timeline?.length ? j.progress : legacyProgress || j.progress,
      archive:await archiveReceipt(j), timeline:j.timeline, endedAt:j.end, value: j.value, error: j.error });
  });
  app.post('/api/v2/jobs/:id/pause', async (req, res) => {
    const j = jobs.get(req.params.id);
    if (!j || j.state !== 'running') return res.sendStatus(409);
    j.pause = true;
    if (j.dir) await writeFile(join(j.dir, 'pause'), '1');
    res.json({ message: '正在暂停，等待当前批次保存。' });
  });
  app.get(['/', '/index.html'], (req, res) => res.sendFile(join(base, 'public', 'workbench.html')));
  app.use(
    '/skills/frontend-ui-design',
    express.static(join(base, 'skills/frontend-ui-design'), { index: false })
  );
  app.use(express.static(join(base, 'public')));
  app.use((e, req, res, next) => res.status(e.status || 422).json({ error: e.message }));
  return app;
}
