import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { currentOffer, priceBand } from '../../../lib/workbench-prices.js';
import { knownProduct, mercadoOfferUrl, productIdentity } from '../../../lib/library-research.js';
import { navigate } from '../../../lib/browser.js';
import { sites } from '../../../lib/mercado-page.js';
import { fileURLToPath } from 'node:url';
import { runWorkbookPython } from '../../../lib/project-workbook.js';
import { atomicJson } from '../vendor/bluewhale-offline/local-store.mjs';
import { readMercadoImages } from '../../product-highlights/scripts/mercado-gallery.js';
import { uniqueGalleryImages } from '../../../public/js/gallery-images.js';

const pause = ms => new Promise(done=>setTimeout(done,ms));
const digest = data => createHash('sha256').update(data).digest('hex');
const compact = text => String(text ?? '').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
const pathParts = value => String(value || '').split(/\s*(?:›|»|>|\/|→)\s*/).filter(Boolean);
const pathKey = text => pathParts(text).map(compact).join('/');
const field = (row, names) => {
  const keys = new Set(names.map(compact));
  return Object.entries(row).find(([key])=>keys.has(compact(key)))?.[1];
};

export function filterScope(project) {
  const site = project.market === 'br' ? 'MLB' : project.market === 'mx' ? 'MLM' : '';
  if (!site || !new RegExp('^'+site+'\\d+$').test(project.categoryId || '') || !(project.price > 0)) throw new Error('蓝鲸需要目标市场、末级类目 ID 和本地售价。');
  return { site, categoryId:project.categoryId, categoryPath:project.categoryPath || '', currency:site === 'MLB' ? 'BRL' : 'MXN',
    ...priceBand(project.price), minReviews:1, minSales:2 };
}

function amount(input, price=false) {
  if (typeof input === 'number') return input;
  let text = String(input ?? '').trim().replace(/^(?:R\$|MX\$|\$|MXN|BRL)\s*/i,'').replace(/\s/g,'');
  if (!text) return NaN;
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) text=text.replaceAll(',','');
  else if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(text)) text=text.replaceAll('.','').replace(',','.');
  else if (price && /^\d+,\d{1,2}$/.test(text)) text=text.replace(',','.');
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
}

class MissingExportField extends Error {
  constructor(reason, id) {
    super(reason);
    this.itemId=id;
  }
}

export function readCandidate(raw, scope) {
  const url = field(raw,['商品链接','链接','产品链接','商品URL','Item URL']) || '';
  const id = String(field(raw,['商品ID','产品ID','Item ID','商品编号','商品编码']) || url).match(/\b(ML[BM])-?(\d+)\b/i);
  if (!id) throw new MissingExportField('导出记录缺少可识别的商品 ID');
  if (id[1].toUpperCase() !== scope.site) throw new Error('原生导出出现不同市场的商品 ID。');
  const itemId = scope.site + id[2];
  const total = amount(field(raw,['总销量','累计销量','历史总销量','总销售量','累计销售量','Total sales']));
  const reviews = amount(field(raw,['评论数','评价数','评论数量','评价数量','Reviews']));
  const priceField=field(raw,['价格']);
  const price = amount(String(priceField ?? '').trim() ? priceField : field(raw,['折后价','售价','商品售价','商品价格','价格（本币）','售价（本币）','本地售价','Price',
    '售价('+scope.currency+')','价格('+scope.currency+')','售价（当地货币）']),true);
  const currency = field(raw,['币种','货币','Currency','货币单位']);
  if (currency && compact(currency) !== compact(scope.currency)) throw new Error(itemId+' 的导出币种与项目不同。');
  const missing=[];
  if (!Number.isInteger(reviews)) missing.push('评论数');
  if (!Number.isInteger(total)) missing.push('总销量');
  if (!Number.isFinite(price)) missing.push('当地售价');
  if (missing.length) throw new MissingExportField('导出记录缺少可核对的'+missing.join('、'),itemId);
  if (reviews < 1 || total < 2 || price < Math.floor(scope.minPrice) || price > Math.ceil(scope.maxPrice)) throw new Error(itemId+' 超出页面声明的筛选范围，已停止此页。');
  const category = field(raw,['类目ID','叶子类目ID','末级类目ID','Category ID']) || '';
  const leaf = field(raw,['类目','类目路径','商品类目','完整类目','完整类目路径','分类路径','Category path']) || '';
  if (!category && !leaf) throw new MissingExportField('导出记录缺少末级类目 ID 和完整路径',itemId);
  if (category && compact(category) !== compact(scope.categoryId)) throw new Error(itemId+' 的真实类目 ID 不符。');
  if (!category && (!leaf || !scope.categoryPath || pathKey(String(leaf).split(/\s*->\s*/).map(part=>part.match(/[（(]([^()（）]+)[）)]\s*$/u)?.[1] || part).join('›')) !== pathKey(scope.categoryPath))) throw new Error(itemId+' 无法核对真实末级类目，需原生导出的类目 ID 或完整类目路径。');
  const result = {id:'bluewhale:'+itemId, 商品ID:itemId, 平台:'蓝鲸', 数据性质:'蓝鲸参考', 销量来源:'蓝鲸参考', 站点:scope.site, 查询类目ID:scope.categoryId,
    真实类目ID:category, 真实类目路径:leaf, 标题:field(raw,['商品标题','商品名称','标题','产品名称','Title']) || '',
    链接:url, 蓝鲸同步售价:price, 币种:scope.currency, 总销量:total, 评论数:reviews,
    上架日期:field(raw,['上架日期','上架时间','刊登日期']) || '', 原始字段:raw};
  for (const days of [7,30,60,90]) {
    const value = field(raw,[days+'天销量','近'+days+'天销量',days+'日销量','近'+days+'日销量','销量(近'+days+'天)']);
    if (value !== undefined) result[days+'天销量']=value;
  }
  return result;
}

