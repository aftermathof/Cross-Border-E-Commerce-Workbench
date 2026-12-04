import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { productIdentity } from '../../../lib/library-research.js';

const clean=v=>String(v??'').replace(/\s+/gu,' ').trim();
const key=v=>clean(v).normalize('NFKC').toLowerCase();
const ensure=(ok,msg)=>{if(!ok)throw Error('评论分析：'+msg);};
export function reviewProduct(row) {
  return row.商品身份 || productIdentity(/amazon/i.test(row.平台)?'amazon':'mercado',row.链接,row.商品ID || row.ASIN)
    || row.链接 || [row.平台,row.商品ID || row.id].join('/');
}

export async function planReviewBatches(source,batch,checkpoints) {
  const reviews=source.filter(r=>!r.kind && !r.superseded && clean(r.评论原文 || r.text));
  if (!reviews.length) return {byProduct:new Map(),batches:[],reviewCount:0};
  const guide=await readFile(new URL('../references/decision-guide.md',import.meta.url),'utf8');
  const byProduct=Map.groupBy(reviews,reviewProduct);
  const groups=Array.from(byProduct.values()).flatMap(items =>
    Array.from({length:Math.ceil(items.length/15)},(_,i)=>items.slice(i*15,i*15+15)));
  const cached = new Map(checkpoints.filter(row=>row.batch===batch && row.source==='reviewAnalysis')
    .map(row=>[row.signature,row]));
  const batches=groups.map(group => {
    const refs=new Map(group.map((r,i)=>['R'+(i+1),r]));
    const prompt='整理买家评论的具体主题。'+guide+
      (group.some(r=>r.采样规则==='低星优先') ? '\n这批样本优先采集低星评论，提及数只代表实采样本。' : '')+
      '\n本批只含同一商品；优先归纳影响购买决定的主题，合并同义反馈，每项结论用一句话。返回 JSON {themes:[{dimension,scene,theme,sentiment:"认可"或"顾虑"或"有条件",finding,boundary,reviewKeys:["R1"]}]}。输入评论正文和定位：'+
      JSON.stringify([...refs].map(([key,r])=>({key,product:reviewProduct(r),text:r.评论原文 || r.text,...(r.星级 && {stars:r.星级})})));
    const signature=createHash('sha256').update(prompt).digest('hex');
    return {refs,prompt,signature,previous:cached.get(signature)};
  });
  return {byProduct,batches,reviewCount:reviews.length};
}

export async function analyzeReviews(source,batch,ask,{checkpoints=[],saveBatches,progress}={}) {
  const {byProduct,batches}=await planReviewBatches(source,batch,checkpoints);
  const themes=new Map();
  async function readGroup({refs,prompt,signature,previous},index) {
    const result=previous ? {themes:previous.themes} : await ask(prompt);
    ensure(Array.isArray(result?.themes),'返回数据缺少 themes。');
    for (const t of result.themes) {
      ensure(clean(t.theme) && clean(t.finding) && ['认可','顾虑','有条件'].includes(t.sentiment)
        && Array.isArray(t.reviewKeys) && t.reviewKeys.length && t.reviewKeys.every(k=>refs.has(k)),'评论主题缺少可追溯的原文。');
    }
    return {refs,topics:result.themes,checkpoint:previous ? null : {
      id:batch+'/review-analysis/'+signature,kind:'page',source:'reviewAnalysis',batch,
      page:index+1,signature,themes:result.themes
    }};
  }
  for (let start=0; start<batches.length; start+=2) {
    const pair=batches.slice(start,start+2);
    await progress?.('正在整理买家评论，第 '+(start+1)+(pair.length>1?'–'+(start+2):'')+' 批，共 '+batches.length+' 批');
    const results=await Promise.allSettled(pair.map((group,i)=>readGroup(group,start+i)));
    const completed=results.filter(r=>r.status==='fulfilled').map(r=>r.value);
    const fresh=completed.map(r=>r.checkpoint).filter(Boolean);
    if (fresh.length) await saveBatches?.(fresh);
    const failed=results.find(r=>r.status==='rejected');
    if(failed) throw failed.reason;
    for (const {refs,topics} of completed) {
      for(const t of topics) {
        const cited=t.reviewKeys.map(k=>refs.get(k)),first=cited[0],identity=reviewProduct(first);
        ensure(cited.every(r=>reviewProduct(r)===identity),'评论主题混入不同商品。');
        const dimension=clean(t.dimension) || t.theme,scene=clean(t.scene) || '评论未说明场景';
        const id=batch+'/review-theme/'+createHash('sha256').update(JSON.stringify([identity,key(dimension),key(scene),key(t.theme),t.sentiment])).digest('hex').slice(0,24);
        const theme=themes.get(id) || {id,kind:'reviewTheme',batch,dimension,scene,theme:t.theme,sentiment:t.sentiment,
          finding:t.finding,boundary:clean(t.boundary) || '买家个人体验，未提供独立测量',商品身份:identity,
          商品ID:first.商品ID,平台:first.平台,标题:first.标题,链接:first.链接,quotes:new Map()};
        for(const r of cited) theme.quotes.set(r.id,{text:r.评论原文 || r.text,page:r.页码,source:r.证据位置 || r.链接});
        themes.set(id,theme);
      }
    }
  }
  return [...themes.values()].map(({quotes,...row})=>{
    const total=new Set(byProduct.get(row.商品身份).map(r=>r.id)).size,example=quotes.values().next().value;
    return {...row,sampleTotal:total,sampleCount:quotes.size,reviewIds:[...quotes.keys()],
      excerpt:example.text,excerptSource:example.source,
      evidence:[...quotes.values()].map(q=>[q.text,q.page && '第 '+q.page+' 页',q.source].filter(Boolean).join(' · ')).join('\n')};
  });
}
