import { containsSellingAside, sellingCandidateChecked, sellingCopyText, sellingOptions, sellingConfirmationFacts, historicalSellingClaim } from '../../../public/js/selling-selection.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { listingFacts, userSpecifications, verifySpecifications } from '../../../lib/listing-specifications.js';
import { canUseInListing } from '../../keyword-research/scripts/terms.js';
import { isPriceDimension } from '../../../public/js/price-fields.js';
import { usableReviewThemes, usableComparisons } from '../../review-analysis/scripts/passages.js';
import { packBySize, factExcerpts, mapLimit, scooterWheelDimension } from '../../competitor-analysis/scripts/evidence-packets.js';
import { confirmedKeywordFacts } from '../../../public/js/keyword-number.js';
import { peerSections } from '../../competitor-analysis/scripts/listing-passages.js';
import { competitorReferences } from '../../../lib/competitor-archive.js';
export { sellingConfirmationFacts };

export function sellingProductFacts(book) {
  return [...listingFacts(book), ...confirmedKeywordFacts(book)];
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const key = (value) =>
  text(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '');
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 28);
const decisionStages = ['核心价值', '痛点', '场景', '规格', '信任'];
const evidenceTypes = ['材料', '工艺', '数据'];
const claimFields = ['point', 'feature', 'benefit', 'scenario', 'imageModule', 'painpoint', 'userQuestion'];
const proofDigest = row => digest([...claimFields.map(k => row[k]), row.proof, row.evidenceType, row.factIds]);
const editable = [
  'rank',
  'priority',
  'point',
  'feature',
  'benefit',
  'scenario',
  'buyer',
  'painpoint', 'userQuestion', 'needType', 'decisionStage', 'imageModule',
  'reason',
  'active',
  'status'
];
const links = (ids, byId) => (Array.isArray(ids) ? [...new Set(ids.filter((id) => byId.has(id)))] : []);
const modified = (row) => (row.baseline ? editable.filter((k) => row[k] !== row.baseline[k]) : []);
const bool = (value) => value === true || ['是', '入选', 'true', '1'].includes(String(value).toLowerCase());
const scopeRows = (book, name) =>
  (book.sheets[name] || []).filter((r) => r.batch === book.project.batch && !r.superseded);
const factIsKnown = (row) =>
  !row.superseded && row.confirmed !== false &&
  String(row.value ?? '').trim() &&
  !/^(?:不详|未知|不清楚|待核实|未确认|未提供|不适用)$/u.test(String(row.value).trim());
const completeMapping = row => ['痛点','痒点'].includes(row.needType) &&
  decisionStages.includes(row.decisionStage) && evidenceTypes.includes(row.evidenceType) &&
  ['painpoint','userQuestion','feature','imageModule','proof'].every(field => text(row[field]));

function splitProductInputs(rows) {
  const facts = [], questions = [];
  const questionLabel = /(?:用户|买家|客户|消费者|购前)(?:提问|问题)|Q\s*&\s*A/iu;
  for (const row of rows.filter(factIsKnown)) {
    if (questionLabel.test(row.field)) {
      questions.push(row);
      continue;
    }
    const specification = [];
    for (const line of String(row.value).split(/\r?\n/u)) {
      const label = line.match(/^\s*([^:：]{2,12})[:：]\s*(.+)$/u);
      if (label && questionLabel.test(label[1])) questions.push({...row, field:label[1], value:label[2]});
      else specification.push(line);
    }
    if (specification.join('\n').trim()) facts.push({...row, value:specification.join('\n')});
  }
  return { facts, questions };
}

function verifiedSellingCandidate(row) {
  return row.status === '可写' && row.factIds?.length && completeMapping(row) &&
    row.verifiedDigest === proofDigest(row);
}

