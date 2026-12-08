import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { listingFacts } from '../../../lib/listing-specifications.js';
import { askWorkbench } from '../../../lib/workbench-model.js';
import { isPriceDimension } from '../../../public/js/price-fields.js';
import { pendingSupplierReplies, supplementQuestions } from '../../../public/js/supplement-questions.js';
import { scooterWheelDimension } from './evidence-packets.js';

const trim = value => String(value ?? '').trim();
const normalize = value => trim(value).normalize('NFKC').replace(/[\s？?。]/gu,'').toLowerCase();
const rules = new URL('../references/supplier-shortlist.md',import.meta.url);

export function asksForTestConditions(field, question) {
  const text = field + ' ' + question;
  return /测试(?:距离|环境|方法|条件|光照)|测(?:量|试)时的(?:光照|环境)|(?:光照|照度|相距|距离|环境|工况|条件).{0,16}(?:测得|测出|测定)|(?:标称|标注|宣称).{0,25}(?:如何测|怎样测|怎么测)|(?:达到|达成|要达到).{0,10}标称|(?:索要|提供|出示|附上).{0,10}(?:检测|测试)报告/u.test(text);
}

export async function supplierShortlist(book, analysis, research, {ask=askWorkbench, candidates=[]}={}) {
  const batch = book.project.batch;
  const old = supplementQuestions(book);
  const drafts = pendingSupplierReplies(book);
  const keep = old.filter(q=>q.confirmed !== false || trim(q.value) || drafts[q.id]);
  const keepIds = new Set(keep.map(q=>q.id));
  const previousLinks = new Map((book.sheets['竞品分析'] || []).filter(r=>r.batch===batch && !r.superseded)
    .map(r=>[r.id,r.questionIds || [r.questionId]]));
  const comparisons = analysis.filter(r=>!r.superseded && !isPriceDimension(r.dimension) &&
    (r.peerQuote || r.reviewEvidence?.length || r.sceneEvidence?.length));
  const social = (research?.scenes || []).filter(s=>s.url && s.quote && s.scene);
  const known = listingFacts(book).filter(f=>!f.superseded && trim(f.value));
  const brief = {
    product:book.project.name, market:book.project.market,
    facts:known.map(({field,value,supplierQuestion})=>({field,value,supplierQuestion})),
    alreadyAnswered:keep.map(q=>q.supplierQuestion || q.field),
    comparisons:comparisons.map((r,i)=>({key:'C'+(i+1),dimension:r.dimension,scene:r.scene,need:r.need,
      ownValue:r.ownValue,peer:r.competitorValue,quote:r.peerQuote,buyer:r.reviewEvidence?.[0]?.quote})),
    social:social.map(({platform,sourceMarket,quote,scene},i)=>({key:'S'+(i+1),platform,sourceMarket,quote,scene})),
    candidateFields:[...new Set(candidates.map(q=>q.field))]
  };
  const selected = [];
  const links = new Map();
  if (comparisons.length || social.length) {
    const reply = await ask([await readFile(rules,'utf8'),JSON.stringify(brief)].join('\n'));
    if (!Array.isArray(reply?.questions)) throw Error('补充本品资料未返回问题列表。');
    const seen = new Set([...keep,...known].flatMap(q=>[normalize(q.field),normalize(q.supplierQuestion)]));
    for (const item of reply.questions) {
      const field = trim(item.field), question = trim(item.supplierQuestion), impact = trim(item.decisionImpact);
      const resolve = (keys, prefix, rows) => [...new Set(keys || [])].map(key=>{
        const index=Number(String(key).slice(1));
        if (key!==prefix+index || !Number.isInteger(index) || !rows[index-1]) throw Error('补充问题引用了不存在的场景编号。');
        return rows[index-1];
      });
      const peers = resolve(item.comparisonKeys,'C',comparisons), posts = resolve(item.socialKeys,'S',social);
      if (!field || !impact || !/\p{Script=Han}/u.test(question) || !/[？?]$/u.test(question) || !(peers.length || posts.length))
        throw Error('补充问题缺少问题、实际用途或来源。');
      if (asksForTestConditions(field,question) || scooterWheelDimension(book.project.name,'',field+question) ||
          seen.has(normalize(field)) || seen.has(normalize(question))) continue;
      seen.add(normalize(field)); seen.add(normalize(question));
      const prior = old.find(q=>!keepIds.has(q.id) && (normalize(q.field)===normalize(field) || normalize(q.supplierQuestion)===normalize(question)));
      const id = prior?.id || batch+'/question/'+createHash('sha256').update(normalize(field)).digest('hex').slice(0,24);
      const scene = peers[0]?.scene || posts[0]?.scene;
      const evidence = [...new Set([...peers.map(r=>[r.dimension,r.peerQuote || r.reviewEvidence?.[0]?.quote || r.sceneEvidence?.[0]?.quote,r.链接].filter(Boolean).join(' · ')),
        ...posts.map(p=>[p.platform,p.quote,p.url].join(' · '))])].join('\n');
      selected.push({id,batch,field,supplierQuestion:question,scene,need:peers[0]?.need || impact,decisionImpact:impact,
        evidence,supplementQuestion:true,confirmed:false,superseded:false});
      for (const peer of peers) links.set(peer.id,[...(links.get(peer.id) || []),id]);
    }
  }
  const byId = new Map([...keep,...selected].map(q=>[q.id,q]));
  const retired = old.filter(q=>!byId.has(q.id)).map(q=>({id:q.id,superseded:true}));
  const updated = analysis.map(r=>{
    const preserved = [...(r.questionIds || [r.questionId]),...(previousLinks.get(r.id) || [])].filter(id=>keepIds.has(id));
    const ids = [...new Set([...preserved,...(links.get(r.id) || [])])];
    if (!ids.length && !r.question && !r.questionId && !r.questionIds?.length) return r;
    return {...r,questionIds:ids,questionId:ids[0] || '',question:ids.filter(id=>!byId.get(id).value)
      .map(id=>byId.get(id).supplierQuestion || byId.get(id).field).join('\n')};
  });
  return {analysis:updated,selected,retired};
}