const url = 'https://xp.lingdongsz.com/#/allItems';
const searchButton = page => page.getByRole('button',{name:'查询',exact:true});
const idBox = page => page.getByPlaceholder('请输入商品ID，多个ID用英文逗号分隔',{exact:true});
const resultNote = page => page.locator('.vxe-toolbar .el-alert__title').first();

async function waitResults(page, action) {
  await action();
  await pause(3100);
  await page.locator('.el-loading-mask:visible').first().waitFor({state:'hidden',timeout:45000});
  return resultTotal(page);
}

async function resultTotal(page) {
  await resultNote(page).waitFor({state:'visible',timeout:30000});
  const note = await resultNote(page).innerText();
  const total = note.match(/结果数\s*[:：]\s*([\d,]+)\s*[,，]/);
  if (!total) throw new Error('蓝鲸当前只展示数量下限，无法确认完整覆盖：'+note);
  return Number(total[1].replaceAll(',',''));
}

async function prepare(page,scope,project) {
  await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
  const tree=page.locator('.categoryTree');
  const categoryInput = tree.getByPlaceholder('请输入当地语言/中文或类目ID',{exact:true});
  const state = await Promise.race([
    page.waitForURL(/#\/login\b/iu,{timeout:45000}).then(()=>'login'),
    categoryInput.waitFor({state:'visible',timeout:45000}).then(()=>'ready')
  ]);
  if (state==='login') {
    const restored=await page.waitForURL(u=>u.hostname==='xp.lingdongsz.com' && /^#\/(home|allItems)\b/u.test(u.hash),
      {timeout:15000}).then(()=>true,()=>false);
    if (!restored) throw new Error('蓝鲸选品要求登录。请在已打开的 Ego Lite 中登录后重试。');
    if (!page.url().includes('#/allItems')) await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
  }
  const site = page.locator('label.el-radio-button').filter({has:page.locator('input[value="'+scope.site+'"]')});
  await site.waitFor({state:'visible',timeout:45000});
  await page.getByRole('button',{name:'重置',exact:true}).filter({visible:true}).first().click();
  await pause(3100);
  await page.locator('.el-loading-mask:visible').first().waitFor({state:'hidden',timeout:45000});
  if (!await site.locator('input').isChecked()) {
    await site.click();
    await pause(3100);
    await page.locator('.el-loading-mask:visible').first().waitFor({state:'hidden',timeout:45000});
  }
  const leaf = tree.locator('.el-tree-node[data-key="'+scope.categoryId+'"] > .el-tree-node__content');
  const names=[project.localName,project.categoryName || pathParts(scope.categoryPath).at(-1)]
    .map(value=>String(value || '').trim()).filter(value=>value && !/^ML[A-Z](?:-?\d+)?$/iu.test(value));
  for (const query of [...new Set(names),scope.categoryId]) {
    await categoryInput.fill(query);
    try {
      await leaf.waitFor({state:'visible',timeout:query===scope.categoryId ? 12000 : 3500});
      break;
    } catch (error) {
      if (error.name!=='TimeoutError' || query===scope.categoryId) throw error;
    }
  }
  if (!await leaf.locator('input[type=checkbox]').isChecked()) await leaf.locator('label.el-checkbox').click();
  const ranges = [
    {name:'价格('+scope.currency+')',low:Math.floor(scope.minPrice),high:Math.ceil(scope.maxPrice)},
    {name:'总销量',low:2,high:''},{name:'总评论数',low:1,high:''}];
  const inputs = [];
  for (const r of ranges) {
    const loc=page.locator('.xpNumRangeField').filter({has:page.locator('.search-label').filter({hasText:r.name})});
    if (await loc.count()!==1) throw new Error('未找到蓝鲸目标币种/筛选：'+r.name);
    for (const [placeholder,value] of [['低',r.low],['高',r.high]]) {
      const box=loc.getByPlaceholder(placeholder,{exact:true});
      await box.fill(String(value));
      await box.press('Tab');
      inputs.push([box,String(value)]);
    }
  }
  const checked=async()=>{
    if (!await site.locator('input').isChecked() || !await leaf.locator('input').isChecked() ||
      !(await page.locator('.categoryTree button').filter({hasText:'已选(1)'}).isVisible())) throw new Error('蓝鲸查询未限定唯一目标市场和末级类目。');
    for (const [box,value] of inputs) if(await box.inputValue()!==value) throw new Error('蓝鲸未接受指定的筛选数值。');
  };
  let searched = false;
  return async () => {
    await checked();
    const ids = idBox(page);
    const filteredById = await ids.count() && await ids.inputValue();
    if (filteredById) {
      await ids.fill('');
      await ids.press('Tab');
    }
    const total = !searched || filteredById ? await waitResults(page,()=>searchButton(page).click()) : await resultTotal(page);
    searched = true;
    await checked();
    if (!total) return {size:0,total,ranges};
    // The toolbar updates first. Element Plus may temporarily hide the result pager.
    const totalPattern=new RegExp('^共(?:计)?\\s*'+String(total).split('').join(',?')+'\\s*条$');
    const pager=page.locator('.el-pagination').filter({has:page.locator('.el-pagination__total').filter({hasText:totalPattern})}).first();
    await pager.locator('.el-pagination__total').waitFor({state:'attached',timeout:20000});
    const size=await pager.locator('.el-pagination__sizes').first().evaluate(el=>{
      const text=[el.textContent,...[...el.querySelectorAll('input')].map(n=>n.value)].join(' ');
      return Number(text.match(/(\d+)\s*条/)?.[1]);
    });
    if (!size) throw new Error('蓝鲸分页未显示页容量，无法核对每页覆盖。');
    return {pager,size,total,ranges};
  };
}

async function readVisibleOffers(page, scope, expected, through=expected) {
  const body=page.locator('.vxe-table--body-wrapper.body--wrapper').first();
  await body.locator('tr.vxe-body--row').first().waitFor({state:'attached',timeout:20000});
  const byPosition=new Map();
  let idlePasses=0;
  while(idlePasses<18){
    const missing=Array.from({length:through},(_,i)=>i).find(i=>!byPosition.has(i));
    if(missing===undefined) break;
    // VXE recycles rows. The body table's top margin locates its first row
    // in the complete page, even when the same DOM nodes have new contents.
    const rendered=await body.evaluate((table,{currency,target,through})=>{
      const virtual=table.querySelector('table.vxe-table--body');
      const tr=virtual?.querySelector('tr.vxe-body--row');
      if(!tr || !tr.offsetHeight) return [];
      const height=tr.offsetHeight;
      const first=Math.round((parseFloat(virtual.style.marginTop)||0)/height);
      const rows=[...virtual.querySelectorAll('tr.vxe-body--row')];
      if(target<first || target>=first+rows.length){
        table.scrollTop=target*height;
        table.dispatchEvent(new Event('scroll'));
        return [];
      }
      return rows.slice(target-first,through-first).map((row,i)=>{
        const cells=[...row.querySelectorAll('td')];
        const link=cells.flatMap(c=>[...c.querySelectorAll('a[href]')]).find(a=>/https:\/\/[^/]*mercadoli(?:bre|vre)\.com\./i.test(a.href));
        const id=row.innerText.match(/商品ID\s*[:：]\s*(ML[BM]\d+)/)?.[1];
        const cell=cells.find(c=>c.innerText.includes('('+currency+')'));
        const price=Number(cell?.innerText.match(new RegExp('([\\d,.]+)\\s*\\('+currency+'\\)'))?.[1]?.replaceAll(',',''));
        const missing=[];
        if(!id) missing.push('商品 ID');
        if(!link) missing.push('官网链接');
        if(!Number.isFinite(price) || price<=0) missing.push(currency+' 报价');
        return {position:target+i,id,url:link?.href,title:link?.innerText,price,missing};
      });
    },{currency:scope.currency,target:missing,through});
    for(const row of rendered) if(row.position<through) byPosition.set(row.position,row);
    if(rendered.length) idlePasses=0;
    else { idlePasses++; await pause(450); }
  }
  const offers=Array.from({length:through},(_,i)=>byPosition.get(i));
  const ids=offers.map(row=>row?.id).filter(Boolean);
  if(through>expected || offers.some(row=>!row) || new Set(ids).size!==ids.length)
    throw new Error('蓝鲸虚拟列表无法核对当前批的行号和稳定 ID。');
  return offers;
}

export function matchExportedCandidates(raw, ids, scope, skipped) {
  const rows=[], seen=new Set();
  for(const record of raw){
    let row, id, reason;
    try { row=readCandidate(record,scope); id=row.商品ID; }
    catch(error) {
      if(!(error instanceof MissingExportField)) throw error;
      id=error.itemId;
      if(!id) continue;
      reason=error.message;
    }
    if(!ids.includes(id) || seen.has(id)) throw new Error('蓝鲸原生 XLSX 回读商品与已验证 ID 不一致。');
    seen.add(id);
    if(reason) skipped.set(id,reason);
    else if(!skipped.has(id)) rows.push(row);
  }
  for(const id of ids) if(!seen.has(id) && !skipped.has(id)) skipped.set(id,'原生导出缺少该商品的可识别记录');
  return rows;
}

async function exportSelected(page, ids, scope, tmp) {
  const skipped=new Map();
  if (!ids.length) return {rows:[],sha256:'',skipped};
  await idBox(page).fill(ids.join(','));
  await idBox(page).press('Tab');
  const total=await waitResults(page,()=>searchButton(page).click());
  if(total>ids.length) throw new Error('蓝鲸按同一报价 ID 再筛后的数量不符，未导出。');
  const observed=total ? await readVisibleOffers(page,scope,total) : [];
  for(const row of observed){
    if(!row.id) continue;
    if(!ids.includes(row.id)) throw new Error('蓝鲸待导出的商品与已核实的精确价格带不符。');
    if(row.missing.length) skipped.set(row.id,'导出前缺少'+row.missing.join('、'));
  }
  for(const id of ids) if(!observed.some(row=>row.id===id)) skipped.set(id,'导出前未找到该商品 ID');
  if(skipped.size===ids.length) return {rows:[],sha256:'',skipped};
  const button=page.getByTitle('导出当前页',{exact:true});
  const downloadPromise=page.waitForEvent('download',{timeout:60000});
  downloadPromise.catch(()=>{});
  await button.click();
  const noImages=page.getByRole('button',{name:'不显示',exact:true});
  await noImages.click({timeout:10000});
  const download=await downloadPromise, file=join(tmp,'page.xlsx');
  const exported=await download.path();
  try { await copyFile(exported,file); }
  catch(error) {
    // Chromium shares download routing between CDP clients on the same profile.
    // Another client may own the directory for this exact download event's GUID.
    const guid=basename(exported);
    if(error.code!=='ENOENT' || !/^[a-f0-9-]{36}$/i.test(guid)) throw error;
    let recovered=false;
    for(const dir of await readdir(tmpdir(),{withFileTypes:true})){
      if(!dir.isDirectory() || !/^playwright-artifacts-[a-z0-9]+$/i.test(dir.name)) continue;
      try { await copyFile(join(tmpdir(),dir.name,guid),file); recovered=true; break; }
      catch(err){if(err.code!=='ENOENT') throw err;}
    }
    if(!recovered) throw new Error('蓝鲸原生下载已触发，但未取得本次下载文件，可重试当前批。');
  }
  const raw=await runWorkbookPython(fileURLToPath(new URL('./read-export.py',import.meta.url)),[file]);
  const rows=matchExportedCandidates(raw,ids,scope,skipped);
  return {rows,sha256:digest(await readFile(file)),skipped};
}

export async function verifyBluePrice(detail,offer,market,scope) {
  const link=mercadoOfferUrl(offer.url,sites[market].domain);
  if (!link) throw Error('蓝鲸商品链接与市场不符：'+offer.id);
  const evidence={商品ID:offer.id,标题:offer.title,蓝鲸同步售价:offer.price,币种:scope.currency,链接:link,
    采集时间:new Date().toISOString()};
  try { await navigate(detail,link); }
  catch(error) {
    if (!/HTTP (404|410)\b/.test(error.message)) throw error;
    return {...evidence,状态:'待核实',原因:error.message};
  }
  const price=await currentOffer(detail,market);
  evidence.落地页=detail.url();
  if (!price)
    return {...evidence,状态:'待核实',原因:'官网未显示可读取的本币现价'};
  const inBand=price.value>=scope.minPrice && price.value<=scope.maxPrice;
  const gallery=await detail.evaluate(readMercadoImages);
  const [imageUrl]=uniqueGalleryImages(gallery.images,gallery.excluded);
  if (imageUrl) evidence.imageUrl=imageUrl;
  if (gallery.excluded.length) evidence.视频封面=gallery.excluded;
  return {...evidence,价格:price.value,价格依据:price.raw,所选规格:price.selectedVariants,报价ID:price.offerIds.length===1 ? price.offerIds[0] : '',状态:inBand?'入带':'排除'};
}

const preparedLists = new WeakMap();

export async function collectBlueWhalePage(first, project, cursor, pages) {
  const scope=filterScope(project);
  const signature=digest(JSON.stringify(scope)),runId=cursor?.runId || randomUUID();
  const pageNo=cursor?.page || 1, offset=cursor?.offset || 0;
  if(cursor && (cursor.signature!==signature || !Number.isSafeInteger(pageNo) || pageNo<1 || !Number.isSafeInteger(offset) || offset<0))
    throw new Error('蓝鲸续跑条件与当前项目不一致。');
  const page=await pages.getEgo(first,'bluewhale');
  const tmp=await mkdtemp(join(tmpdir(),'workbench-bluewhale-'));
  let detail;
  try{
    let prepared=preparedLists.get(page);
    if (!prepared || prepared.runId!==runId || prepared.signature!==signature || page.url()!==url) {
      prepared={runId,signature,query:await prepare(page,scope,project)};
      preparedLists.set(page,prepared);
    }
    const info=await prepared.query();
    if(cursor && (cursor.total!==info.total || cursor.size!==info.size)) throw new Error('蓝鲸结果数或页容量已变化，请重新开始此来源批次。');
    if(!info.total) return {rows:{},done:true,cursor:null,coverage:{scope,runId,total:0,ranges:info.ranges,url}};
    if(Number(await info.pager.locator('li.is-active.number').textContent())!==pageNo){
      const jump=info.pager.locator('.el-pagination__jump input');
      await jump.fill(String(pageNo));
      await waitResults(page,()=>jump.press('Enter'));
    }
    const active=Number(await info.pager.locator('li.is-active.number').textContent());
    if(active!==pageNo) throw new Error('蓝鲸未到达请求页码。');
    const pageLength=Math.min(info.size,info.total-(pageNo-1)*info.size);
    const batchSize=project.sampleBatchSize || 2;
    const offers=await readVisibleOffers(page,scope,pageLength,Math.min(pageLength,offset+batchSize));
    const keys=offers.map(row=>row.id || row.url || '无 ID 行 '+(row.position+1));
    const pageHash=digest(JSON.stringify(keys));
    if(offset && cursor.pageHash!==digest(JSON.stringify(keys.slice(0,offset)))) throw new Error('续跑时蓝鲸当前页顺序变化，需重新核对本批。');
    const batch=offers.slice(offset,offset+batchSize);
    if (!batch.length) throw new Error('蓝鲸页内断点超出实际行数。');
    const previousIds=new Set((project.bluewhaleProgress||[]).filter(p=>p.runId===runId).flatMap(p=>p.observedIds||[]));
    if(batch.some(item=>item.id && previousIds.has(item.id))) throw new Error('蓝鲸出现跨批重复 ID，已停止以免漏项。');
    const matches=new Map(), decisions=[];
    for(const offer of batch){
      if(offer.missing.length){
        decisions.push({商品ID:offer.id || '',页内行号:offer.position+1,状态:'已跳过',原因:'缺少'+offer.missing.join('、')});
        continue;
      }
      const key=productIdentity('bluewhale',null,offer.id);
      if(knownProduct(project.knownCaseIds,key)){
        decisions.push({商品ID:offer.id,商品身份:key,状态:'库内已记录',原因:'跳过官网核价和原生导出'});
        continue;
      }
      if(!detail) detail=await pages.getMercado(project.market);
      const evidence=await verifyBluePrice(detail,offer,project.market,scope);
      decisions.push(evidence);
      if(evidence.状态==='入带') matches.set(offer.id,evidence);
    }
    const {rows,sha256,skipped}=await exportSelected(page,[...matches.keys()],scope,tmp);
    for(const [id,reason] of skipped) Object.assign(matches.get(id),{状态:'已跳过',原因:reason});
    const accepted=[];
    for(const row of rows){
      const evidence=matches.get(row.商品ID);
      const title=String(row.标题 || evidence.标题 || '').trim();
      const units=amount(row['30天销量']);
      if(!title || !Number.isSafeInteger(units) || units<0){
        Object.assign(evidence,{状态:'已跳过',原因:!title?'缺少商品标题':'缺少可核对的近 30 天销量'});
        continue;
      }
      accepted.push(row);
      Object.assign(row,evidence,{标题:title,价格核对状态:'已核实',官网核实字段:evidence.报价ID===row.商品ID ? '当前成交价、币种、报价 ID' : '当前成交价、币种',证据位置:evidence.落地页,
        蓝鲸页面:url,蓝鲸页码:pageNo,导出SHA256:sha256});
    }
    const end=offset+batch.length,last=end===pageLength,done=last && pageNo*info.size>=info.total;
    const coverage={runId,page:pageNo,rowStart:offset+1,rowEnd:end,observedCount:batch.length,observedIds:batch.map(x=>x.id).filter(Boolean),total:info.total,
      size:info.size,scope,实际页面条件:info.ranges,核价记录:decisions,覆盖口径:'蓝鲸整数售价预筛；官网逐商品核实当前成交价。同步售价范围以外未查询。',sha256,url};
    const checkpoint=join(tmp,'checkpoint.json');
    await atomicJson(checkpoint,coverage);
    return {rows:{'蓝鲸候选':accepted},done,coverage:JSON.parse(await readFile(checkpoint,'utf8')),
      cursor:{runId,signature,page:last?pageNo+1:pageNo,offset:last?0:end,pageHash:last?'':pageHash,size:info.size,total:info.total}};
  } finally {
    if (/#\/login\b/iu.test(page.url())) await pages.leaveOpen('bluewhale');
    await rm(tmp,{recursive:true,force:true});
  }
}