async function auditSellingEvidence(rows,byFact,ask) {
  // Numeric specification validation cannot catch "数小时" with no digits.
  rows=rows.filter(row=>{
    if (!/(?:数|多|好几|多个|数个)小时/u.test([row.point,row.feature,row.benefit].join(' '))) return true;
    return row.factQuotes.some(({factId,quote})=>{
      const fact=byFact.get(factId);
      return /小时|钟头|小時|\b(?:horas?|hours?|hrs?)\b|\d\s*h\b|分钟|\bmin(?:utos?|utes?)?\b/iu
        .test([fact.field,fact.supplierQuestion,quote].join(' '));
    });
  });
  // Share a verdict only when every field seen by the reviewer is identical.
  const claimsByRow = rows.map(({point,feature,benefit,scenario,factQuotes})=>JSON.stringify({
    point,feature,benefit,scenario,
    proof:factQuotes.map(q=>({field:byFact.get(q.factId).field,question:byFact.get(q.factId).supplierQuestion,quote:q.quote}))
  }));
  const packets=packBySize([...new Set(claimsByRow)],claim=>claim.length+16,32000,48);
  const verified=await mapLimit(packets,2,async packet=>{
    const claims=packet.map((claim,i)=>({number:i+1,...JSON.parse(claim)}));
    const verdict=await ask('核验候选卖点与本品原文。只根据每项给出的本品引文及对应的供应商问题，逐项检查功能、使用条件和收益。仅有部件或接口名称不能推断额外模式、控制方式或防护效果，一项中有任一无据主张则整项不通过。语义等价或可直接得出的操作收益可通过；凭空增加的功能、比较、承诺、性能或不符工况的说法应剔除。同时检查该项是否提供确定功能、能直接完成的操作或对使用有价值的参数。声称随箱配备某件物品时，引文须能证明当前规格包含它，单凭兼容或另购说明不通过。仅描述壳色、解释型号、帮助核实规格或避免买错的条目不通过。行业标配的例行操作（如收纳时锁摆锤）不通过。只有抽象功能名、读后仍不知道最终能做成什么的条目也不通过。仅报容量而没有操作收益的卖点不通过。使用时长必须由本品原文直接支持，保留模式、单块或合计等条件。返回 {"supported":[通过项的整数序号]}，无可用项返回空数组。\n'+JSON.stringify(claims),'正在核验候选卖点的本品依据',{tier:'fast'});
    if (!Array.isArray(verdict?.supported) || verdict.supported.some(n=>!Number.isInteger(n) || n<1 || n>packet.length))
      throw Error('卖点核验未返回有效的条目编号，请重试。');
    return packet.filter((_,i)=>verdict.supported.includes(i+1));
  });
  const supported=new Set(verified.flat());
  return rows.filter((_,i)=>supported.has(claimsByRow[i]));
}

function currentManualProof(row,facts=[]) {
  return Array.isArray(row.factQuotes) && row.factQuotes.length>0 &&
    row.manualProofDigest===digest([row.point,row.factQuotes]) &&
    row.proof===row.factQuotes.map(q=>q.quote).join('\n') &&
    JSON.stringify(row.factIds)===JSON.stringify([...new Set(row.factQuotes.map(q=>q.factId))]) &&
    row.factQuotes.every(q=>q.quote && facts.some(f=>f.id===q.factId && factIsKnown(f) && String(f.value).includes(q.quote) &&
      (!q.supplierQuestion || f.supplierQuestion===q.supplierQuestion)));
}

