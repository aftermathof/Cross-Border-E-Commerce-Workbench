import { askWorkbench } from '../../../lib/workbench-model.js';
import { listingNumericPattern, sourceNumber } from '../../../lib/listing-numbers.js';
import { measurementUnit, measurementUnitPattern } from '../../../lib/listing-units.js';
import { createHash } from 'node:crypto';

const quantities = new RegExp('([−+±-]?)(' + listingNumericPattern + ')\\s*(' + measurementUnitPattern + ')?','giu');
const conditions = [
  /\b(?:ate|hasta|maxim[oa]s?|up to)\b|≤|<=/u,
  /\b(?:pelo menos|al menos|minim[oa]s?|at least)\b|≥|>=/u,
  /\b(?:aprox\w*|cerca de)\b/u,
  /\b(?:interna?s?|internos?|interior(?:es)?|indoor)\b/u,
  /\b(?:externa?s?|externos?|exterior(?:es)?|outdoor)\b/u,
  /\b(?:compativel|compatible|compativeis|compatibles)\b/u,
  /\b(?:recarregavel|recarregaveis|recargables?|rechargeable|recarga)\b/u
];
const folded = term => term.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();

function protectedMeaning(term,market) {
  const measures = Array.from(term.normalize('NFKC').matchAll(quantities), ([,sign,amount,unit])=>{
    const n=sourceNumber(amount,market);
    const u=unit && measurementUnit(unit);
    return [sign==='−' ? '-' : sign,n ?? amount,u?.symbol || unit || ''];
  });
  return JSON.stringify([measures,conditions.map(condition=>condition.test(folded(term)))]);
}

function contradictory(a,b) {
  const left=folded(a);
  const right=folded(b);
  const includes=/\b(?:com|con|inclui|incluye|acompanha|with)\s+(\p{L}+)/gu;
  const excludes=/\b(?:sem|sin|without)\s+(\p{L}+)/gu;
  const opposite=(first,second)=>[...first.matchAll(excludes)].some(neg=>
    [...second.matchAll(includes)].some(pos=>pos[1]===neg[1]));
  return opposite(left,right) || opposite(right,left);
}

// One review spans all source packets. The row number refers to an actual
// candidate and never authorizes a newly invented spelling or translation.
export async function keywordSynonymGroups(project, rows, ask=askWorkbench, newTerms) {
  const unique = [...new Map(rows.filter(r=>typeof r?.term==='string' && r.term.trim() && !r.superseded).map(r=>[r.term,r])).values()];
  const buckets = Map.groupBy(unique,row=>protectedMeaning(row.term,project.market));
  const pool = [...buckets.values()].filter(group=>group.length>1 && (!newTerms || group.some(row=>newTerms.has(row.term)))).flat();
  if (!pool.length) return [];
  const prompt = [
    '逐项核对本项目所有候选关键词的语义同义关系。相同购买意图且在该商品类别中双向等义才合并，包括当地人对同一商品的另一个叫法、词序或同一功能的改述。关联、常用搭配、广义和狭义、商品及配件不能合并。',
    ...(newTerms ? ['仅为本次新增词寻找同义表达。每组至少包含一个新增词，保留已有词之间的区分。新增词：'+JSON.stringify([...newTerms])] : []),
    '比较对象、用途、属性、否定、数量、规格、单位、上下限、认证等级、使用/适配条件、供电和充电、随附和兼容。任一点不同就保留。仅有关联、只是一段解释或不能确认同义的保留。不要依赖单个品类的词典，不用统一中文翻译来猜同义。',
    '输出 JSON {groups:[{keep:编号, aliases:[编号],reason:中文说明两种表达共同表示什么}]}。代表必须是已给的词，优先当地自然、确有当地原文支持的核心表达；同等时保留靠前的词。每个编号只能出现在一组，组中每两个词都须等义。无可合并的返回空数组。',
    JSON.stringify({market:project.market,product:project.name,category:project.localName,keywords:pool.map((r,index)=>({
      key:index+1,term:r.term,zh:r.zh,layer:r.layer,intent:r.searchIntent,origin:r.origin,fit:r.fit
    }))})
  ].join('\n');
  const reply=await ask(prompt, { tier: 'fast' });
  if (!Array.isArray(reply?.groups)) throw Error('关键词同义核对未返回分组，请重试。');
  const groups=[];
  const seen=new Set();
  for (const item of reply.groups) {
    if (!Array.isArray(item?.aliases) || !item.aliases.length || typeof item.reason!=='string' || !item.reason.trim()) continue;
    const ids=[item.keep,...new Set(item.aliases)];
    if (ids.some(i=>!Number.isInteger(i) || i<1 || !pool[i-1] || seen.has(i)) || new Set(ids).size!==ids.length) continue;
    const members=ids.map(i=>pool[i-1]);
    if (newTerms && (!members.some(row=>newTerms.has(row.term)) || members.filter(row=>!newTerms.has(row.term)).length > 1)) continue;
    if (new Set(members.map(r=>protectedMeaning(r.term,project.market))).size!==1) continue;
    if (members.some((a,index)=>members.slice(index+1).some(b=>contradictory(a.term,b.term)))) continue;
    // Don't replace an accepted, attested name with an uncertain or composed synonym.
    const priority = r=>(['待核实','不适用'].includes(r.fit) ? 0 : 4)+(r.layer==='核心' ? 2 : 0)+(r.origin==='市场原词' ? 1 : 0);
    const [keep,...aliases]=members.toSorted((a,b)=>priority(b)-priority(a));
    groups.push({keep:keep.term,aliases:aliases.map(r=>r.term),reason:item.reason.trim()});
    ids.forEach(i=>seen.add(i));
  }
  return groups;
}

