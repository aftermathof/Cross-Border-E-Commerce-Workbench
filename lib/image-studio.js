import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import multer from 'multer';
import { competitorReferences } from './competitor-archive.js';
import { readProject, commitProject, readStudioImage } from './project-workbook.js';
import { uniqueGalleryImages } from '../public/js/gallery-images.js';
import { fail } from './utils.js';
import { removeModelTemp } from './codex-model.js';
import { imageProductMaterial } from '../skills/image-generation/product-material.js';
import { localRaster } from '../skills/image-generation/media.js';

import { imageCategories as categories, defaultSlotCategory, slotCategory, referenceCategory, preferredReferences } from '../public/js/image-categories.js';
const digest = value => createHash('sha256').update(value).digest('hex');
const array = value => Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/u) : [];
const check = (value, message, status = 422) => { if (!value) fail(status, message); };
const stale = '项目的生图资料已有更新，请刷新后再试。';
const categoryOf = ({project:p}) => ({market:p.market.toLowerCase(), categoryId:p.categoryId,
  categoryName:p.categoryName, localName:p.localName});
const normalizePhoto = async bytes => (await import('../skills/image-generation/media.js')).normalizePhoto(bytes);
const photoNames = state => state.ownPhotos ?? (state.ownPhoto ? [state.ownPhoto] : []);
const currentConfirmed = slot => Boolean(slot.confirmedFile && slot.confirmedFile===slot.previewFile &&
  slot.confirmedPrompt===slot.prompt);

function gallery(book) {
  const refs = [];
  for (const {row,id} of competitorReferences(book)) {
    if (!id.startsWith('mercadolibre:') || !['蓝鲸','美客多'].includes(row.平台)) continue;
    const raw = [...array(row.主图及轮播图), row.主图, row.图片链接, row.图片地址, row.主图URL, row.imageUrl];
    const galleryUrls = uniqueGalleryImages(raw, array(row.视频封面));
    const photos = uniqueGalleryImages([...raw,...array(row.详情图)], array(row.视频封面));
    let position = 0;
    for (const url of photos) {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || !/(^|\.)mlstatic\.com$/i.test(parsed.hostname) ||
          parsed.username || parsed.password || parsed.port) continue;
      refs.push({id:digest(id + '\n' + url).slice(0,32), url, productId:row.商品ID,
        title:row.标题 || '', galleryPosition:++position, role:position === 1 ? '主图' : galleryUrls.includes(url) ? '轮播图' : '详情图', row});
    }
  }
  return refs;
}

function studioState(book) {
  const state = structuredClone(book.imageStudio?.slots?.length === 9 ? book.imageStudio : {
    finished:false, slots:Array.from({length:9}, (_,i) => ({
      index:i+1, category:defaultSlotCategory(i+1), refs:[], prompt:''
    }))
  });
  for (const slot of state.slots) {
    const legacyPlaceholder = !categories.includes(slot.category) && !slot.prompt && !slot.promptZh &&
      !slot.topic && !slot.previewFile && !slot.confirmedFile && !slot.manualRefs && !slot.refs?.length;
    slot.category = legacyPlaceholder ? defaultSlotCategory(slot.index) : slotCategory(slot.category,slot.index);
    if (typeof slot.promptZh === 'string') slot.prompt = slot.promptZh;
    if (typeof slot.confirmedPromptZh === 'string') slot.confirmedPrompt = slot.confirmedPromptZh;
    delete slot.promptZh;
    delete slot.confirmedPromptZh;
  }
  if (!state.referenceChoices) {
    state.referenceChoices = {};
    for (const slot of state.slots.filter(slot => slot.manualRefs)) {
      for (const id of slot.refs || []) state.referenceChoices[id] = {selected:true};
    }
  }
  for (const choice of Object.values(state.referenceChoices)) {
    if (choice.category) choice.category = referenceCategory(choice.category);
  }
  return state;
}