export async function bindManualSellingEvidence(rows,sourceFacts,ask,market) {
  const {facts}=splitProductInputs([...sourceFacts,...sellingConfirmationFacts(rows)]);
  const pending=rows.filter(r=>r.manual && !r.retired && sellingCandidateChecked(r) && !currentManualProof(r,facts));
  if (!pending.length) return rows;
  const byFact=new Map(facts.map(f=>[f.id,f]));
  const compact=(await factExcerpts(facts,pending.map(r=>r.point).join('、'),ask,60000))
    .map(({id,field,supplierQuestion,value})=>({id,field,question:supplierQuestion,value}));
  const proposed=[];
  for(const group of packBySize(pending,r=>r.point.length,8000,20)) {
    if (!compact.length) break;
    const input={directions:group.map((r,i)=>({number:i+1,point:r.point})),facts:compact};
    const result=await ask('为用户另加的卖点匹配已经确认的本品原文。每个方向只选择实际能支持原意的引文。原句不足时返回空 quotes，不得用买家问题或竞品能力补足。输出 {"matches":[{"number":1,"quotes":[{"factId":"已提供的编号","quote":"连续原文"}]}]}。\n'+JSON.stringify(input),'正在匹配补充卖点的本品原文');
    if (!Array.isArray(result?.matches)) throw Error('补充卖点未返回原文匹配结果，请重试。');
    for(const [i,row] of group.entries()) {
      const matches=result.matches.filter(m=>m?.number===i+1);
      const refs=matches.length===1 && matches[0].quotes;
      if (!Array.isArray(refs) || !refs.length || refs.some(q=>!text(q?.quote) || /[？?]/u.test(q.quote) ||
        !compact.some(f=>f.id===q.factId && f.value.includes(q.quote)))) continue;
      const factQuotes=refs.map(({factId,quote})=>({factId,quote,...(byFact.get(factId).supplierQuestion && {supplierQuestion:byFact.get(factId).supplierQuestion})}));
      const factIds=[...new Set(factQuotes.map(q=>q.factId))];
      try { verifySpecifications({text:row.point},{facts,citedFactIds:factIds,market}); } catch { continue; }
      proposed.push({...row,feature:row.point,benefit:'',scenario:'',buyer:'',userQuestion:'',imageModule:'',
        proof:factQuotes.map(q=>q.quote).join('\n'),factIds,factQuotes,
        manualProofDigest:digest([row.point,factQuotes]),evidence:factQuotes.map(q=>evidenceLine({...byFact.get(q.factId),value:q.quote})).join('\n')});
    }
  }
  const accepted=await auditSellingEvidence(proposed,byFact,ask);
  const bound=new Map(accepted.map(r=>[r.id,r]));
  const missing=pending.filter(r=>!bound.has(r.id));
  if (missing.length) throw Error('以下补充卖点缺少已确认的本品依据：'+missing.map(r=>'「'+r.point+'」').join('、')+'。请取消这些条目，或回到第二步补充相应资料。');
  return rows.map(r=>bound.get(r.id) || r);
}

export function selectedSellingCandidates(rows,facts) {
  const ranked=sellingOptions(rows,facts).filter(row=>sellingCandidateChecked(row) &&
    (verifiedSellingCandidate(row) || historicalSellingClaim(row) || row.manual || row.legacyFactMatch))
    .sort((a,b)=>Number(a.rank)-Number(b.rank));
  const current=[...(facts || []),...sellingConfirmationFacts(rows)];
  return deduplicate(ranked.filter(row=>!row.manual || currentManualProof(row,current)));
}

export function confirmSellingCandidates(rows, candidateIds, additions, batch, facts) {
  const options = sellingOptions(rows,facts).filter(row=>row.manual || row.legacyFactMatch || historicalSellingClaim(row) || verifiedSellingCandidate(row));
  const eligible = new Map(options.map(row=>[row.id,row]));
  const requested = new Set(candidateIds ?? options.filter(sellingCandidateChecked).map(row=>row.id));
  const pointKey = value => text(value).normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
  const byPoint = new Map(options.filter(row => text(row.point)).map(row => [pointKey(row.point), row]));
  const selected = new Set(requested);
  const appended = [];
  let rank = rows.reduce((highest, row) => Math.max(highest, Number(row.rank) || 0), 0);
  for (const point of additions) {
    const normalized = pointKey(point);
    if (!normalized) continue;
    if (containsSellingAside(point)) throw Error('补充卖点请直接写产品功能或使用效果，去掉括号、核实和购前提醒。');
    let row = byPoint.get(normalized);
    if (!row) {
      row = {
        id: batch + '/selling/manual/' + digest(normalized), batch, version: randomUUID(),
        rank: ++rank, point: text(point), themeKey: text(point), manual: true,
        reason: '用户补充卖点', factIds: [], analysisIds: [], reviewIds: []
      };
      byPoint.set(normalized, row);
      appended.push(row);
    }
    selected.add(row.id);
  }
  return [...rows.map(row=>eligible.get(row.id) || {...row,retired:true}),...appended].map(row=>{
    const active=!row.retired && selected.has(row.id);
    return {...row,active,userSelected:active};
  });
}

function evidenceLine(row) {
  return [
    row.field,
    row.supplierQuestion,
    row.value,
    row.dimension,
    row.ownValue,
    row.competitorValue,
    row.sentiment,
    row.theme,
    row.finding,
    row.excerpt,
    row.kind==='comparison' ? [row.peerQuote,row.链接].filter(Boolean).join(' · ') :
      row.evidence || row.excerptSource || row.source || row.证据位置
  ]
    .filter((v) => v != null && v !== '')
    .join(' · ');
}

