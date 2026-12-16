import { createHash } from 'node:crypto';
import { reviewStages, receiptIssues, hasMethod } from '../../../public/js/review-receipt.js';
import { caseSectionForStage, referencePoints, selectCases } from '../../../lib/case-library.js';
import { productIdentity } from '../../../lib/library-research.js';
import { archiveCompetitor, competitorReferences } from '../../../lib/competitor-archive.js';
import { reviewOwnListing } from '../../case-library/scripts/category-review.js';

const stageSheets = {title: '标题', points: '五点', description: '详细描述'};
const must = (ok, message) => { if (!ok) throw Object.assign(new Error(message), {status:422}); };
const lines = value => String(value || '').replaceAll('\r\n', '\n').split('\n').map(x => x.trim()).filter(Boolean);
const normalized = value => String(value || '').replaceAll('\r\n', '\n').trim();

export function writingCaseSelection(book, stage) {
  const inputs = (book.sheets.本品资料 || []).filter(row => row.confirmed !== false);
  return {...currentCategory(book), stage, price:book.project.price,
    functions:inputs.map(row=>String(row.value || '')),
    uses:inputs.filter(row=>/用途|场景|对象/u.test(row.field || '')).map(row=>String(row.value || ''))};
}

export async function readWritingCases(book, stage, cases) {
  const section = stage === 'points' ? 'bullets' : stage;
  const inputs = writingCaseSelection(book,section);
  const {cases:pool, methods = []} = await cases('list',currentCategory(book));
  const selected = selectCases(pool,inputs);
  const all = pool.filter(c => !Object.hasOwn(reviewStages,section) || caseSectionForStage(c,section).excerpt)
    .map(c => ({...c, points:referencePoints(c,section).filter(pt => pt.stages.includes(section))})).filter(c => c.points.length);
  return {cases:all, selectedIds:selected.map(c => c.id), revision:book.revision,
    methods:methods.filter(method => hasMethod(method) && (!section || method.stage === section))};
}

function latestListing(book, stage) {
  const entries = Object.entries(stageSheets).filter(([key]) => !stage || (key === 'points' ? 'bullets' : key) === stage);
  const current = Object.fromEntries(entries.map(([key,sheet]) => [key, (book.sheets[sheet] || []).find(r => r.id === 'current')]));
  if (!entries.every(([k]) => book.stages[k]?.status === 'confirmed' && current[k]?.text)) return null;
  const copies = {};
  for (const [key] of entries) {
    const {text} = current[key];
    if (key === 'points') copies.bullets = lines(text);
    else copies[key] = text;
  }
  return {id:entries.map(([k]) => (current[k].version || k) + '@' + book.stages[k].revision).join('/'),
    confirmed:true,...copies};
}

function currentCategory(book) {
  const {market, categoryId, categoryName, localName} = book.project;
  return {market:market.toLowerCase(), categoryId, categoryName, ...(localName ? {localName} : {})};
}

export async function readOwnArchive(book, cases) {
  const {cases:items} = await cases('ownArchive',currentCategory(book));
  const receipts = (book.sheets.案例引用 || []).filter(row=>row.kind === 'own').map(row=>row.caseId);
  const own = items.find(item=>[item.id,...(item.aliases || [])].some(id=>receipts.includes(id)) ||
    (book.projectUid && item.projectUid === book.projectUid) || item.projectId === book.id);
  const sections = {};
  for (const stage of Object.keys(reviewStages)) {
    const source = own?.sectionSources?.[stage] || own;
    if (own?.[stage]?.length && source?.kind === 'own' &&
        (source.projectUid ? source.projectUid === book.projectUid : source.projectId === book.id))
      sections[stage] = own[stage];
  }
  return {caseId:own?.id,sections};
}