function setSlotCategory(state, index, category) {
  const position = state.slots.findIndex(slot => slot.index === index);
  check(position >= 0 && categories.includes(category),'请选择有效图位和类别。');
  check(index===1 ? category==='主图' : category!=='主图','主图仅用于第 1 张，其他图位请选择展示、对比或体验。');
  const slot = state.slots[position];
  if (slot.category === category) return slot;
  check(!slot.confirmedFile,'已确认图位保留原类别，请选择其他图位。');
  return state.slots[position] = {index,category,refs:[],prompt:''};
}

function context(book) {
  const material = imageProductMaterial(book);
  const refs = gallery(book);
  const state = studioState(book);
  const revision = digest(JSON.stringify([book.projectUid || book.id, book.project.batch,
    categoryOf(book), book.project.name, material, refs.map(({id,role,title}) => [id,role,title]), state]));
  return {book, refs, state, revision, project:{...book.project, ...material}};
}

function referencePool(ctx,items) {
  const byId = new Map(ctx.refs.map(ref=>[ref.id,{...ref}]));
  for (const item of items) {
    for (const image of item.archivedImages || []) {
      const galleryKey = /^gallery:([a-f0-9]{32})$/u.exec(image.key)?.[1];
      const ownPosition = /^own:.+:([1-9])$/u.exec(image.key)?.[1];
      if (!image.key || !image.sha256) continue;
      const id = galleryKey || digest(item.id+'\n'+image.key).slice(0,32);
      const ref = byId.get(id) || {id,productId:item.productId,title:item.title || '',role:image.caption,
        url:'/api/v2/projects/'+encodeURIComponent(ctx.book.id)+'/images/library/'+id,libraryOnly:true};
      ref.archive = {caseId:item.id,key:image.key,sha256:image.sha256};
      const position = image.galleryPosition || image.position || Number(ownPosition || /^position:([1-9]\d*)$/u.exec(image.key)?.[1]);
      if (!ref.galleryPosition && position > 0) ref.galleryPosition = Number(position);
      ref.libraryCategory = item.kind==='own' && image.imageCategory==='主图与产品展示' && position>=1 && position<=9
        ? slotCategory(image.imageCategory,position) : referenceCategory(image.imageCategory);
      byId.set(id,ref);
    }
  }
  return Array.from(byId.values(), ref => {
    const choice = ctx.state.referenceChoices[ref.id];
    const saved = choice?.category || ref.libraryCategory || '';
    const category = ref.galleryPosition === 1 ? '主图' : saved === '主图' && ref.galleryPosition > 1 ? '' : saved;
    return {...ref, category, selected:choice?.selected ?? true,
      ...(choice?.readError ? {readError:choice.readError} : {}),
      ...(choice?.classificationError ? {classificationError:choice.classificationError} : {})};
  });
}

function otherTopics(state, slot) {
  const peers = [];
  for (const other of state.slots) {
    if (other.index === slot.index || other.category !== slot.category) continue;
    const common = {index:other.index, category:other.category};
    if (other.confirmedFile) peers.push({...common, topic:other.confirmedTopic || '',
      prompt:other.confirmedPrompt, file:other.confirmedFile, confirmed:true});
    if (other.prompt && (!other.confirmedFile || other.previewFile !== other.confirmedFile || other.prompt !== other.confirmedPrompt)
        && (!other.review || other.review.verdict === 'pass'))
      peers.push({...common, topic:other.topic || '', prompt:other.prompt, file:other.previewFile || ''});
  }
  return peers;
}

const topicKey = value => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
function reviewKey(peers, project) {
  return digest(JSON.stringify(['market-language-v1',peers,project.facts,project.userSpecifications,project.sellingPoints]));
}
function validateTopic(plan, peers) {
  check(plan && typeof plan.topic === 'string' && typeof plan.evidence === 'string' &&
    Number.isInteger(plan.conflictIndex), '没有取得有效的维度检查结果，请重试。');
  const conflict = peers.find(p => p.index === plan.conflictIndex ||
    (p.topic && topicKey(p.topic) === topicKey(plan.topic)));
  if (conflict) fail(422, '与第 ' + conflict.index + ' 张的内容重复。' + (plan.reason || '请更换维度。'));
  check(!plan.conflictIndex && topicKey(plan.topic) && plan.evidence.trim(),
    plan.reason || '该类型可用的独立维度已用完，请换类型或提前结束。');
}