function deduplicate(rows) {
  const seenThemes = new Set(),
    seenBenefits = new Set(),
    seenPoints = new Set();
  return rows.filter((r) => {
    const theme = key(r.themeKey),
      benefit = key(r.benefit),
      point = key(r.point);
    if (seenThemes.has(theme) || (benefit && seenBenefits.has(benefit)) || seenPoints.has(point)) return false;
    seenThemes.add(theme);
    if (benefit) seenBenefits.add(benefit);
    seenPoints.add(point);
    return true;
  });
}

const coreFields = {themeKey:'主题', point:'卖点', reason:'取舍理由'};

async function completeProposals(proposals, inputs, ask) {
  const missing = proposals.flatMap((row,index) => {
    const fields = Object.keys(coreFields).filter(field => !text(row?.[field]));
    return fields.length ? [{number:index+1, fields, candidate:row}] : [];
  });
  if (!missing.length) return proposals;
  const prompt = [
    '补全候选卖点缺失字段。按 number 返回 JSON {"repairs":[{"number":1,"fields":{"reason":"取舍理由"}}]}。',
    '只补每条 fields 列出的字段，保留原候选的意思。themeKey 为稳定主题，point 为候选说法，point 应可独立展示，reason 为取舍理由。',
    '可从部件、场景或买家的动作写起，按该项内容选择句式，避免所有卖点都以“本品”开头。',
    '根据本批输入及原候选已有证据补全。只使用已有本品引文，不能编造参数、承诺或引用。',
    JSON.stringify({missing, facts:inputs.facts.filter(f=>missing.some(m=>m.candidate?.factIds?.includes(f.id)))})
  ].join('\n');
  const response = await ask(prompt, '正在补全候选卖点缺失字段', {tier:'fast'});
  const repairs = Array.isArray(response?.repairs) ? response.repairs : [];
  const completed = [...proposals];
  const issues = [];
  for (const {number, fields, candidate} of missing) {
    const matches = repairs.filter(item => item?.number === number);
    const patch = matches.length === 1 ? matches[0].fields : null;
    const absent = fields.filter(field => !text(patch?.[field]));
    if (absent.length) {
      issues.push('第 ' + number + ' 条缺少' + absent.map(field => coreFields[field]).join('、'));
      continue;
    }
    completed[number-1] = {...candidate, ...Object.fromEntries(fields.map(field => [field, text(patch[field])]))};
  }
  if (issues.length) throw Error('候选卖点自动补全后仍有缺项：' + issues.join('；') + '。请重新提取候选卖点。');
  return completed;
}

// Pack by product first so comparisons see the corresponding listing and reviews.
// Split only oversized products. A review cited by several comparisons travels once.
function sellingPackets(pages, inputs, analysis, budget) {
  const products=new Map();
  function add(product,field,value) {
    if (!products.has(product)) products.set(product,[]);
    products.get(product).push({field,value,size:JSON.stringify(value).length+1});
  }
  for (const page of pages) {
    const id=page.productId || page.sourceId;
    if (JSON.stringify(page).length<=budget) add(id,'peerPassages',page);
    else {
      const parts=page.excerpt.match(/[\s\S]{1,12000}/gu);
      parts.forEach((excerpt,i)=>add(id,'peerPassages',{...page,part:i+1,parts:parts.length,excerpt}));
    }
  }
  const owners=new Map(inputs.reviewThemes.map(t=>[t.id,t.product]));
  inputs.comparisons.forEach((row,i)=>{
    const product=analysis[i].productId || row.reviewThemeIds?.map(id=>owners.get(id)).find(Boolean);
    add(product,'comparisons',row);
  });
  for (const row of inputs.reviewThemes) add(row.product,'reviewThemes',row);
  const size=group=>group.reduce((sum,item)=>sum+item.size,0);
  const groups=[...products.values()].flatMap(group=>packBySize(group,item=>item.size,budget));
  const packets=packBySize(groups,size,budget);
  return (packets.length ? packets : [[]]).map(packet=>{
    const material={peerPassages:[],comparisons:[],reviewThemes:[]};
    for (const {field,value} of packet.flat()) material[field].push(value);
    return material;
  });
}

