import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {checkpointResume} from './core/frontend-browser-checkpoint.mjs';

const copy=value=>JSON.parse(JSON.stringify(value));
export async function atomicJson(file,value) {
  await mkdir(path.dirname(file),{recursive:true});
  const temp=`${file}.${process.pid}.tmp`;
  await writeFile(temp,JSON.stringify(value,null,2),{mode:0o600});
  await rename(temp,file);
}
async function optionalJson(file) {
  try{return JSON.parse(await readFile(file,'utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function validatePayload(task,itemId,payload) {
  if(payload?.source!=='bluewhale-ui-response'||payload.schemaVersion!==2||!payload.runId||!payload.startedAt
    ||JSON.stringify(payload.requestedDates)!==JSON.stringify(task.dates)
    ||!Array.isArray(payload.results)||payload.results.length!==task.dates.length)
    throw new Error('商品结果的来源、采集身份或日期与当前任务不一致');
  const seen=new Set();
  for(const row of payload.results) {
    if(row.itemId!==itemId||!task.dates.includes(row.date)||seen.has(row.date))
      throw new Error('商品结果包含不同商品、重复日期或任务以外的日期');
    seen.add(row.date);
    if(row.ok===true) {
      if(!['sales','price','stock'].every(key=>typeof row[key]==='number'&&Number.isFinite(row[key])))
        throw new Error('完成记录缺少有效的销量、价格或库存');
      const h=row.evidence?.history;
      if(!h||h.endpoint!=='/web/items/findOne'||h.itemId!==itemId||h.metricDate!==row.date
        ||h.runId!==payload.runId||!h.capturedAt||!Number.isInteger(h.epoch)||h.epoch<1
        ||!['page-decoded','network-fetch','network-xhr'].includes(h.channel)
        ||![h.requestItemId,h.responseItemId,h.routeItemId].some(Boolean)
        ||[h.requestItemId,h.responseItemId,h.routeItemId].some(id=>id&&id!==itemId))
        throw new Error('完成记录缺少匹配的原始页面证据');
    } else if(!['HISTORY_DATE_MISSING','MISSING_HISTORY_FIELDS'].includes(row.error)) {
      throw new Error('未完成记录包含未知错误，不能作为缺数保存');
    }
    if(row.evidence?.sourceAbsence&&!sourceAbsent(row,payload))
      throw new Error('源站无数据的结论缺少匹配的完整原始历史证据');
  }
  for(const key of ['currentSnapshots','availableHistory'])
    if(payload[key]!==undefined&&(!Array.isArray(payload[key])||payload[key].some(row=>row.itemId!==itemId)))
      throw new Error('商品结果的附加数据包含不同商品');
}
function sourceAbsent(row,payload) {
  const proof=row.evidence?.sourceAbsence;
  const raw=proof?.rawHistoryDates;
  const dates=Array.isArray(raw)?raw.map(day=>String(day).replaceAll('-','')):null;
  return row.ok===false&&row.error==='HISTORY_DATE_MISSING'
    &&proof?.reason==='SOURCE_DATE_ABSENT'&&proof.itemId===row.itemId
    &&proof.complete===true&&proof.responseCode===0&&proof.requestedAt
    &&['data.history','data.product.history'].includes(proof.historyPath)
    &&dates&&proof.historyRowCount===raw.length&&dates.every(day=>/^\d{8}$/.test(day))
    &&!dates.includes(row.date)&&proof.runId&&proof.capturedAt&&proof.epoch>0
    &&['page-decoded','network-fetch','network-xhr'].includes(proof.channel)
    &&(!payload||proof.runId===payload.runId)
    &&[proof.requestItemId,proof.responseItemId,proof.routeItemId].some(Boolean)
    &&![proof.requestItemId,proof.responseItemId,proof.routeItemId].some(id=>id&&id!==row.itemId);
}
export async function openStore(task,batchDir) {
  const file=path.join(batchDir,'local-state.json');
  const signature=JSON.stringify({items:task.items,dates:task.dates,
    captureCurrentSnapshots:task.captureCurrentSnapshots,captureAvailableHistory:task.captureAvailableHistory});
  let saved=await optionalJson(file);
  if(saved&&(saved.signature!==signature||saved.taskId!==task.taskId))
    throw new Error('本地断点与输入参数不一致，请使用新的 batchId 或新的输出目录');
  if(!saved){saved={taskId:task.taskId,signature,items:{},identity:null};await atomicJson(file,saved);}
  for(const [id,p] of Object.entries(saved.items)) {
    if(!task.items.some(item=>item.itemId===id))throw new Error('本地断点包含不同任务的商品');
    validatePayload(task,id,p);
  }
  function isDone(p){return p&&p.results.every(row=>row.ok===true||sourceAbsent(row,p));}
  function aggregate(ids) {
    if(!saved.identity)return null;
    const values=ids.map(id=>saved.items[id]).filter(Boolean);
    const rows=values.flatMap(p=>p.results);
    const skippedItems=ids.flatMap(itemId=>{
      const dates=(saved.items[itemId]?.results||[]).filter(row=>row.ok!==true).map(row=>row.date);
      return dates.length?[{itemId,reason:'MISSING_HISTORY',dates}]:[];
    });
    return {source:'bluewhale-ui-response',schemaVersion:2,...saved.identity,
      capturedAt:new Date().toISOString(),items:task.items,itemCount:task.items.length,
      requestedDates:task.dates,dateCount:task.dates.length,resultCount:rows.length,results:copy(rows),
      complete:rows.length===task.items.length*task.dates.length&&rows.every(row=>row.ok===true),
      processingComplete:ids.length===task.items.length&&ids.every(id=>isDone(saved.items[id])),skippedItems,
      currentSnapshots:copy(values.flatMap(p=>p.currentSnapshots||[])),
      availableHistory:copy(values.flatMap(p=>p.availableHistory||[])),
      requiredFields:['sales','price','stock'],warnings:[]};
  }
  function getState() {
    const ids=task.items.map(item=>item.itemId);
    const completedItems=ids.filter(id=>isDone(saved.items[id]));
    const pendingItems=ids.filter(id=>!completedItems.includes(id));
    const state={ok:true,checkpointVersion:1,taskId:task.taskId,batchId:task.taskId,
      completedItems,pendingItems,savedCount:completedItems.length,total:ids.length,
      failedItems:pendingItems.filter(id=>saved.items[id]),payload:aggregate(completedItems)};
    checkpointResume(task,state);
    return copy(state);
  }
  return {
    getState,
    allPayload:()=>aggregate(task.items.map(item=>item.itemId)),
    async save(body) {
      const {itemId,payload}=body||{};
      if(body?.batchId!==task.taskId||body.taskId!==task.taskId||!task.items.some(i=>i.itemId===itemId))
        throw new Error('商品保存请求与当前任务不一致');
      validatePayload(task,itemId,payload);
      if(saved.identity&&(saved.identity.runId!==payload.runId||saved.identity.startedAt!==payload.startedAt))
        throw new Error('结果的采集身份与本地断点不一致');
      const previous=saved.items[itemId];
      if(isDone(previous))return getState();
      const value=copy(payload);
      if(previous) {
        value.results=value.results.map(row=>{
          const old=previous.results.find(p=>p.date===row.date);
          return old?.ok===true&&row.ok!==true?copy(old):row;
        });
        if(!value.currentSnapshots?.length)value.currentSnapshots=previous.currentSnapshots||[];
        if(!value.availableHistory?.length)value.availableHistory=previous.availableHistory||[];
      }
      const next={...saved,identity:saved.identity||{runId:payload.runId,startedAt:payload.startedAt},
        items:{...saved.items,[itemId]:value}};
      await atomicJson(file,next);saved=next;
      return getState();
    },
  };
}