function assetUrl(book, name) {
  return name ? '/api/v2/projects/' + encodeURIComponent(book.id) + '/images/files/' + encodeURIComponent(name) : '';
}

async function present(ctx, cases, inventory) {
  const {book,state,revision} = ctx;
  const items = inventory ?? (await cases('list', categoryOf(book))).cases;
  const archived = new Map(items.flatMap(item=>(item.archivedImages || []).map(img=>[img.key,img])));
  return {projectName:book.project.name, revision, finished:state.finished,
    ownPhoto:assetUrl(book,state.ownPhoto),
    ownPhotos:photoNames(state).map(name=>assetUrl(book,name)),
    refs:referencePool(ctx,items).map(({row,archive,...ref})=>({...ref,archiveDigest:archive?.sha256,archived:Boolean(archive)})),
    slots:state.slots.map(slot=>{
      const stored = archived.get(ownKey(book,slot));
      return {index:slot.index, category:slot.category, refs:slot.refs, prompt:slot.prompt || '',
        topic:slot.topic || '', evidence:slot.evidence || '', review:slot.review || null,
        preview:assetUrl(book,slot.previewFile), confirmed:currentConfirmed(slot), archived:Boolean(stored && stored.source===slot.confirmedFile),
        confirmedPreview:assetUrl(book,slot.confirmedFile)};
    })
  };
}

const ownKey = (book,slot) => 'own:' + (book.projectUid || book.id) + ':' + slot.index;

function validateImageName(name) {
  check(typeof name==='string' && /^[\p{L}\p{N}_.-]+\.(?:png|jpe?g)$/iu.test(name) && name===basename(name), '图片文件名无效。');
  check(!/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])\./iu.test(name),'图片文件名无效。');
}

async function withImageFiles(callback) {
  const directory = await mkdtemp(join(tmpdir(),'workbench-studio-'));
  try {
    return await callback(directory);
  } finally {
    await removeModelTemp(directory);
  }
}

async function materializeImage(file,name,directory) {
  validateImageName(name);
  const path = join(directory,randomUUID()+extname(name));
  await writeFile(path,await readStudioImage(file,name),{flag:'wx'});
  return path;
}

async function archive(ctx, data, deps) {
  const {book,state,refs} = ctx;
  check(typeof data.archived==='boolean','请选择图片入库或出库。');
  const payload = {...categoryOf(book),platform:'mercadolibre',present:data.archived};
  if (data.action==='archiveRef') {
    const ref = refs.find(item=>item.id===data.refId);
    check(ref,'当前竞品图库没有这张图。');
    const row = ref.row;
    Object.assign(payload,{kind:'competitor',productId:ref.productId,url:row.链接,
      price:row.价格,priceCurrency:row.币种,priceType:row.价格核对状态==='已核实'?'current':'unverified',
      priceSource:row.价格依据,priceUrl:row.价格证据位置 || row.链接,
      imageKey:'gallery:'+ref.id,caption:ref.role,source:ref.url,galleryPosition:ref.galleryPosition});
    if (data.archived) {
      const category = ref.galleryPosition === 1 ? '主图' : state.referenceChoices[ref.id]?.category;
      check(ref.galleryPosition === 1 || category !== '主图','只有产品的第一张图可归为主图。');
      check(categories.includes(category),'请先为这张参考图分类。');
      payload.imageCategory = category;
    }
    if (data.archived) payload.imageData = (await normalizePhoto(await deps.readReferenceImage(ref.url))).data;
  } else {
    const slot = state.slots.find(s=>s.index===data.index);
    check(slot?.confirmedFile && (!data.archived || currentConfirmed(slot)),
      '请先确认当前图稿。');
    const previous = (book.sheets.案例引用 || []).findLast(row=>row.kind==='own' && row.caseId);
    Object.assign(payload,{kind:'own',projectId:book.id,projectUid:book.projectUid,projectRevision:book.revision,
      previousCaseId:previous?.caseId, productId:previous?.productId || '',url:previous?.url || '',
      price:book.project.price,priceType:'current',priceCurrency:book.project.currency,priceSource:'本品项目价格',
      imageKey:ownKey(book,slot),position:slot.index,imageCategory:slot.category,
      source:slot.confirmedFile,caption:slot.index+' · '+slot.category,prompt:slot.confirmedPrompt});
    if (data.archived) payload.imageData = await readStudioImage(book.file,slot.confirmedFile);
  }
  await deps.cases('setCaseImage', payload);
}