async function rankSellingPackets(rows, ask) {
  if (rows.length < 2) return rows;
  const candidates = rows.map(({themeKey, point, benefit, proof, reason, priority}, i) =>
    ({number:i+1, themeKey, point, benefit, proof, reason, priority}));
  const result = await ask('综合各批已核验的候选卖点。每个购买问题和实际收益相同的候选归到一组，组内把条件更清楚、本品依据更直接的一项放在首位。独立需求各自成组。按购买影响和证据强度排列各组，后批的新需求同样参与排序。每个输入编号都必须出现且仅出现一次。返回 {"groups":[[编号,同组编号],[编号]]}。\n'+JSON.stringify(candidates), '正在综合各批候选卖点', {tier:'fast'});
  const groups = result?.groups;
  const numbers = Array.isArray(groups) ? groups.flat() : [];
  if (numbers.length !== rows.length || new Set(numbers).size !== rows.length ||
      numbers.some(n => !Number.isInteger(n) || n < 1 || n > rows.length) ||
      groups.some(group => !Array.isArray(group) || !group.length)) {
    throw Error('跨批卖点排序未覆盖全部已核验的候选，请重试。');
  }
  return groups.map(([number]) => rows[number-1]);
}

export async function prepareSellingCandidates(book, ask, {force = false} = {}) {
  const batch = book.project.batch;
  const prior = scopeRows(book, '卖点提取');
  const { facts, questions } = splitProductInputs([...sellingProductFacts(book),...sellingConfirmationFacts(prior)]);
  const reviews = usableReviewThemes(scopeRows(book, '评论原文'));
  const analysis = usableComparisons(scopeRows(book, '竞品分析'),reviews).filter(r=>!isPriceDimension(r.dimension) &&
    !scooterWheelDimension(book.project.name,r.competitor,r.dimension));
  const keywords = book.stages?.keywords?.status === 'confirmed' ? scopeRows(book, '关键词')
    .filter(r => text(r.term) && r.active !== false && canUseInListing(r))
    .map(({id, term, layer, searchIntent}) => ({id, term, layer, searchIntent})) : [];
  const edits = prior.filter(r => !r.retired && modified(r).some(k => claimFields.includes(k)))
    .map(r => ({themeKey:r.themeKey, ...Object.fromEntries(modified(r).filter(k => claimFields.includes(k)).map(k => [k,r[k]]))}));
  const title = book.sheets.标题?.find((r) => r.id === 'current');
  if (!title?.text) throw Error('提取卖点前需要已确认的标题。');
  const research = book.project.socialSceneResearch;
  const socialScenes = research?.batch === batch && Array.isArray(research.scenes)
    ? research.scenes.filter(row => row && [row.platform,row.url,row.quote,row.scene].every(text))
      .map(({platform,url,quote,scene,audience})=>({platform,url,quote,scene,...(text(audience) && {audience})}))
    : [];
  const inputs = {
    product: book.project.name,
    market: book.project.market,
    title: { text: title.text },
    facts: facts.map(({id,field,supplierQuestion,value,source}) => ({id,field,supplierQuestion,value,source})),
    userSpecifications:userSpecifications(facts),
    customerQuestions: questions.map(({id,field,value}) => ({id,field,value})),
    ...(socialScenes.length && {socialScenes}),
    keywords,
    editedClaims: edits,
    comparisons: analysis.map((r) => ({
      id: r.id,
      dimension: r.dimension,
      ownFactId: r.ownFactId,
      ownValue: r.ownValue,
      competitorValue: r.competitorValue,
      scene: r.scene,
      need: r.need,
      finding: r.finding,
      impact: r.impact,
      boundary: r.boundary,
      peerQuote: r.peerQuote,
      reviewThemeIds: r.reviewThemeIds
    })),
    reviewThemes: reviews.map((r) => ({
      id: r.id,
      product: r.商品ID,
      dimension: r.dimension,
      scene: r.scene,
      theme: r.theme,
      sentiment: r.sentiment,
      finding: r.finding,
      sampleCount: r.sampleCount,
      sampleTotal: r.sampleTotal,
      excerpt: r.excerpt,
      boundary: r.boundary
    }))
  };
  const pages = peerSections(competitorReferences(book).map(({row}) => row), 'selling', book.project.market);
  const signature = digest(['selling-evidence-v6',batch, inputs, pages]);
  if (!force && book.project.sellingContext === signature) return null;
  const [mappingPrompt, template] = await Promise.all(
    ['../prompts/painpoint-mapping-prompt.md', '../templates/extraction.json'].map((f) =>
      readFile(new URL(f, import.meta.url), 'utf8')
    )
  );
  const retainedChoices=sellingOptions(prior,facts).filter(row=>row.manual || historicalSellingClaim(row));
  const retainedTopics=retainedChoices.map(row=>row.point);
  const proposals = [];
  let packetCount = 0;
  if (facts.length) {
    const compactFacts=await factExcerpts(inputs.facts,book.project.name+' · 保留使用结果、工作时长及工况、随附或另购原句及数量',ask,60000);
    const common={...inputs,facts:compactFacts,comparisons:[],reviewThemes:[],alreadyCovered:retainedTopics};
    const budget=Math.min(56000,Math.max(24000,150000-JSON.stringify(common).length));
    const packets=sellingPackets(pages,inputs,analysis,budget);
    packetCount=packets.length;
    const perPacketProposals=await mapLimit(packets,3,async packet=>{
      const material = {...common,...packet};
      const covered = new Set(retainedTopics);
      const localProposals = [];
      let more;
      do {
        const input={...material,alreadyCovered:[...covered]};
        const prompt=[mappingPrompt,template,JSON.stringify(input)].join('\n\n');
        let result=await ask(prompt);
        const chinese=result=>Array.isArray(result?.candidates) && result.candidates.every(r=>!r?.point ||
          (/\p{Script=Han}/u.test(r.point) || /^[A-Z\d][A-Z\d +/.\-]{0,15}$/u.test(r.point)) && (!r.benefit || /\p{Script=Han}/u.test(r.benefit)));
        if (Array.isArray(result?.candidates) && !chinese(result)) {
          result=await ask('请用简体中文填写候选卖点及收益，保留来源原句的语言与内容。\n'+prompt);
          if (!chinese(result)) throw Error('候选卖点及收益需要中文，来源引文保留原文。');
        }
        if (!Array.isArray(result?.candidates)) throw Error('卖点提取未返回候选列表，请重试。');
        const fresh=result.candidates.filter(r=>r && r.status!=='待核实' && !/[？?]$/u.test(text(r.point)) &&
          Array.isArray(r.factIds) && r.factIds.length && r.factIds.every(id=>{
            const quote=text(r.factQuotes?.find?.(entry=>entry.factId===id)?.quote) || text(r.proof);
            return quote && compactFacts.some(f=>f.id===id && f.value.includes(quote));
          }) && !input.alreadyCovered.some(t=>key(t)===key(r?.themeKey)) &&
          !scooterWheelDimension(book.project.name,'',[r.themeKey,r.feature,r.point,r.userQuestion].join(' ')));
        const completed=await completeProposals(fresh,material,ask);
        const previousSize=covered.size;
        for (const row of completed) covered.add(row.themeKey);
        localProposals.push(...completed);
        more=result.hasMore===true && covered.size>previousSize;
      } while(more);
      return localProposals;
    });
    // Only collapse exact copies here. Different quotes and conditions must
    // still compete on evidence quality after the independent review.
    const unique=new Map();
    for (const row of perPacketProposals.flat()) unique.set(JSON.stringify(row),row);
    proposals.push(...unique.values());
  }
  const byFact = new Map(facts.map((r) => [r.id, r])),
    byAnalysis = new Map(analysis.map((r) => [r.id, r])),
    byReview = new Map(reviews.map((r) => [r.id, r]));
  const keywordPool = new Map(keywords.map(r => [r.term.normalize('NFKC').toLowerCase(),r.term]));
  const byId = new Map(prior.map((r) => [r.id, r]));
  const manuallyDeleted = new Set(
    (book.sheets.版本记录 || [])
      .filter((r) => r.source === '外部 Excel' && r.after == null && r.reference?.startsWith('卖点提取:'))
      .map((r) => r.reference.slice('卖点提取:'.length))
      .filter((id) => !byId.has(id))
  );
  const version = randomUUID();
  const rows = proposals
    .map((raw, index) => {
      const factIds = links(raw.factIds, byFact),
        analysisIds = links(raw.analysisIds, byAnalysis),
        reviewIds = links(raw.reviewIds, byReview);
      const id = batch + '/selling/' + digest(key(raw.themeKey));
      const citedFacts = factIds.flatMap(id => {
        const fact = byFact.get(id);
        const entry = Array.isArray(raw.factQuotes) && raw.factQuotes.find(item => item?.factId === id);
        const quote = text(entry?.quote) || text(raw.proof);
        if (!quote || !String(fact.value).includes(quote) || /[?？]/u.test(quote) ||
            /^(?:高品质|品质卓越|专业级|更好|顶级|优质|高端|漂亮|耐用)[。！!]?$/u.test(quote)) return [];
        return [{...fact, value:quote}];
      });
      const proof = citedFacts.map(r => r.value).join('\n');
      const userQuestion = text(raw.userQuestion);
      const questionSource = questions.some(q => userQuestion && String(q.value).includes(userQuestion)) ? '用户提问原文' :
        reviewIds.some(id => userQuestion && String(byReview.get(id).excerpt || '').includes(userQuestion)) ? '评论原文' : '归纳问题';
      const matchingTerms = (Array.isArray(raw.keywords) ? raw.keywords : []).map(term =>
        keywordPool.get(text(term).normalize('NFKC').toLowerCase())).filter(Boolean);
      const mapping = {painpoint:text(raw.painpoint), userQuestion, questionSource, needType:text(raw.needType),
        decisionStage:text(raw.decisionStage), evidenceType:text(raw.evidenceType), proof,
        keywords:[...new Set(matchingTerms)].join('\n'), imageModule:text(raw.imageModule)};
      const evidence = [
        ...citedFacts.map(fact => '本品 · ' + evidenceLine(fact)),
        ...analysisIds.map((id) => '竞品 · ' + evidenceLine(byAnalysis.get(id))),
        ...reviewIds.map((id) => '评论 · ' + evidenceLine(byReview.get(id)))
      ].join('\n');
      if ([raw.point,raw.feature,raw.benefit].some(containsSellingAside)) return null;
      if (!proof || citedFacts.length!==new Set(raw.factIds).size || !completeMapping({...mapping,feature:raw.feature})) return null;
      try {
        verifySpecifications({text:[raw.point,raw.feature,raw.benefit,raw.scenario,raw.imageModule].join(' ')},
          {facts,citedFactIds:citedFacts.map(f=>f.id),market:String(book.project.market).toLowerCase()});
      } catch { return null; }
      return {
        id,
        batch,
        version,
        retired: false,
        themeKey: text(raw.themeKey),
        ...mapping,
        point: sellingCopyText(raw.point),
        feature: sellingCopyText(raw.feature),
        benefit: sellingCopyText(raw.benefit),
        scenario: text(raw.scenario),
        buyer: text(raw.buyer),
        priority: Math.max(1, Math.min(3, Math.round(Number(raw.priority) || 1))),
        status:'可写',
        reason:text(raw.reason),
        factQuotes:citedFacts.map(f=>({factId:f.id,quote:f.value,...(f.supplierQuestion && {supplierQuestion:f.supplierQuestion})})),
        evidence,
        factIds: citedFacts.map(fact => fact.id),
        analysisIds,
        reviewIds,
        rank: index + 1
      };
    })
    .filter((r) => r && !manuallyDeleted.has(r.id));
  rows.sort(
    (a, b) =>
      b.priority - a.priority ||
      Number(!!b.reviewIds.length) - Number(!!a.reviewIds.length) ||
      Number(!!b.analysisIds.length) - Number(!!a.analysisIds.length) ||
      a.rank - b.rank
  );
  const accepted=await auditSellingEvidence(rows,byFact,ask);
  const fresh=deduplicate(packetCount>1 ? await rankSellingPackets(accepted,ask) : accepted);
  let lastRank=prior.filter(row=>!row.retired).reduce((max,row)=>Math.max(max,Number(row.rank)||0),0);
  for (const row of fresh) {
    const old=byId.get(row.id);
    row.rank=(!old?.retired && Number(old?.rank)>0) ? Number(old.rank) : ++lastRank;
    row.active=true;
    row.verifiedDigest=proofDigest(row);
    row.baseline=Object.fromEntries(editable.map(k=>[k,row[k]]));
    if (!old || old.retired) continue;
    if (typeof old.userSelected==='boolean') {
      row.userSelected=old.userSelected;
      row.active=bool(old.active);
    }
    for (const field of modified(old).filter(k=>['rank','priority','active'].includes(k))) row[field]=old[field];
  }
  const current=deduplicate([...retainedChoices,...fresh.slice(0,20)]);
  const retained = new Set(current.map((r) => r.id));
  const retired = prior
    .filter((r) => !r.retired && !retained.has(r.id))
    .map((r) => ({ ...r, active: false, retired: true }));
  return { signature, rows: [...current, ...retired] };
}