export async function runCaseWorkflow(action, data, {book, save, cases, ask, onArchived}) {
  const current = currentCategory(book);
  async function libraryList() {
    const {cases:items, methods = []} = await cases('list', current);
    return {methods, cases:items.map(({id,productId,title,platform,kind}) => ({id,productId,title,platform,kind}))};
  }
  async function archivedSnapshot(record) {
    const saved = record.finalListing;
    if (saved && (!saved.id || [saved.id,...(saved.aliases || [])].includes(record.caseId)) &&
        (!saved.kind || saved.kind === 'own') && (!record.ownVersion || !saved.versionId || saved.versionId === record.ownVersion) &&
        (record.ownVersion || saved.versionId))
      return {...saved, id:saved.id || record.caseId, versionId:saved.versionId || record.ownVersion, kind:'own'};
    // Some old receipts have no snapshot. Only the exact archived version can recover it.
    const {cases:items} = await cases('list', current);
    const matching = items.map(item => {
      const source = record.stage && item.sectionSources?.[record.stage];
      return source ? {...item,...source} : item;
    }).find(item => item.kind === 'own' && item.versionId && item.versionId === record.ownVersion &&
      (!item.projectUid || !book.projectUid || item.projectUid === book.projectUid) &&
      (!item.projectId || item.projectId === book.id || (item.projectUid && item.projectUid === book.projectUid)) &&
      [item.id,...(item.aliases || [])].includes(record.caseId));
    must(matching, '找不到该次入库稿的快照，无法核对原文。');
    return matching;
  }

  async function syncMethod(row, snapshot, deferSave = false) {
    const {id,caseId,version,stage,changes,suggestions,gaps,historyStatus,url} = row;
    const method = {id,projectId:book.id,caseId,version,stage,changes,suggestions,gaps,historyStatus,url,
      archiveRevision:snapshot.projectRevision};
    const hasContent = hasMethod(row);
    if (hasContent && row.methodStored && !row.emptyMethodCleanup) return row;
    if (!hasContent && !row.methodStored && !row.emptyMethodCleanup) return row;
    await cases(hasContent ? 'methodUpsert' : 'methodPruneEmpty', {...current,method});
    const synced = {...row,methodStored:hasContent,emptyMethodCleanup:false};
    if (deferSave) return synced;
    const saved = await save({append:{本品复盘:[synced]}});
    must(!saved?.pendingChanges, '项目有待确认的修改，请确认后重试同步复盘记录。');
    return synced;
  }

  async function reviewReceipt(activeBook, record, targets) {
    const issues = receiptIssues(record, activeBook.sheets.本品复盘);
    const review = [];
    const pendingRows = [];
    let snapshot;
    try {
      snapshot = await archivedSnapshot(record);
    } catch (error) {
      for (const stage of targets) {
        issues.set(stage, reviewStages[stage] + '复盘失败：' + error.message);
      }
    }
    if (snapshot) {
      const stageResults = await Promise.all(targets.map(async stage => {
        issues.delete(stage);
        const label = reviewStages[stage];
        try {
          let dirty = false;
          const [row] = await reviewOwnListing({book:activeBook,snapshot,ask,requestedStage:stage,save:async()=>{dirty=true; return null;}});
          return {stage,label,row,dirty};
        } catch (error) {
          return {stage,label,error};
        }
      }));
      for (const {stage,label,row,dirty,error} of stageResults) {
        if (error) {
          issues.set(stage,label + '复盘失败：' + error.message);
          continue;
        }
        if (row.status === 'failed') {
          issues.set(stage,label + '复盘失败：' + row.error);
          review.push(row);
          if (dirty) pendingRows.push(row);
        } else {
          try {
            const synced = await syncMethod(row, snapshot, true);
            review.push(synced);
            if (dirty || synced !== row) pendingRows.push(synced);
          } catch (syncError) {
            issues.set(stage,label + '复盘结果写入品类库失败：' + syncError.message);
            review.push(row);
            if (dirty) pendingRows.push(row);
          }
        }
      }
    }
    if ((record.stage ? [record.stage] : Object.keys(reviewStages)).every(stage => targets.includes(stage))) issues.delete('own');
    const reviewFailures = [...issues.values()];
    const append = {};
    if (pendingRows.length) append.本品复盘 = pendingRows;
    if (JSON.stringify(record.reviewFailures || []) !== JSON.stringify(reviewFailures))
      append.案例引用 = [{...record,reviewFailures}];
    if (Object.keys(append).length) {
      const saved = await save({append});
      must(!saved?.pendingChanges, '保存复盘状态失败：项目条件有待确认。');
    }
    return {review,reviewFailures};
  }
  if (action === 'caseArchiveCompetitor') {
    const {book:saved,...result} = await archiveCompetitor({book,data,cases,save});
    return {...result, revision:saved?.revision};
  }
  if (action === 'caseReviewOwn') {
    must(!book.pendingChanges, '项目条件有待确认，确认后可继续复盘。');
    must(!data.stage || Object.hasOwn(reviewStages,data.stage), '请选择有效的复盘栏目。');
    const record = (book.sheets.案例引用 || []).find(row => row.id === data.recordId && row.kind === 'own' &&
      ['已入库','历史入库稿','已从品类库移除'].includes(row.status));
    must(record, '请选择本项目已入库的本品。');
    const allowed = record.stage ? [record.stage] : Object.keys(reviewStages);
    must(!data.stage || allowed.includes(data.stage), '该回执没有所选栏目的入库原文。');
    const issues = receiptIssues(record,book.sheets.本品复盘);
    const targets = data.stage ? [data.stage] : data.failedOnly ?
      [...new Set([...issues.keys()].flatMap(stage => stage === 'own' ? allowed : [stage]))] : allowed;
    const result = await reviewReceipt(book,record,targets);
    if (data.stage) {
      const label = reviewStages[data.stage];
      const failure = result.reviewFailures.find(message => message.startsWith(label + '复盘'));
      if (failure) throw Error(failure);
    }
    return result;
  }
  if (action === 'libraryList') return libraryList();
  if (action === 'caseRemove') {
    must(data.confirmed === true && normalized(data.id), '请确认要从当前品类库删除的商品。');
    const result = await cases('remove', {...current, id:data.id});
    const aliases = result.aliases || [data.id];
    const recordId = ['caseRemove',current.market,current.categoryId,data.id].join('/');
    const recorded = (book.sheets['案例引用'] || []).find(r => r.id === recordId);
    const inactive = (book.sheets.案例引用 || []).filter(row =>
      row.kind === 'own' && aliases.includes(row.caseId) && row.status === '已入库')
      .map(row => ({...row,status:'已从品类库移除'}));
    if (result.removed || !recorded || inactive.length) {
      const removedRows = competitorReferences(book).filter(entry => entry.reused &&
        [entry.id,entry.row.案例ID].some(id => aliases.includes(id) || id === data.id));
      await save({libraryStatuses:Object.fromEntries(removedRows.map(({row}) => [row.id,'待入库'])),
        append:{'案例引用':[...inactive,{id:recordId, status:'已从品类库移除', caseId:data.id, ...current,
        workbookPath:result.workbookPath || '', sheet:result.sheet || '', aliases, time:new Date().toISOString()}]}});
    }
    return {...await libraryList(), removed:result.removed, id:data.id};
  }
  if (action === 'cases') return readWritingCases(book,data.stage,cases);
  must(action === 'caseArchiveOwn', '案例库操作无效。');
  must(book.project.flow === 'complete', '请先完成第六步定稿。');
  must(data.confirmed === true, '请确认本品入库。');
  must(!book.externalDirty && !book.pendingChanges, '项目有尚未核对的外部修改，请刷新并确认。');
  must(Number.isSafeInteger(data.expectedRevision) && data.expectedRevision === book.revision,
    '项目版本已更新，请刷新并核对最新内容。');
  const stage = data.stage;
  must(stage == null || Object.hasOwn(reviewStages,stage), '请选择有效的入库栏目。');
  must(!data.operation || ['archive','remove'].includes(data.operation), '请选择入库或出库。');
  if (data.operation === 'remove') {
    must(Object.hasOwn(reviewStages,stage), '请选择具体出库栏目。');
    const inventory = await readOwnArchive(book,cases);
    const result = inventory.sections[stage] ? await cases('removeOwnSection', {...current, id:inventory.caseId,
      projectId:book.id,projectUid:book.projectUid,stage}) : {removed:false};
    const active = (book.sheets.案例引用 || []).filter(row=>row.kind === 'own' && row.status === '已入库' &&
      row.market === current.market && row.categoryId === current.categoryId &&
      [inventory.caseId,...(result.aliases || [])].includes(row.caseId) &&
      (row.stage ? row.stage === stage : (row.activeStages || Object.keys(reviewStages)).includes(stage)));
    if (active.length) await save({append:{案例引用:active.map(row=>{
      const remaining = row.stage ? [] : (row.activeStages || Object.keys(reviewStages)).filter(key=>key !== stage);
      return remaining.length ? {...row,activeStages:remaining} : {...row,status:'已从品类库移除'};
    })}});
    return {...result,operation:'remove'};
  }
  const copy = latestListing(book,stage);
  must(copy, stage ? '请先确认最新'+reviewStages[stage]+'。' : '请先确认最新标题、五点和详细描述。');
  must(data.url == null || typeof data.url === 'string', '请填写有效的商品链接。');
  const url = normalized(data.url);
  const productId = url ? productIdentity('mercadolibre',url).split(':').at(-1) : '';
  must(!url || productId, '无法从商品链接识别商品 ID。');

  const {price,currency} = book.project;
  const records = (book.sheets.案例引用 || []).filter(row => row.kind === 'own');
  const previousCaseId = records.findLast(row => row.caseId)?.caseId;
  const fingerprint = createHash('sha256').update(JSON.stringify([book.projectUid || book.id,current,copy,price,currency,url,...(stage ? [stage] : [])])).digest('hex');
  const versionId = copy.id + '/' + fingerprint.slice(0,24);
  const {case:snapshot,...result} = await cases('archiveOwn', {...current, ...copy, ...(stage && {stage}), kind:'own',platform:'mercadolibre',
    ownVersion:{...copy,id:versionId}, projectId:book.id,projectUid:book.projectUid,projectRevision:book.revision,previousCaseId,
    url,productId,price,priceType:'current',priceCurrency:currency,priceSource:'项目工作簿中确认的本品价格'});
  let archived = records.find(row => row.caseId === result.id && row.ownVersion === versionId && row.status === '已入库');
  let activeBook = book;
  if (!archived) {
    const id = 'own-archive-'+fingerprint;
    archived = {...records.find(row => row.id === id),id,kind:'own',status:'已入库',caseId:result.id,ownVersion:versionId,
      ...(stage && {stage}),copyVersion:copy.id,finalListing:snapshot,title:snapshot.title,productId:snapshot.productId,
      platform:snapshot.platform,...current,url:snapshot.url,price:snapshot.price,priceCurrency:snapshot.priceCurrency,
      priceStatus:snapshot.priceStatus,priceSource:snapshot.priceSource,workbookPath:result.workbookPath,sheet:result.sheet};
    const previous = records.filter(row => [result.id,...(snapshot.aliases || [])].includes(row.caseId) &&
      row.status === '已入库' && row.id !== archived.id && (!stage || !row.stage || row.stage === stage))
      .map(row => {
        const remaining = stage && !row.stage ? (row.activeStages || Object.keys(reviewStages)).filter(key => key !== stage) : [];
        return remaining.length ? {...row,activeStages:remaining} : {...row,status:'历史入库稿'};
      });
    const saved = await save({append:{案例引用:[...previous,archived]}});
    must(!saved?.pendingChanges, '本品已写入案例库，项目条件有待确认。确认后可重试同步。');
    activeBook = saved || book;
  }
  await onArchived?.(result);
  const review = await reviewReceipt(activeBook, archived, stage ? [stage] : Object.keys(reviewStages));
  if (review.reviewFailures.length) result.ownReviewMessage = review.reviewFailures.join('\n');
  return result;
}
