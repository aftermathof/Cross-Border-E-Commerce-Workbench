import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import multer from 'multer';
import { competitorPriceEvidence, competitorReferences } from './competitor-archive.js';
import { readProject, commitProject, readStudioImage, readStudioImages, saveReferenceAnalyses } from './project-workbook.js';
import { galleryImagePlatform, uniqueGalleryImages } from '../public/js/gallery-images.js';
import { fail } from './utils.js';
import { removeModelTemp } from './codex-model.js';
import { withModel } from './model-choice.js';
import { imageProductMaterial, listingFields } from '../skills/image-generation/scripts/product-material.js';
import { localRaster } from '../skills/image-generation/scripts/media.js';

import {
  imageCategories as categories, slotCategory, referenceCategory, orderReferences, slotBlueprint, isCustomSlot,
  MAX_SLOT_REFERENCES, designRefModes, photoRoles, resolvePhotoRole, detectLimitedViewpoints,
  filterOwnPhotosForSlot, slotPreset, slotReferences, refsClaimedByOthers, categoryGuide
} from '../public/js/image-categories.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const array = value => Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/u) : [];
const check = (value, message, status = 422) => { if (!value) fail(status, message); };
const stale = '项目的生图资料已有更新，请刷新后再试。';
const validDesignRefModes = new Set(designRefModes.map(item => item.value));
const categoryOf = ({project:p}) => ({market:p.market.toLowerCase(), categoryId:p.categoryId,
  categoryName:p.categoryName, localName:p.localName});
const normalizePhoto = async bytes => (await import('../skills/image-generation/scripts/media.js')).normalizePhoto(bytes);
const photoNames = state => state.ownPhotos ?? (state.ownPhoto ? [state.ownPhoto] : []);
const currentConfirmed = slot => Boolean(slot.confirmedFile && slot.confirmedFile===slot.previewFile &&
  slot.confirmedPrompt===slot.prompt);

function inferUploadRole(originalName = '') {
  const lower = String(originalName).toLowerCase();
  if (/(?:^|[\s_-])logo(?:$|[\s_.-])|品牌标|商标/u.test(lower)) return 'brand_logo';
  if (/清单|全家福|套装|kit|unbox/u.test(lower)) return 'kit_overview';
  if (/细节|接口|特写|detail|macro/u.test(lower)) return 'detail_macro';
  return '';
}

function gallery(book) {
  const refs = [];
  for (const {row,id} of competitorReferences(book)) {
    const platform = id.split(':')[0];
    const amazon = platform === 'amazon-us';
    if (!platform || (!amazon && !['蓝鲸','美客多'].includes(row.平台))) continue;
    const raw = [...array(row.主图及轮播图), row.主图, row.图片链接, row.图片地址, row.主图URL, row.imageUrl];
    const galleryUrls = uniqueGalleryImages(raw, array(row.视频封面));
    const photos = amazon ? galleryUrls : uniqueGalleryImages([...raw,...array(row.详情图)], array(row.视频封面));
    let position = 0;
    for (const url of photos) {
      if (galleryImagePlatform(new URL(url)) !== platform) continue;
      refs.push({id:digest(id + '\n' + url).slice(0,32), url, platform, productId:row.商品ID || row.ASIN,
        title:row.标题 || '', galleryPosition:++position, role:position === 1 ? '主图' : galleryUrls.includes(url) ? '轮播图' : '详情图', row});
    }
  }
  return refs;
}

// New studio state: classification only. Reference selection belongs to each slot, never global.
function studioState(book) {
  const saved = book.imageStudio || {};
  const savedSlots = Array.isArray(saved.slots) ? saved.slots : [];
  const byIndex = new Map(savedSlots.map(slot => [slot.index, slot]));
  const slots = [];
  const indices = [...slotBlueprint.map(slot=>slot.index), ...[...byIndex.keys()].filter(isCustomSlot).sort((a,b)=>a-b)];
  for (const i of indices) {
    const slot = byIndex.get(i) || {index:i};
    const preset = slotPreset(i);
    // Slots follow their preset type unless the user picked another type by hand.
    const hasSavedWork = Boolean(slot.prompt || slot.promptZh || slot.previewFile || slot.confirmedFile);
    const keepCategory = slot.categoryManual ?? hasSavedWork;
    const category = keepCategory && !isCustomSlot(i) ? slotCategory(slot.category, i) : preset.category;
    const cloned = {...slot};
    cloned.index = i;
    cloned.category = category;
    cloned.title = slotPreset(i,category).title;
    if (typeof cloned.promptZh === 'string') cloned.prompt = cloned.promptZh;
    if (typeof cloned.confirmedPromptZh === 'string') cloned.confirmedPrompt = cloned.confirmedPromptZh;
    if (typeof cloned.secondaryRefFocus !== 'string') cloned.secondaryRefFocus = '';
    cloned.categoryManual = Boolean(slot.categoryManual || (keepCategory && category !== preset.category));
    // Migrate the old free-form refs list into the ordered selectedRefs pair and drop it.
    const legacyIds = Array.isArray(cloned.refs) ? cloned.refs : [];
    if (!Array.isArray(cloned.selectedRefs)) cloned.selectedRefs = legacyIds;
    cloned.selectedRefs = [...new Set(cloned.selectedRefs.filter(id => typeof id === 'string'))].slice(0, MAX_SLOT_REFERENCES);
    if (isCustomSlot(i)) {
      cloned.selectedRefs = [];
      cloned.secondaryRefFocus = '';
    }
    for (const key of ['review','reviewPeers','promptZh','confirmedPromptZh','shotPlan','manualRefs','refs']) delete cloned[key];
    slots.push(cloned);
  }
  const state = {
    ...saved,
    finished: Boolean(saved.finished),
    slots,
    nextCustomSlot: Math.max(isCustomSlot(saved.nextCustomSlot) ? saved.nextCustomSlot : 0, slots.at(-1).index + 1),
    // Legacy containers are dropped: no per-image checkboxes, no tags, no storyboard.
    complete: undefined,
    storyboard: undefined,
    referenceChoices: undefined,
    designRefMode: validDesignRefModes.has(saved.designRefMode) ? saved.designRefMode : 'all_selected',
    ownPhotoMeta: {...saved.ownPhotoMeta},
    refClassifyErrors: {...saved.refClassifyErrors},
    // refCategories holds classification only (refId -> 主图/产品展示/产品对比/用户体验).
    refCategories: Object.fromEntries(Object.entries(saved.refCategories || {})
      // "主图与产品展示" was a combined bucket; non-cover images belong to 产品展示.
      .map(([id, category]) => [id, category === '主图与产品展示' ? '产品展示' : referenceCategory(category)])
      .filter(([, category]) => Boolean(category)))
  };
  delete state.complete;
  delete state.storyboard;
  delete state.referenceChoices;
  for (const [id, choice] of Object.entries(saved.referenceChoices || {})) {
    // Carry a previously classified category forward once; unknown categories are re-judged by the model.
    const category = choice?.category === '主图与产品展示' ? '产品展示' : referenceCategory(choice?.category);
    if (category && !state.refCategories[id]) state.refCategories[id] = category;
  }
  return state;
}