export function registerImageStudio(app, {getFile,cases,imageEngine,deleting}) {
  const prefix = '/api/v2/projects/:id/images';
  const operations = new Map();
  function updateActivity(activity, updates) {
    if (updates.phase && activity.phase !== updates.phase) activity.phaseStartedAt = Date.now();
    Object.assign(activity,updates);
    activity.processed = activity.classified + activity.failed;
  }
  const upload = multer({storage:multer.memoryStorage(),limits:{fileSize:12*1024*1024,fields:2}});
  const engine = async () => imageEngine || await import('../skills/image-generation/engine.js');
  async function load(id) {
    const file = await getFile(id);
    const book = await readProject(file,{readOnly:true});
    return {file,ctx:context(book)};
  }
  app.get(prefix+'/activity',(req,res)=>{
    res.set('Cache-Control','no-store').json({activity:operations.get(req.params.id) || null});
  });
  app.get([prefix,prefix+'/workbook'], async (req,res) => {
    const {ctx} = await load(req.params.id);
    res.set({'Cache-Control':'no-store','X-Workbench-Image-Storage':'workbook'}).json(await present(ctx,cases));
  });
  async function embedded(ctx,ref) {
    const {caseId,key:imageKey,sha256} = ref.archive;
    const result = await cases('readCaseImage',{...categoryOf(ctx.book),caseId,imageKey});
    check(result.sha256===sha256,'入库图片已更新，请刷新后重试。',409);
    return Buffer.from(result.data,'base64');
  }
  async function availableRefs(ctx) {
    const inventory = await cases('list', categoryOf(ctx.book));
    return referencePool(ctx, inventory.cases);
  }
  async function referenceInputs(ctx, selected) {
    const inputs = [];
    for (const {row,archive,...ref} of selected) {
      inputs.push(archive ? {...ref,source:'品类库',bytes:await embedded(ctx,{archive})} : {...ref,source:'当前竞品'});
    }
    return inputs;
  }
  async function saveChoices(ctx, updates, expectedRevision) {
    check(Array.isArray(updates) && updates.length,'请选择至少一张参考图。');
    const latest = new Map();
    const choices = ctx.state.referenceChoices;
    for (const choice of updates) {
      check(typeof choice?.refId === 'string' && (categories.includes(choice.category) || choice.category==='') &&
        typeof choice.selected === 'boolean','请选择有效的参考图、类别和选用状态。');
      const category = choice.category || latest.get(choice.refId)?.category || choices[choice.refId]?.category || '';
      latest.set(choice.refId,{category,selected:choice.selected});
    }
    let refs = new Map(ctx.refs.map(ref=>[ref.id,ref]));
    let inventory;
    if ([...latest.keys()].some(id=>!refs.has(id))) {
      inventory = (await cases('list', categoryOf(ctx.book))).cases;
      refs = new Map(referencePool(ctx,inventory).map(ref=>[ref.id,ref]));
    }
    let changed = false;
    for (const [id,choice] of latest) {
      const ref = refs.get(id);
      check(ref,'这张图片已不在参考图库中。');
      if (ref.galleryPosition === 1) choice.category = '主图';
      else if (ref.galleryPosition > 1) check(choice.category !== '主图','只有产品的第一张图可归为主图。');
      const saved = choices[id];
      if (!saved || saved.category !== choice.category || (saved.selected ?? true) !== choice.selected ||
          saved.readError || saved.classificationError) changed = true;
    }
    // A client can repeat the same batch after a lost response. A stale batch may
    // acknowledge the current choices, but must never overwrite newer changes.
    check(!changed || expectedRevision === ctx.revision,stale,409);
    if (changed) for (const [id,choice] of latest) choices[id] = choice;
    return {changed,inventory};
  }
  async function classifyReferences(ctx, data, activity) {
    const refs = await availableRefs(ctx);
    const choices = ctx.state.referenceChoices;
    const ids = data.refIds;
    check(ids === undefined || Array.isArray(ids) && ids.length <= 12 && ids.every(id=>typeof id==='string'),
      '分类批次的图片编号无效。');
    // Older clients send up to twelve candidates. Save one visual group at a time.
    const pending = refs.filter(ref => !ref.category && (!ids || ids.includes(ref.id))).slice(0,4);
    updateActivity(activity,{phase:'reading',total:pending.length,galleryTotal:refs.length,
      baseClassified:refs.filter(ref=>ref.category).length});
    if (!pending.length) return;
    const provider = await engine();
    const inputs = [], failures = [];
    for (const ref of pending) {
      try {
        inputs.push(...await referenceInputs(ctx,[ref]));
      } catch (error) {
        if (error.status===409) throw error;
        failures.push({id:ref.id,readError:error.message});
        updateActivity(activity,{failed:failures.length});
      }
    }
    const onProgress = event => updateActivity(activity,{...event,failed:failures.length+event.failed});
    let results = [], interruption;
    try {
      if (inputs.length) results = await provider.classifyReferences({references:inputs,onProgress});
    } catch (error) {
      results = error.partialClassifications || [];
      if (!results.length && !failures.length) throw error;
      interruption = error;
    }
    check(Array.isArray(results),'本批分类结果无效。');
    const rows = [...results,...failures];
    const outstanding = new Set(pending.map(ref => ref.id));
    for (const row of rows) {
      check(row && outstanding.delete(row.id),'本批参考图结果包含重复或未知的编号。');
      const choice = {selected:choices[row.id]?.selected ?? true};
      if (categories.includes(row.category)) choice.category = row.category;
      else if (typeof row.readError==='string' && row.readError.trim()) choice.readError = row.readError.slice(0,380);
      else if (typeof row.classificationError==='string' && row.classificationError.trim())
        choice.classificationError = row.classificationError.slice(0,380);
      else check(false,'本批参考图缺少分类结果或待处理原因。');
      choices[row.id] = choice;
    }
    check(interruption || !outstanding.size,'本批参考图的分类不完整。');
    const classified = rows.filter(row=>row.category).length;
    updateActivity(activity,{loaded:Math.max(activity.loaded,rows.filter(row=>!row.readError).length),
      classified,failed:rows.length-classified,groupSize:0});
    return interruption;
  }
  async function auditPreview(ctx, directory, slot, peers, previewPath, ownPhotos) {
    const provider = await engine();
    const priorSlots = [];
    for (const peer of peers) {
      const imagePath = peer.file ? await materializeImage(ctx.book.file,peer.file,directory) : '';
      priorSlots.push({...peer,imagePath});
    }
    if (!ownPhotos) {
      ownPhotos = [];
      for (const name of photoNames(ctx.state)) ownPhotos.push(await materializeImage(ctx.book.file,name,directory));
    }
    const review = await provider.reviewImage({project:ctx.project,category:slot.category,index:slot.index,
      topic:slot.topic,evidence:slot.evidence,prompt:slot.prompt,directory,ownPhotos,
      previewPath:previewPath || await materializeImage(ctx.book.file,slot.previewFile,directory),priorSlots});
    check(review && ['pass','duplicate','uncertain'].includes(review.verdict) &&
      typeof review.reason === 'string' && Number.isInteger(review.conflictIndex) &&
      (review.verdict !== 'pass' || review.conflictIndex === 0) &&
      (review.conflictIndex === 0 || peers.some(p => p.index === review.conflictIndex)) &&
      (review.verdict !== 'duplicate' || review.conflictIndex > 0), '未取得有效的成图审核结果。');
    slot.review = review;
    slot.reviewPeers = reviewKey(peers,ctx.project);
  }
  async function prepareSlot(ctx,directory,slot,data,op) {
    const {state,project} = ctx;
    for (const value of [data.prompt,data.suggestion])
      check(value == null || typeof value === 'string' && value.length <= 30000,'提示词或建议过长或格式无效。');
    const prompt = (data.prompt ?? slot.prompt ?? '').trim();
    const suggestion = (data.suggestion || '').trim();
    if (op==='generate' || op==='optimize')
      check(slot.topic && slot.prompt && prompt,'请先反推并填写提示词。');
    const selected = preferredReferences(await availableRefs(ctx),slot.category);
    const photos = photoNames(state);
    const referenceKey = digest(JSON.stringify([selected.map(ref=>[ref.id,ref.archive?.sha256]),photos.length > 1 ? photos : state.ownPhoto,
      project.batch,project.market,project.name,project.categoryId,project.facts,project.userSpecifications,project.sellingPoints,slot.category]));
    if (op==='generate' || op==='optimize')
      check(slot.referenceKey===referenceKey,'本图的参考图、实拍或本品资料已更新，请先重新反推中文提示词。');
    check(selected.length, '请先在「' + slot.category + '」分类中选用参考图。');
    const provider = await engine();
    if (op==='optimize') {
      check(suggestion,'请填写本图的优化建议。');
      const revised = await provider.optimizePrompt({project, index:slot.index, category:slot.category,
        topic:slot.topic, evidence:slot.evidence, prompt, suggestion});
      check(typeof revised?.prompt==='string' && revised.prompt.length<=30000 && /\p{Script=Han}/u.test(revised.prompt),
        '模型没有返回有效的中文优化稿。');
      slot.prompt = revised.prompt.trim();
      slot.review = null;
      slot.previewFile = '';
      return;
    }
    const peers = otherTopics(state,slot);
    const ownPhotos = [];
    for (const name of photos) ownPhotos.push(await materializeImage(ctx.book.file,name,directory));
    const opts = {project,category:slot.category,index:slot.index,directory,priorSlots:peers,
      styleSlots:state.slots.filter(s => s.index !== slot.index && s.confirmedPrompt)
        .map(s => ({index:s.index, category:s.category, prompt:s.confirmedPrompt})),
      references:await referenceInputs(ctx,selected),ownPhotos,ownPhoto:ownPhotos[0] || '',
      prompt:op==='generate' ? prompt : [prompt,suggestion].filter(Boolean).join('\n'),
      previousPrompt:prompt,suggestion,topic:slot.topic || '',topicLocked:op==='generate',evidence:slot.evidence || ''};
    const plan = await provider.planTopic(opts);
    validateTopic(plan,peers);
    slot.review = null;
    slot.previewFile = '';
    if (op === 'prompt') {
      Object.assign(opts,{topic:plan.topic.trim(),evidence:plan.evidence.trim()});
      const draft = await provider.derivePrompt(opts);
      check(typeof draft?.prompt==='string' && /\p{Script=Han}/u.test(draft.prompt) && draft.prompt.length<=30000,
        '模型没有返回有效的中文提示词。');
      slot.prompt = draft.prompt.trim();
      slot.topic = opts.topic;
      slot.evidence = opts.evidence;
      slot.referenceKey = referenceKey;
      slot.refs = selected.map(ref => ref.id);
      delete slot.manualRefs;
      return;
    }
    if (op === 'generate') {
      check(slot.topic && topicKey(plan.topic)===topicKey(slot.topic),
        '提示词与当前图位主题不一致，请调整提示词或重新反推。');
      opts.referencePrompt = slot.prompt;
      slot.prompt = prompt;
      const name = await provider.generateImage(opts);
      validateImageName(name);
      const previewPath = join(directory,name);
      const {data:bytes,metadata} = await localRaster(previewPath,directory);
      check(['JPEG','PNG'].includes(metadata.format),'预览图片格式无效。');
      slot.previewFile = 'image-'+slot.index+'-'+randomUUID()+(metadata.format==='JPEG'?'.jpg':'.png');
      await auditPreview(ctx,directory,slot,peers,previewPath,ownPhotos);
      return {[slot.previewFile]:bytes.toString('base64')};
    }
  }
  app.get(prefix+'/library/:refId',async(req,res)=>{
    const {ctx} = await load(req.params.id);
    const inventory = await cases('list',categoryOf(ctx.book));
    const ref = referencePool(ctx,inventory.cases).find(item=>item.id===req.params.refId);
    check(ref?.archive,'未找到已入库图片。',404);
    const bytes = await embedded(ctx,ref);
    res.type(bytes[0]===0xff?'image/jpeg':'image/png').send(bytes);
  });
  app.get(prefix+'/files/:name', async (req,res) => {
    validateImageName(req.params.name);
    const file = await getFile(req.params.id);
    const bytes = await readStudioImage(file,req.params.name).catch(error => {
      if (error.code === 'IMAGE_NOT_FOUND') fail(404,'未找到这张项目图片。');
      throw error;
    });
    res.type(bytes[0]===0xff?'image/jpeg':'image/png').send(bytes);
  });

  async function apply(req,res) {
    const id = req.params.id;
    check(!deleting(id),'项目正在移入回收站。',409);
    check(!operations.has(id),'这个项目正在处理图片，请稍后再试。',409);
    const data = req.body || {};
    const op = req.files?.length ? 'upload' : data.action;
    const startedAt = Date.now();
    const activity = {action:op,phase:'preparing',startedAt,phaseStartedAt:startedAt,total:0,
      loaded:0,classified:0,failed:0,processed:0,groupSize:0};
    operations.set(id,activity);
    let studioImageData;
    let confirmationIssue, classificationInterruption, choiceInventory;
    try {
      const {file,ctx} = await load(id);
      const {book,state,revision} = ctx;
      check(!book.externalDirty && !book.pendingChanges,'请先在历史项目中读入并确认 Excel 修改。',409);
      if (op === 'setReferences') check(typeof data.revision === 'string' && /^[a-f0-9]{64}$/u.test(data.revision),stale,409);
      else check(data.revision===revision,stale,409);
      if (op !== 'classify') updateActivity(activity,{phase:'working'});
      if (['archiveRef','archiveSlot'].includes(op)) {
        const deps = {cases};
        if (op==='archiveRef' && data.archived) deps.readReferenceImage = (await engine()).readReferenceImage;
        await archive(ctx, data, deps);
        return res.json(await present(ctx,cases));
      }
      check(!state.finished || op==='resume','请先恢复生图，再修改项目。');
      if (op === 'setReference' || op === 'setReferences') {
        const result = await saveChoices(ctx,op==='setReference' ? [data] : data.choices,data.revision);
        choiceInventory = result.inventory;
        if (!result.changed) return res.json(await present(ctx,cases,choiceInventory));
      } else if (op === 'classify') classificationInterruption = await classifyReferences(ctx,data,activity);
      else if (op === 'slotCategory') {
        setSlotCategory(state,data.index,data.category);
      } else if (op==='upload' || op==='deletePhoto') {
        let photos = [...photoNames(state)];
        if (op==='deletePhoto') {
          const index = photos.findIndex(name=>assetUrl(book,name)===data.url);
          check(index>=0,'这张本品实拍已不存在。',404);
          photos.splice(index,1);
        } else {
          check(req.files?.length,'请选择本品实拍图。');
          if (data.mode!=='append') photos = [];
          studioImageData = {};
          for (const file of req.files) {
            const photo = await normalizePhoto(file.buffer);
            const name = 'product-'+randomUUID()+'.'+photo.extension;
            studioImageData[name] = photo.data.toString('base64');
            photos.push(name);
          }
        }
        state.ownPhotos = photos;
        state.ownPhoto = photos[0];
        for (const slot of state.slots) {
          if (slot.previewFile && slot.previewFile !== slot.confirmedFile) {
            slot.previewFile = '';
            slot.review = null;
          }
        }
      } else if (op==='finish' || op==='resume') {
        check(op==='resume' || state.slots.some(slot=>slot.confirmedFile),'请先确认至少一张图片。');
        state.finished = op==='finish';
      } else {
        check(['prompt','optimize','generate','confirm'].includes(op),'生图操作无效。');
        const slot = op !== 'confirm' && data.category !== undefined ? setSlotCategory(state,data.index,data.category) :
          state.slots.find(s=>s.index===data.index);
        check(slot && state.slots.every(s=>s.index >= slot.index || s.confirmedFile),'请按顺序确认前面的图位。');
        if (op==='confirm') {
          check(slot.previewFile && slot.prompt && (data.prompt==null || data.prompt===slot.prompt), '请先更新预览。');
          check(slot.review?.verdict === 'pass', slot.review?.reason || '请先生成并审核预览。');
          const peers = otherTopics(state,slot);
          if (slot.reviewPeers !== reviewKey(peers,ctx.project)) {
            const same = peers.find(p => p.topic && topicKey(p.topic) === topicKey(slot.topic));
            if (same) slot.review = {verdict:'duplicate', conflictIndex:same.index, reason:'与第 ' + same.index + ' 张的内容重复。'};
            else await withImageFiles(directory=>auditPreview(ctx,directory,slot,peers));
          }
          if (slot.review.verdict !== 'pass') {
            confirmationIssue = slot.review.reason || '同类图位已更新，请重新生成。';
          } else {
            slot.confirmedPrompt = slot.prompt;
            slot.confirmedFile = slot.previewFile;
            slot.confirmedTopic = slot.topic;
          }
        } else {
          studioImageData = await withImageFiles(directory=>prepareSlot(ctx,directory,slot,data,op));
        }
      }
      // Concurrent copy or research updates can advance the workbook revision during rendering.
      // Recheck the inputs used for this image and preserve unrelated updates.
      updateActivity(activity,{phase:'saving',groupSize:0});
      let current = book;
      for (let attempt=0;;attempt++) {
        try {
          current = await commitProject(file,{expectedRevision:current.revision,imageStudio:state,studioImageData,source:'生图工作台'});
          break;
        } catch (e) {
          if (e.code!=='REVISION_CONFLICT' || attempt>=3) throw e;
          current = await readProject(file,{readOnly:true});
          check(!current.externalDirty && !current.pendingChanges && context(current).revision===revision,stale,409);
        }
      }
      if (confirmationIssue) fail(409,confirmationIssue);
      if (classificationInterruption) throw classificationInterruption;
      res.json(await present(context(current),cases,choiceInventory));
    } finally {
      operations.delete(id);
    }
  }
  app.post(prefix,apply);
  app.post(prefix+'/product-photo',(req,res,next)=>upload.array('photo')(req,res,error=>{
    if (error?.code==='LIMIT_UNEXPECTED_FILE')
      return res.status(422).json({error:'本品实拍须通过 photo 字段上传。'});
    if (error?.code==='LIMIT_FILE_SIZE') return res.status(422).json({error:'每张本品实拍最大为 12 MB。'});
    if (error) return next(error);
    if (!req.files?.length) return res.status(422).json({error:'请选择本品实拍图。'});
    return apply(req,res).catch(next);
  }));
  return id => operations.has(id);
}

