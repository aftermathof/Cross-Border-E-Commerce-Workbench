import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { productIdentity } from '../../../lib/library-research.js';
import { excludedReviewIssue, reviewPassages } from './passages.js';
import { packBySize } from '../../competitor-analysis/scripts/evidence-packets.js';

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
  const groups=Array.from(byProduct.values()).flatMap(items=>{
    const sections=items.flatMap(r=>{
      const parts=reviewPassages(r.评论原文 || r.text).flatMap(part=>{
        const spans=[];
        for(let i=0;i<part.length;i+=2600) spans.push(part.slice(i,i+2700));
        return spans;
      });
      const packets=packBySize(parts,p=>p.length,3200);
      return (packets.length ? packets : [[]]).map(packet=>({...r,analysisText:packet.join('\n')}));
    });
    return packBySize(sections,r=>r.analysisText.length,8500,15);
  });
  const cached = new Map(checkpoints.filter(row=>row.batch===batch && row.source==='reviewAnalysis')
    .map(row=>[row.signature,row]));
  const batches=groups.map(group => {
    const refs=new Map(group.map((r,i)=>['R'+(i+1),r]));
    const input=[...refs].flatMap(([key,r])=>{
      return r.analysisText ? [{key,product:reviewProduct(r),text:r.analysisText,...(r.星级 && {stars:r.星级})}] : [];
    });
    const prompt='整理买家评论的具体主题。'+guide+
      (group.some(r=>r.采样规则==='低星优先') ? '\n这批样本优先采集低星评论，提及数只代表实采样本。' : '')+
      '\n只归纳影响选购的使用任务、具体表现、条件和正反体验，合并同义项。输出 JSON {themes:[{dimension,scene,theme,sentiment:"认可|顾虑|有条件",finding,boundary,quotes:[{key:"R1",quote:"仅与本主题有关的连续原文"}]}]}。没有有效主题返回空数组。输入评论正文和定位：'+
      JSON.stringify(input);
    const signature=createHash('sha256').update(JSON.stringify([prompt,[...refs.values()].map(r=>r.id)])).digest('hex');
    return {refs,prompt,signature,empty:!input.length,previous:cached.get(signature)};
  });
  return {byProduct,batches,reviewCount:reviews.length};
}

export async function analyzeReviews(source,batch,ask,{checkpoints=[],saveBatches,progress}={}) {
  const {byProduct,batches}=await planReviewBatches(source,batch,checkpoints);
  const themes=new Map();
  async function readGroup({refs,prompt,signature,previous,empty},index) {
    let result=previous ? {themes:previous.themes} : empty ? {themes:[]} : await ask(prompt, {tier:'fast'});
    ensure(Array.isArray(result?.themes),'返回数据缺少 themes。');
    const chineseTopics=reply=>Array.isArray(reply?.themes) && reply.themes.every(t=>
      /\p{Script=Han}/u.test(t?.finding) && (/\p{Script=Han}/u.test(t.theme) || /^[A-Z\d][A-Z\d +/.\-]{0,15}$/u.test(t.theme)));
    if (!chineseTopics(result)) {
      result=await ask('整理买家评论时，主题和结论必须用中文，原句照录。请重写本批。\n'+prompt, {tier:'fast'});
      ensure(chineseTopics(result),'主题及结论须用中文，引用保留买家原文。');
    }
    const topics=result.themes.flatMap(t=>{
      if ([t.theme,t.finding,t.dimension,t.scene,t.boundary].some(excludedReviewIssue)) return [];
      ensure(clean(t.theme) && clean(t.finding) && ['认可','顾虑','有条件'].includes(t.sentiment),'评论主题缺少主题、倾向或结论。');
      const citations=Array.isArray(t.quotes) ? t.quotes : (t.reviewKeys || []).map(key=>({key}));
      ensure(citations.length && citations.every(q=>refs.has(q?.key)),'评论主题缺少可追溯的原文。');
      const quotes=citations.flatMap(q=>{
        const r=refs.get(q.key), allowed=reviewPassages(r.analysisText);
        const quote=String(q.quote ?? (allowed.length===1 ? allowed[0] : '')).trim();
        return quote && allowed.some(part=>part.includes(quote)) && !excludedReviewIssue(quote) ? [{key:q.key,quote}] : [];
      });
      return quotes.length ? [{...t,quotes}] : [];
    });
    return {refs,topics,checkpoint:previous ? null : {
      id:batch+'/review-analysis/'+signature,kind:'page',source:'reviewAnalysis',batch,
      page:index+1,signature,themes:topics
    }};
  }
  const reviewConcurrency = 5;
  for (let start=0; start<batches.length; start+=reviewConcurrency) {
    const group=batches.slice(start,start+reviewConcurrency);
    await progress?.('正在并发整理买家评论，第 '+(start+1)+(group.length>1?'–'+(start+group.length):'')+' 批，共 '+batches.length+' 批');
    const results=await Promise.allSettled(group.map((item,i)=>readGroup(item,start+i)));
    const completed=results.filter(r=>r.status==='fulfilled').map(r=>r.value);
    const fresh=completed.map(r=>r.checkpoint).filter(Boolean);
    if (fresh.length) await saveBatches?.(fresh);
    const failed=results.find(r=>r.status==='rejected');
    if(failed) throw failed.reason;
    for (const {refs,topics} of completed) {
      for(const t of topics) {
        const cited=t.quotes.map(q=>refs.get(q.key)),first=cited[0],identity=reviewProduct(first);
        ensure(cited.every(r=>reviewProduct(r)===identity),'评论主题混入不同商品。');
        const dimension=clean(t.dimension) || t.theme,scene=clean(t.scene) || '评论未说明场景';
        const id=batch+'/review-theme/'+createHash('sha256').update(JSON.stringify([identity,key(dimension),key(scene),key(t.theme),t.sentiment])).digest('hex').slice(0,24);
        const theme=themes.get(id) || {id,kind:'reviewTheme',batch,dimension,scene,theme:t.theme,sentiment:t.sentiment,
          finding:t.finding,boundary:clean(t.boundary) || '买家个人体验，未提供独立测量',商品身份:identity,
          商品ID:first.商品ID,平台:first.平台,标题:first.标题,链接:first.链接,quotes:new Map()};
        for(const {key,quote} of t.quotes) {
          const r=refs.get(key);
          theme.quotes.set(JSON.stringify([r.id,quote]),{reviewId:r.id,quote,page:r.页码,source:r.证据位置 || r.链接 || ''});
        }
        themes.set(id,theme);
      }
    }
  }
  return [...themes.values()].map(({quotes,...row})=>{
    const total=new Set(byProduct.get(row.商品身份).map(r=>r.id)).size,passages=[...quotes.values()],example=passages[0];
    const ids=[...new Set(passages.map(p=>p.reviewId))];
    return {...row,sampleTotal:total,sampleCount:ids.length,reviewIds:ids,passages,
      excerpt:example.quote,excerptSource:example.source,
      evidence:passages.map(q=>[q.quote,q.page && '第 '+q.page+' 页',q.source].filter(Boolean).join(' · ')).join('\n')};
  });
}