function setSlotCategory(state, index, category) {
  const position = state.slots.findIndex(slot => slot.index === index);
  check(position >= 0 && categories.includes(category),'请选择有效图位和类别。');
  check(index===1 ? category==='主图' : category!=='主图','主图仅用于第 1 张，其他图位请选择展示、对比或体验。');
  const slot = state.slots[position];
  if (slot.category === category) return slot;
  check(!isCustomSlot(index),'自由创作图位无需切换类别。');
  check(!slot.confirmedFile,'已确认图位保留原类别，请选择其他图位。');
  delete slot.prompt;
  delete slot.previewFile;
  delete slot.topic;
  delete slot.evidence;
  slot.category = category;
  slot.categoryManual = true;
  // References are chosen independently of the slot's type, so a type change keeps them.
  if (slot.selectedRefs.length <= 1) slot.secondaryRefFocus = '';
  return slot;
}

function context(book) {
  const material = imageProductMaterial(book);
  const refs = gallery(book);
  const state = studioState(book);
  const inputs = [book.projectUid || book.id, book.project.batch,categoryOf(book), book.project.name];
  const galleryKeys = refs.map(({id,role,title}) => [id,role,title]);
  const revision = digest(JSON.stringify([...inputs,material,galleryKeys,state]));
  const studioRevision = digest(JSON.stringify([...inputs,galleryKeys,state]));
  const missing = Object.keys(listingFields).filter(stage=>!material.listingCopy[stage]);
  const listingBlock = missing.length ? '请先在链接内容中完成并确认'+missing.map(stage=>'「'+listingFields[stage]+'」').join('、')+'。' : '';
  return {book, refs, state, revision, studioRevision, listingBlock, project:{...book.project, ...material}};
}

function referencePool(ctx,items) {
  const byId = new Map(ctx.refs.map(ref=>[ref.id,{...ref}]));
  for (const item of items) {
    for (const image of item.archivedImages || []) {
      const galleryKey = /^gallery:([a-f0-9]{32})$/u.exec(image.key)?.[1];
      const ownPosition = /^own:.+:([1-9]\d*)$/u.exec(image.key)?.[1];
      if (!image.key || !image.sha256) continue;
      const id = galleryKey || digest(item.id+'\n'+image.key).slice(0,32);
      const ref = byId.get(id) || {id,productId:item.productId,title:item.title || '',role:image.caption,
        url:'/api/v2/projects/'+encodeURIComponent(ctx.book.id)+'/images/library/'+id,libraryOnly:true};
      ref.archive = {caseId:item.id,key:image.key,sha256:image.sha256};
      const position = image.galleryPosition || image.position || Number(ownPosition || /^position:([1-9]\d*)$/u.exec(image.key)?.[1]);
      if (!ref.galleryPosition && position > 0) ref.galleryPosition = Number(position);
      ref.libraryCategory = item.kind==='own' && image.imageCategory==='主图与产品展示' && position>=1
        ? slotCategory(image.imageCategory,position) : referenceCategory(image.imageCategory);
      byId.set(id,ref);
    }
  }
  const saved = ctx.state.refCategories;
  const errors = ctx.state.refClassifyErrors || {};
  return orderReferences(Array.from(byId.values(), ref => {
    let category = saved[ref.id] || ref.libraryCategory || '';
    if (ref.galleryPosition === 1) category = '主图';
    else if (ref.galleryPosition > 1 && category === '主图') category = '';
    return {...ref, category, classified:Boolean(category),
      ...(!category && errors[ref.id] ? {classifyError: errors[ref.id]} : {})};
  }),new Set(ctx.state.slots.flatMap(slot=>slot.selectedRefs)));
}

function otherTopics(state, slot) {
  const peers = [];
  for (const other of state.slots) {
    if (isCustomSlot(other.index) || other.index === slot.index || other.category !== slot.category) continue;
    const common = {index:other.index, category:other.category};
    if (other.confirmedFile) peers.push({...common, topic:other.confirmedTopic || '',
      prompt:other.confirmedPrompt, file:other.confirmedFile, confirmed:true});
    if (other.prompt && (!other.confirmedFile || other.previewFile !== other.confirmedFile || other.prompt !== other.confirmedPrompt))
      peers.push({...common, topic:other.topic || '', prompt:other.prompt, file:other.previewFile || ''});
  }
  return peers;
}

const topicKey = value => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
function validateTopic(plan, peers) {
  check(plan && typeof plan.topic === 'string' && typeof plan.evidence === 'string' &&
    Number.isInteger(plan.conflictIndex), '没有取得有效的维度检查结果，请重试。');
  const conflict = peers.find(p => p.index === plan.conflictIndex ||
    (p.topic && topicKey(p.topic) === topicKey(plan.topic)));
  if (conflict) fail(422, '与第 ' + conflict.index + ' 张的内容重复。请更换维度。');
}

function assetUrl(book, name) {
  return name ? '/api/v2/projects/' + encodeURIComponent(book.id) + '/images/files/' + encodeURIComponent(name) : '';
}