export function applySynonymGroups(rows,groups) {
  const changes=new Map();
  for (const {keep,aliases,reason} of groups) {
    const kept=rows.find(row=>row.term===keep && !row.superseded);
    if (!kept) continue;
    const others=rows.filter(row=>!row.superseded && aliases.includes(row.term));
    const members=[kept,...others];
    const usable=members.filter(row=>!['待核实','不适用'].includes(row.fit));
    const preferences=usable.filter(row=>typeof row.userSelected==='boolean');
    const selected=preferences.length ? preferences.some(row=>row.userSelected) : usable.some(row=>row.active!==false);
    changes.set(kept,{...kept,active:selected && !['待核实','不适用'].includes(kept.fit),
      ...(preferences.length ? {userSelected:selected} : {}),synonymTerms:[...new Set([...(kept.synonymTerms || []),...aliases])]});
    for (const alias of others) changes.set(alias,{...alias,superseded:true,active:false,synonymOf:keep,synonymReason:reason});
  }
  return rows.map(row=>changes.get(row) || row);
}

export async function deduplicateKeywordChanges(project, existing, changes, ask, {force=false,newTerms}={}) {
  const byId=new Map(existing.map(row=>[row.id,row]));
  for (const row of changes) byId.set(row.id,{...byId.get(row.id),...row});
  const current=[...byId.values()].filter(row=>row.term && !row.superseded);
  const fingerprint = rows=>createHash('sha256').update(JSON.stringify([project.market,project.localName,
    rows.filter(r=>!r.superseded).map(r=>[r.term,r.zh,r.layer,r.searchIntent,r.fit,r.origin]).sort((a,b)=>a[0].localeCompare(b[0]))])).digest('hex');
  const before=fingerprint(current);
  if (!force && project.keywordSynonymReview===before) return {changes,key:before};
  const reviewed=applySynonymGroups(current,await keywordSynonymGroups(project,current,ask,newTerms));
  const result=new Map(changes.map(row=>[row.id,row]));
  reviewed.forEach((row,i)=>{if (row!==current[i]) result.set(row.id,row);});
  return {changes:[...result.values()],key:fingerprint(reviewed)};
}