function renderRevision({book,project,state},slot) {
  return slot && digest(JSON.stringify([book.projectUid || book.id,book.project.batch,slot.index,slot.category,
    project.listingCopy, slot.topic, slot.evidence, state.designRefMode,
    photoNames(state).map(name => [name,resolvePhotoRole(name,state.ownPhotoMeta)]), slot.selectedOwnPhotos,
    slot.prompt,slot.previewFile,slot.confirmedFile,slot.confirmedPrompt,
    Array.isArray(slot.selectedRefs) ? slot.selectedRefs : [], slot.secondaryRefFocus || '']));
}

async function present(ctx, cases, inventory) {
  const {book,state,revision} = ctx;
  const items = inventory ?? (await cases('list', categoryOf(book))).cases;
  const archived = new Map(items.flatMap(item=>(item.archivedImages || []).map(img=>[img.key,img])));
  const pool = referencePool(ctx,items);
  const photos = photoNames(state);
  const ownPhotoItems = photos.map(name => ({
    name,
    url: assetUrl(book, name),
    role: resolvePhotoRole(name, state.ownPhotoMeta)
  }));
  return {
    projectName:book.project.name,
    revision, bookRevision:book.revision,
    listingBlock:ctx.listingBlock,
    finished:state.finished,
    nextCustomSlot:state.nextCustomSlot,
    ownPhoto:assetUrl(book,state.ownPhoto),
    ownPhotos:photos.map(name=>assetUrl(book,name)),
    ownPhotoItems,
    limitedViewpoints:detectLimitedViewpoints(photos, state.ownPhotoMeta),
    designRefMode: state.designRefMode || 'all_selected',
    // Gallery carries classification only; there is no global selection or tagging.
    refs:pool.map(({row,archive,...ref})=>({...ref,archiveDigest:archive?.sha256,archived:Boolean(archive)})),
    slots:state.slots.map(slot=>{
      const stored = archived.get(ownKey(book,slot));
      const photoFilter = filterOwnPhotosForSlot(photos, state.ownPhotoMeta, slot);
      const chosen = slotReferences(slot, pool);
      const claimedElsewhere = refsClaimedByOthers(state.slots, slot.index);
      return {
        index:slot.index,
        title:slotPreset(slot.index,slot.category).title,
        category:slot.category,
        categoryGuide: categoryGuide[slot.category] || '',
        selectedRefs: chosen.map(ref => ref.id),
        // Candidates are this slot's own pool: same category, not taken by another slot.
        candidates: isCustomSlot(slot.index) ? [] : pool.filter(ref => ref.category === slot.category)
          .map(({id,url,title,galleryPosition,libraryOnly,archived})=>
            ({id,url,title,galleryPosition,libraryOnly:Boolean(libraryOnly),archived:Boolean(archived),
              claimedElsewhere:claimedElsewhere.has(id)})),
        secondaryRefFocus: slot.secondaryRefFocus || '',
        selectedOwnPhotos: Array.isArray(slot.selectedOwnPhotos) ? slot.selectedOwnPhotos.map(name => assetUrl(book, name)) : [],
        effectiveOwnPhotos: photoFilter.selected.map(name => assetUrl(book, name)),
        prompt:slot.prompt || '',
        renderRevision:renderRevision(ctx,slot),
        topic:slot.topic || '',
        evidence:slot.evidence || '',
        preview:assetUrl(book,slot.previewFile),
        confirmed:currentConfirmed(slot),
        archived:Boolean(stored && stored.source===slot.confirmedFile),
        confirmedPreview:assetUrl(book,slot.confirmedFile)
      };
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

async function archive(ctx, data, deps) {
  const {book,state,refs} = ctx;
  check(typeof data.archived==='boolean','请选择图片入库或出库。');
  const payload = {...categoryOf(book),platform:'mercadolibre',present:data.archived};
  if (data.action==='archiveRef') {
    const inventory = (await deps.cases('list', categoryOf(book))).cases;
    const pool = referencePool(ctx, inventory);
    const pooled = pool.find(item => item.id === data.refId);
    const ref = refs.find(item => item.id === data.refId);
    check(ref || (!data.archived && pooled?.archive),'当前竞品图库没有这张图。');
    if (!data.archived && pooled?.archive) {
      const owner = inventory.find(item => item.id === pooled.archive.caseId);
      const row = ref?.row;
      if (owner?.kind === 'own') {
        Object.assign(payload, {
          kind:'own', platform:owner.platform || 'mercadolibre',
          projectId:owner.projectId || book.id, projectUid:owner.projectUid || book.projectUid,
          previousCaseId:owner.id, productId:owner.productId || '', url:owner.url || '',
          price:owner.price ?? book.project.price, priceType:owner.priceType || 'current',
          priceCurrency:owner.priceCurrency || book.project.currency, priceSource:owner.priceSource || '本品项目价格',
          imageKey:pooled.archive.key, sha256:pooled.archive.sha256
        });
      } else {
        const url = owner?.url || row?.链接 || '';
        const productId = owner?.productId || ref?.productId || pooled.productId || '';
        Object.assign(payload, {
          kind:'competitor', platform:owner?.platform || ref?.platform || 'mercadolibre',
          productId, url,
          ...(row ? competitorPriceEvidence(row, ref.platform) : {
            price:owner?.price ?? null, priceType:owner?.priceType || 'unverified',
            priceCurrency:owner?.priceCurrency || '', priceSource:owner?.priceSource || '', priceUrl:owner?.url || url
          }),
          imageKey:pooled.archive.key, sha256:pooled.archive.sha256,
          caption:ref?.role || pooled.role || '', source:ref?.url || pooled.url || '', galleryPosition:ref?.galleryPosition || pooled.galleryPosition
        });
      }
    } else {
      const row = ref.row;
      Object.assign(payload,{kind:'competitor',platform:ref.platform,productId:ref.productId,url:row.链接,
        ...competitorPriceEvidence(row,ref.platform),
        imageKey:pooled?.archive?.key || ('gallery:'+ref.id),
        ...(pooled?.archive?.sha256 ? {sha256:pooled.archive.sha256} : {}),
        caption:ref.role,source:ref.url,galleryPosition:ref.galleryPosition});
      if (data.archived) {
        const category = ref.galleryPosition === 1 ? '主图' : (pooled?.category || state.refCategories[ref.id] || '');
        check(ref.galleryPosition === 1 || category !== '主图','只有产品的第一张图可归为主图。');
        check(categories.includes(category),'请先为这张参考图分类。');
        payload.imageCategory = category;
        payload.imageData = (await normalizePhoto(await deps.readReferenceImage(ref.url))).data;
      }
    }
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

export function registerImageStudio(app, {getFile,cases,imageEngine,deleting,traces}) {
  const prefix = '/api/v2/projects/:id/images';
  const operations = new Map();
  function updateActivity(activity, updates) {
    if (updates.phase && activity.phase !== updates.phase) activity.phaseStartedAt = Date.now();
    Object.assign(activity,updates);
    activity.processed = activity.classified + activity.failed;
  }
  const upload = multer({storage:multer.memoryStorage(),defParamCharset:'utf8',limits:{fileSize:12*1024*1024,fields:2}});
  const engine = async () => imageEngine || await import('../skills/image-generation/scripts/engine.js');
  // Studio images are immutable per name, and reading one costs a full workbook parse (~2 s).
  // The gallery alone requests dozens of them, so small decoded copies stay in memory.
  const imageCache = new Map();
  const pendingImages = new Map();
  let cacheBytes = 0;
  function batchImage(file,stamp,name) {
    if (!pendingImages.has(stamp)) {
      const names = new Set();
      const request = new Promise(resolve=>setTimeout(resolve,20)).then(()=>{
        pendingImages.delete(stamp);
        return readStudioImages(file,[...names]);
      });
      pendingImages.set(stamp,{names,request});
    }
    const batch = pendingImages.get(stamp);
    batch.names.add(name);
    return batch.request.then(images=>Object.hasOwn(images,name)
      ? Buffer.from(images[name],'base64') : readStudioImage(file,name));
  }
  async function studioImageBytes(file,name) {
    const info = await stat(file);
    const key = [file,info.mtimeMs,info.size,name].join('\n');
    const hit = imageCache.get(key);
    if (hit) {
      imageCache.delete(key);
      imageCache.set(key, hit);
      return hit;
    }
    const bytes = await batchImage(file,key.slice(0,-name.length),name);
    if (!imageCache.has(key)) {
      imageCache.set(key,bytes);
      cacheBytes += bytes.length;
    }
    while (cacheBytes > 96*1024*1024) {
      const oldest = imageCache.keys().next().value;
      cacheBytes -= imageCache.get(oldest).length;
      imageCache.delete(oldest);
    }
    return bytes;
  }
  // Reading the workbook costs a full Python parse (~1–2 s) and the gallery polls it after every
  // click. Reuse the parse until the file on disk actually changes.
  const bookCache = new Map();
  async function readStudioBook(file) {
    const info = await stat(file).catch(() => null);
    const stamp = info ? info.mtimeMs + ':' + info.size : '';
    const hit = bookCache.get(file);
    if (hit && hit.stamp === stamp) return hit.book;
    const book = await readProject(file,{readOnly:true,responseView:'studio'});
    const after = await stat(file).catch(() => null);
    const afterStamp = after ? after.mtimeMs + ':' + after.size : '';
    // Only cache a read that was not racing a write.
    if (afterStamp === stamp) bookCache.set(file,{stamp,book});
    return book;
  }
  const forgetBook = file => bookCache.delete(file);

  async function load(id) {
    const file = await getFile(id);
    const book = await readStudioBook(file);
    return {file,ctx:context(book)};
  }
  app.get(prefix+'/activity',(req,res)=>{
    const activities = [...(operations.get(req.params.id)?.values() || [])];
    const activity = activities.find(item=>item.action==='classify') || activities[0] || null;
    res.set('Cache-Control','no-store').json(activity ? {activity,activities} : {activity:null});
  });
  app.get([prefix,prefix+'/workbook'], async (req,res) => {
    res.set({'Cache-Control':'no-store','X-Workbench-Image-Storage':'workbook'});
    if (req.query.view === 'progress') {
      // A card needs only the saved confirmations, not the gallery or category library.
      const book = await readStudioBook(await getFile(req.params.id));
      const {slots} = studioState(book);
      const {name,market,localName,categoryName,categoryId} = book.project;
      return res.json({project:{name,market,localName,categoryName,categoryId},slots:slots.map(slot => ({
        confirmed:currentConfirmed(slot), confirmedPreview:assetUrl(book,slot.confirmedFile)
      }))});
    }
    const {ctx} = await load(req.params.id);
    res.json(await present(ctx,cases));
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
  async function referenceInputs(ctx, selected, useDesigns = false, forceBytes = false) {
    const inputs = [];
    for (const {row,archive,...ref} of selected) {
      const imageVersion = `regions-v2:${archive?.sha256 || ref.url}`;
      const saved = useDesigns && ctx.book.referenceAnalyses?.[ref.id];
      const designEvidence = saved?.imageVersion === imageVersion ? saved.evidence : undefined;
      const modeEvidence = saved?.imageVersion?.replace(/^regions-v1:/u,'') === (archive?.sha256 || ref.url) ? saved?.evidence : undefined;
      inputs.push({...ref,imageVersion,modeEvidence,source:archive?'品类库':'当前竞品',designEvidence,
        ...(archive && (forceBytes || !designEvidence) && {bytes:await embedded(ctx,{archive})})});
    }
    return inputs;
  }
  async function saveCategory(ctx, updates) {
    check(Array.isArray(updates) && updates.length,'请选择至少一张参考图。');
    const inventory = (await cases('list', categoryOf(ctx.book))).cases;
    const pool = new Map(referencePool(ctx, inventory).map(ref => [ref.id, ref]));
    for (const update of updates) {
      check(typeof update?.refId === 'string' && categories.includes(update.category),
        '请选择有效的参考图与类别。');
      const ref = pool.get(update.refId);
      check(ref,'这张图片已不在参考图库中。');
      check(ref.galleryPosition === 1 ? update.category === '主图' : update.category !== '主图',
        '只有产品的第一张图可归为主图。');
      ctx.state.refCategories[update.refId] = update.category;
      delete ctx.state.refClassifyErrors?.[update.refId];
    }
  }
  async function classifyReferences(ctx, data, activity) {
    const refs = await availableRefs(ctx);
    const state = ctx.state;
    const ids = data.refIds;
    check(ids === undefined || Array.isArray(ids) && ids.length <= 12 && ids.every(id=>typeof id==='string'),
      '分类批次的图片编号无效。');
    // Only unclassified non-cover images are sent to the model. Classified images are never re-sent.
    const pending = refs.filter(ref => !ref.classified && ref.galleryPosition !== 1 &&
      (!ids || ids.includes(ref.id))).slice(0,4);
    updateActivity(activity,{phase:'reading',total:pending.length,galleryTotal:refs.length,
      baseClassified:refs.filter(ref=>ref.classified).length});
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
    const onProgress = event => updateActivity(activity,{...event,
      classified:Math.min(event.classified, pending.length),
      failed:failures.length+event.failed});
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
    const pendingById = new Map(pending.map(ref => [ref.id, ref]));
    for (const row of rows) {
      check(row && outstanding.delete(row.id),'本批参考图结果包含重复或未知的编号。');
      const refMeta = pendingById.get(row.id);
      const category = refMeta?.galleryPosition === 1 ? '主图'
        : (categories.includes(row.category) && row.category !== '主图' ? row.category : '');
      if (category) {
        state.refCategories[row.id] = category;
        delete state.refClassifyErrors?.[row.id];
      } else {
        state.refClassifyErrors ||= {};
        if (typeof row.readError === 'string' && row.readError.trim()) state.refClassifyErrors[row.id] = '图片读取失败：' + row.readError.slice(0,380);
        else if (typeof row.classificationError === 'string' && row.classificationError.trim()) state.refClassifyErrors[row.id] = '待复核：' + row.classificationError.slice(0,380);
        else check(false,'本批参考图缺少分类结果或待处理原因。');
      }
    }
    check(interruption || !outstanding.size,'本批参考图的分类不完整。');
    let classified = 0, failed = 0;
    for (const row of rows) {
      if (state.refCategories[row.id]) classified++;
      else failed++;
    }
    updateActivity(activity,{loaded:Math.max(activity.loaded,rows.filter(row=>!row.readError).length),
      classified,failed,groupSize:0});
    return interruption;
  }
  async function prepareSlot(ctx,directory,slot,data,op) {
    const {state,project} = ctx;
    check(!ctx.listingBlock,ctx.listingBlock);
    for (const value of [data.prompt,data.suggestion])
      check(value == null || typeof value === 'string' && value.length <= 30000,'提示词或建议过长或格式无效。');
    check(data.secondaryRefFocus == null || (typeof data.secondaryRefFocus === 'string' && data.secondaryRefFocus.length <= 1000),
      '次图参考点过长或格式无效。');
    const prompt = (data.prompt ?? slot.prompt ?? '').trim();
    const suggestion = (data.suggestion || '').trim();
    const custom = isCustomSlot(slot.index);
    if (custom || op==='generate' || op==='optimize') check(prompt,'请填写本图提示词。');
    if (custom && op!=='prompt') check(slot.prompt?.trim(),'请先优化提示词。');
    if (custom && op==='generate') check(!suggestion,'请先应用或清空优化建议。');
    const provider = await engine();
    const savedPhotoNames = photoNames(state);
    const newTask = op==='prompt';
    const typed = prompt.replace(/\r\n/g,'\n') === (slot.prompt || '').trim().replace(/\r\n/g,'\n') ? '' : prompt;
    const photoFilter = filterOwnPhotosForSlot(savedPhotoNames, state.ownPhotoMeta,
      custom ? {...slot,prompt} : newTask ? {...slot,topic:'',evidence:'',prompt:typed} : slot);
    const ownPhotoMeta = {};
    const ownPhotos = await Promise.all(photoFilter.selected.map(async name => {
      validateImageName(name);
      const localPath = join(directory,randomUUID()+extname(name));
      await writeFile(localPath,await studioImageBytes(ctx.book.file,name),{flag:'wx'});
      const role = resolvePhotoRole(name, state.ownPhotoMeta);
      if (role) ownPhotoMeta[basename(localPath)] = {role};
      return localPath;
    }));
    if (op==='optimize') check(suggestion,'请填写本图的优化建议。');

    // The slot's own ordered selection is the only reference source.
    const allRefs = custom ? [] : await availableRefs(ctx);
    const selected = slotReferences(slot, allRefs);
    if (!custom && op==='prompt') check(selected.length, '请先在下方「本图参考图」中勾选 1–2 张参考图。');

    const rawFocus = data.secondaryRefFocus !== undefined ? data.secondaryRefFocus : (slot.secondaryRefFocus || '');
    const secondaryRefFocus = slot.selectedRefs.length > 1 ? String(rawFocus || '').trim() : '';
    slot.secondaryRefFocus = secondaryRefFocus;

    const designRefMode = validDesignRefModes.has(data.designRefMode) ? data.designRefMode : (state.designRefMode || 'all_selected');
    let inputIds = slot.selectedRefs;
    if (op === 'generate' && designRefMode === 'text_blueprint') inputIds = [];
    if (op === 'generate' && designRefMode === 'primary_only') inputIds = inputIds.slice(0,1);
    const inputRefs = selected.filter(ref => inputIds.includes(ref.id));
    check(inputRefs.length === inputIds.length,'本图选用的参考图已移除，请重新选择。');
    const opts = {
      project,category:slot.category,index:slot.index,directory,
      priorSlots:custom ? [] : otherTopics(state,slot),
      designRefMode:custom ? 'text_blueprint' : designRefMode,
      secondaryRefFocus,
      limitedViewpoints: photoFilter.limitedViewpoints,
      ownPhotoMeta,
      styleSlots:custom ? [] : state.slots.filter(s => !isCustomSlot(s.index) && s.index !== slot.index && s.confirmedPrompt)
        .map(s => ({index:s.index, category:s.category, prompt:s.confirmedPrompt})),
      ownPhotos,ownPhoto:ownPhotos[0] || '',prompt,suggestion,topic:slot.topic || '',evidence:slot.evidence || '',
      references:custom ? [] : await referenceInputs(ctx, inputRefs, true, true),
      async saveDesigns(rows) {
        await saveReferenceAnalyses(ctx.book.file,ctx.book.projectUid || ctx.book.id,
          Object.fromEntries(rows.map(({ref,evidence})=>[ref.id,{imageVersion:ref.imageVersion,evidence}])));
        for (const {ref,evidence} of rows) ref.designEvidence = evidence;
      }
    };
    if (op==='optimize' || (custom && op==='prompt')) {
      const revised = op==='prompt' ? await provider.derivePrompt(opts) : await provider.optimizePrompt(opts);
      check(typeof revised?.prompt==='string' && revised.prompt.length<=30000 && /\p{Script=Han}/u.test(revised.prompt),
        '模型没有返回有效的中文优化稿。');
      slot.prompt = revised.prompt.trim();
      slot.previewFile = '';
      return;
    }
    if (op==='generate') {
      let renderRecord;
      opts.onRenderRecord = record => { renderRecord = record; };
      if(prompt!==slot.prompt) {
        opts.topic='';
        opts.evidence='';
      }
      slot.prompt = prompt;
      const name = await provider.generateImage(opts);
      validateImageName(name);
      const {data:bytes,metadata} = await localRaster(join(directory,name),directory);
      check(['JPEG','PNG'].includes(metadata.format),'预览图片格式无效。');
      slot.previewFile = 'image-'+slot.index+'-'+randomUUID()+(metadata.format==='JPEG'?'.jpg':'.png');
      if (renderRecord) slot.renderRecord = {...renderRecord,previewFile:slot.previewFile};
      else delete slot.renderRecord;
      return {[slot.previewFile]:bytes.toString('base64')};
    }
    const peers = opts.priorSlots;
    opts.imageRunner = provider.createImageRunner?.();
    Object.assign(opts,{topic:'',evidence:'',prompt:[typed,suggestion].filter(Boolean).join('\n'),
      previousPrompt:typed,reusingDraft:false});
    const plan = await provider.planTopic(opts);
    validateTopic(plan,peers);
    Object.assign(opts,{topic:plan.topic.trim(),evidence:plan.evidence.trim()});
    const draft = await provider.derivePrompt(opts);
    check(typeof draft?.prompt==='string' && draft.prompt.length<=30000 && /\p{Script=Han}/u.test(draft.prompt),
      '模型没有返回有效的中文提示词。');
    Object.assign(slot,{prompt:draft.prompt.trim(),topic:opts.topic,evidence:opts.evidence,previewFile:''});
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
    const bytes = await studioImageBytes(file,req.params.name).catch(error => {
      if (error.code === 'IMAGE_NOT_FOUND') fail(404,'未找到这张项目图片。');
      throw error;
    });
    // The file name carries a random UUID, so its content never changes under that name.
    res.set('Cache-Control','private, max-age=31536000, immutable');
    res.type(bytes[0]===0xff?'image/jpeg':'image/png').send(bytes);
  });

  function mergeStudio(ctx, latest, op) {
    const original = studioState(ctx.book);
    const merged = latest.state;
    check(!merged.finished && !original.finished && ctx.book.project.batch === latest.book.project.batch &&
      ctx.book.projectUid === latest.book.projectUid,stale,409);
    const automatic = op === 'classify' || op === 'classifyReferences';
    const alreadyClassified = new Set(Object.keys(merged.refCategories).filter(id=>merged.refCategories[id]));
    for (const key of ['refCategories','refClassifyErrors']) {
      for (const id of new Set([...Object.keys(original[key]), ...Object.keys(ctx.state[key])])) {
        if (ctx.state[key][id] === original[key][id]) continue;
        if (automatic && alreadyClassified.has(id)) continue;
        check(original[key][id] === merged[key][id] || merged[key][id] === ctx.state[key][id],stale,409);
        if (ctx.state[key][id] === undefined) delete merged[key][id];
        else merged[key][id] = ctx.state[key][id];
      }
    }
    for (const [i,slot] of ctx.state.slots.entries()) {
      if (isDeepStrictEqual(original.slots[i],slot)) continue;
      check(isDeepStrictEqual(original.slots[i],merged.slots[i]),stale,409);
      merged.slots[i] = slot;
    }
    if (op === 'addSlot') merged.nextCustomSlot = Math.max(merged.nextCustomSlot,ctx.state.nextCustomSlot);
    const claimed = merged.slots.flatMap(slot=>slot.selectedRefs);
    check(new Set(claimed).size===claimed.length,'参考图已在其他图位选用，请核对后重试。',409);
    return merged;
  }

  async function saveStudio(ctx,studioImageData,allowMaterialChange,render,op) {
    let current = ctx.book;
    let state = ctx.state;
    let materialChanged = false;
    for (let attempt=0;;attempt++) {
      try {
        const book = await commitProject(current.file,{expectedRevision:current.revision,imageStudio:state,
          studioImageData,responseView:'studio',source:'生图工作台'});
        // The file changed on disk: the cached parse is stale from here on.
        forgetBook(current.file);
        return {book,materialChanged};
      } catch (e) {
        if (e.code!=='REVISION_CONFLICT' || attempt>=3) throw e;
        current = await readProject(current.file,{readOnly:true,responseView:'studio'});
        const latest = context(current);
        check(!current.externalDirty && !current.pendingChanges,stale,409);
        if (['classify','classifyReferences','setReferenceCategory','setReferenceCategories','setSlotRefs','addSlot'].includes(op)) {
          state = mergeStudio(ctx, latest, op);
          continue;
        }
        if (render && (latest.studioRevision !== ctx.studioRevision || op==='generate')) {
          const i = latest.state.slots.findIndex(s=>s.index===render.index);
          check(!latest.state.finished && renderRevision(latest,latest.state.slots[i])===render.revision,stale,409);
          state = latest.state;
          const result = ctx.state.slots.find(s=>s.index===render.index);
          if (op==='prompt' && !isCustomSlot(result.index)) validateTopic({...result,conflictIndex:0},otherTopics(state,result));
          state.slots[i] = result;
          continue;
        }
        check(latest.studioRevision===ctx.studioRevision,stale,409);
        materialChanged = latest.revision!==ctx.revision;
        check(!materialChanged || allowMaterialChange,stale,409);
      }
    }
  }

  async function apply(req, onPosition) {
    const id = req.params.id;
    check(!deleting(id),'项目正在移入回收站。',409);

    const data = req.body || {};
    const op = req.files?.length ? 'upload' : data.action;
    const startedAt = Date.now();
    const activity = {action:op,phase:'preparing',startedAt,phaseStartedAt:startedAt,total:0,
      loaded:0,classified:0,failed:0,processed:0,groupSize:0};
    const running = operations.get(id) || new Map();
    const exclusive = ['finish','resume','deleteSlot'].includes(op);
    const slotAction = ['generate','prompt','optimize','confirm','slotCategory','setSlotRefs','archiveSlot'].includes(op);
    const key = exclusive ? 'exclusive' : slotAction ? 'slot:'+data.index :
      op==='archiveRef' ? 'archive:'+data.refId : ['classify','classifyReferences'].includes(op) ? 'classify' : 'edit';
    check(!running.has('exclusive') && !(exclusive && running.size) && !running.has(key),
      '这个项目正在处理图片，请稍后再试。',409);
    activity.index = data.index;
    running.set(key,activity);
    operations.set(id,running);
    let studioImageData;
    let classificationInterruption;
    try {
      const {file,ctx} = await load(id);
      const {book,state,revision} = ctx;
      const target = state.slots.find(s=>s.index===data.index);
      if (target) onPosition?.(state.slots.indexOf(target)+1);
      const render = ['generate','prompt','optimize','confirm'].includes(op) && target && {index:target.index,revision:renderRevision(ctx,target)};
      check(!book.externalDirty && !book.pendingChanges,'请先在历史项目中读入并确认 Excel 修改。',409);
      const sameCategories = op==='setReferenceCategories' && Array.isArray(data.choices) &&
        data.choices.every(update=>update && update.previous===(state.refCategories[update.refId] || ''));
      check(data.revision===revision || sameCategories || (render && data.renderRevision===render.revision) ||
        (op==='setSlotRefs' && target && data.renderRevision===renderRevision(ctx,target)),stale,409);
      if (op==='setSlotRefs' && Array.isArray(data.refIds)) {
        for (const other of state.slots) {
          if (other.index!==data.index && other.selectedRefs.some(ref=>data.refIds.includes(ref)))
            check(data.revision===revision && !running.has('slot:'+other.index),'这张参考图正在其他图位使用。',409);
        }
      }
      if (op !== 'classify') updateActivity(activity,{phase:'working'});
      if (['archiveRef','archiveSlot'].includes(op)) {
        const deps = {cases};
        if (op==='archiveRef' && data.archived) deps.readReferenceImage = (await engine()).readReferenceImage;
        await archive(ctx, data, deps);
        return await present(ctx,cases);
      }
      check(!state.finished || op==='resume','请先恢复生图，再修改项目。');
      if (op === 'addSlot') {
        const index = state.nextCustomSlot++;
        const {category,title} = slotPreset(index);
        state.slots.push({index,category,title,categoryManual:false,selectedRefs:[],secondaryRefFocus:''});
      } else if (op === 'deleteSlot') {
        check(target && isCustomSlot(target.index),'只能删除通过「更多」新增的自由创作图位。');
        state.slots = state.slots.filter(slot=>slot.index !== target.index);
      } else if (op === 'classifyReferences' || op === 'classify') {
        classificationInterruption = await classifyReferences(ctx,data,activity);
      } else if (op === 'setReferenceCategory' || op === 'setReferenceCategories') {
        const updates = op==='setReferenceCategory'
          ? [{refId:data.refId, category:data.category}]
          : data.choices;
        await saveCategory(ctx, updates);
      } else if (op === 'slotCategory') {
        setSlotCategory(state,data.index,data.category);
      } else if (op === 'setPhotoRole') {
        const photos = photoNames(state);
        const name = photos.find(item => assetUrl(book, item) === data.url || item === data.name);
        check(name, '这张本品实拍已不存在。', 404);
        const role = typeof data.role === 'string' ? data.role : '';
        check(role === '' || photoRoles.includes(role), '本品实拍角色无效。');
        state.ownPhotoMeta ||= {};
        if (role !== resolvePhotoRole(name,state.ownPhotoMeta)) {
          if (role) state.ownPhotoMeta[name] = {role};
          else delete state.ownPhotoMeta[name];
          for (const slot of state.slots) {
            if (slot.previewFile !== slot.confirmedFile) slot.previewFile = '';
          }
        }
      } else if (op === 'setSlotRefs') {
        check(!isCustomSlot(data.index),'自由创作图位无需参考图。');
        const slot = state.slots.find(s => s.index === data.index);
        check(slot, '请选择有效图位。');
        if (data.refIds !== undefined) {
          check(Array.isArray(data.refIds) && data.refIds.length <= MAX_SLOT_REFERENCES && data.refIds.every(v => typeof v === 'string'),
            `每张图位最多选择 ${MAX_SLOT_REFERENCES} 张参考图。`);
          const refs = await availableRefs(ctx);
          const byId = new Map(refs.map(r => [r.id, r]));
          const uniqueIds = [...new Set(data.refIds)];
          for (const refId of uniqueIds) {
            const ref = byId.get(refId);
            check(ref, '包含不存在的参考图。');
          }
          // Each reference belongs to exactly one slot: steal it from any other slot that had it.
          for (const other of state.slots) {
            if (other.index === slot.index) continue;
            const kept = (other.selectedRefs || []).filter(id => !uniqueIds.includes(id));
            if (kept.length !== (other.selectedRefs || []).length) {
              other.selectedRefs = kept;
              if (kept.length <= 1) other.secondaryRefFocus = '';
              other.previewFile = '';
            }
          }
          if (slot.selectedRefs[1] !== uniqueIds[1] || uniqueIds.length < 2) slot.secondaryRefFocus = '';
          if (slot.selectedRefs.length !== uniqueIds.length || slot.selectedRefs.some((id,i) => id !== uniqueIds[i]))
            slot.previewFile = '';
          slot.selectedRefs = uniqueIds;
        }
        if (data.secondaryRefFocus !== undefined) {
          check(typeof data.secondaryRefFocus === 'string' && data.secondaryRefFocus.length <= 1000, '次图参考点过长或格式无效。');
          const focus = slot.selectedRefs.length > 1 ? data.secondaryRefFocus.trim() : '';
          if (slot.secondaryRefFocus !== focus) slot.previewFile = '';
          slot.secondaryRefFocus = focus;
        }
        if (data.ownPhotoUrls !== undefined) {
          check(Array.isArray(data.ownPhotoUrls), '本品实拍选择格式无效。');
          const photos = photoNames(state);
          const byUrl = new Map(photos.map(name => [assetUrl(book, name), name]));
          const selected = data.ownPhotoUrls.map(url => byUrl.get(url) || (photos.includes(url) ? url : ''));
          check(selected.every(Boolean),'包含已移除的本品实拍。');
          const next = [...new Set(selected)];
          if (JSON.stringify(slot.selectedOwnPhotos || []) !== JSON.stringify(next)) slot.previewFile = '';
          slot.selectedOwnPhotos = next;
        }
      } else if (op==='upload' || op==='deletePhoto') {
        let photos = [...photoNames(state)];
        state.ownPhotoMeta ||= {};
        if (op==='deletePhoto') {
          const index = photos.findIndex(name=>assetUrl(book,name)===data.url);
          check(index>=0,'这张本品实拍已不存在。',404);
          const [removed] = photos.splice(index,1);
          delete state.ownPhotoMeta[removed];
        } else {
          check(req.files?.length,'请选择本品实拍图。');
          if (data.mode!=='append') {
            photos = [];
            state.ownPhotoMeta = {};
          }
          studioImageData = {};
          for (const file of req.files) {
            const photo = await normalizePhoto(file.buffer);
            const name = 'product-'+randomUUID()+'.'+photo.extension;
            studioImageData[name] = photo.data.toString('base64');
            photos.push(name);
            const guessedRole = inferUploadRole(file.originalname);
            if (guessedRole) state.ownPhotoMeta[name] = {role:guessedRole};
          }
        }
        state.ownPhotos = photos;
        state.ownPhoto = photos[0];
        for (const slot of state.slots) {
          if (slot.selectedOwnPhotos) slot.selectedOwnPhotos = slot.selectedOwnPhotos.filter(name => photos.includes(name));
          if (slot.previewFile && slot.previewFile !== slot.confirmedFile) {
            slot.previewFile = '';
          }
        }
      } else if (op==='finish' || op==='resume') {
        check(op==='resume' || state.slots.some(slot=>slot.confirmedFile),'请先确认至少一张图片。');
        state.finished = op==='finish';
      } else {
        check(['prompt','optimize','generate','confirm'].includes(op),'生图操作无效。');
        const slot = op !== 'confirm' && data.category !== undefined ? setSlotCategory(state,data.index,data.category) :
          state.slots.find(s=>s.index===data.index);
        check(slot,'请选择有效图位。');
        if (op==='confirm') {
          check(slot.previewFile && slot.prompt && (data.prompt==null || data.prompt===slot.prompt), '请先更新预览。');
          slot.confirmedPrompt = slot.prompt;
          slot.confirmedFile = slot.previewFile;
          slot.confirmedTopic = slot.topic;
        } else {
          studioImageData = await withImageFiles(directory=>prepareSlot(ctx,directory,slot,data,op));
        }
      }
      updateActivity(activity,{phase:'saving',groupSize:0});
      let saved = await saveStudio(ctx,studioImageData,op==='prompt' && !isCustomSlot(data.index),render,op);
      if (saved.materialChanged) {
        const originalPrompt = book.imageStudio?.slots?.find(slot=>slot.index===data.index)?.prompt || '';
        const userPrompt = data.prompt && data.prompt!==originalPrompt ? data.prompt : '';
        for (let retry=0;saved.materialChanged;retry++) {
          check(retry<2,'本品资料持续更新，已保留提示词和逐图分析。请在资料确定后重新组合。',409);
          const fresh = context(saved.book);
          const slot = fresh.state.slots.find(slot=>slot.index===data.index);
          slot.topic = '';
          slot.evidence = '';
          try {
            await withImageFiles(directory=>prepareSlot(fresh,directory,slot,{...data,prompt:userPrompt},'prompt'));
          } catch (error) {
            fail(409,'已保留上一份反推稿和逐图分析。按最新资料重新组合时遇到问题：'+error.message);
          }
          saved = await saveStudio(fresh,undefined,true);
        }
      }
      if (classificationInterruption) throw classificationInterruption;
      return await present(context(saved.book),cases);
    } finally {
      running.delete(key);
      if (!running.size) operations.delete(id);
    }
  }
  const jobs = new Map();
  app.get(prefix+'/jobs/:job', (req,res)=>{
    const job = jobs.get(req.params.job);
    if (!job || job.project !== req.params.id) return res.sendStatus(404);
    res.set('Cache-Control','no-store').status(job.status).json(job.result);
  });
  app.post(prefix,async (req,res)=>{
    const id = randomUUID();
    const {action} = req.body || {};
    let position;
    const title = {generate:'生成图片',prompt:'生成提示词',optimize:'优化提示词',
      classify:'参考图分类',classifyReferences:'参考图分类'}[action];
    const execute = () => withModel(res.locals.modelChoice,()=>traces && title ? traces.run({
      project:req.params.id, job:id, label:()=> (position ? '第 '+position+' 张 · ' : '') + title
    },()=>apply(req,n=>{ position = n; })) : apply(req));
    if (!req.body?.background || !['generate','optimize','prompt','classify'].includes(req.body.action))
      return res.json(await execute());
    const job = {project:req.params.id,status:202,result:{job:id}};
    jobs.set(id,job);
    res.status(202).json(job.result);
    try {
      job.result = await execute();
      job.status = 200;
    } catch (error) {
      job.result = {error:error.message};
      job.status = error.status || 422;
    } finally {
      setTimeout(()=>jobs.delete(id),120000).unref();
    }
  });
  app.post(prefix+'/product-photo',(req,res,next)=>upload.array('photo')(req,res,error=>{
    if (error?.code==='LIMIT_UNEXPECTED_FILE')
      return res.status(422).json({error:'本品实拍须通过 photo 字段上传。'});
    if (error?.code==='LIMIT_FILE_SIZE') return res.status(422).json({error:'每张本品实拍最大为 12 MB。'});
    if (error) return next(error);
    if (!req.files?.length) return res.status(422).json({error:'请选择本品实拍图。'});
    return apply(req).then(value=>res.json(value)).catch(next);
  }));
  return id => operations.has(id);
}
