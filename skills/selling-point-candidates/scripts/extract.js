import { sellingCandidateChecked } from '../../../public/js/selling-selection.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { listingFacts, userSpecifications, verifySpecifications } from '../../../lib/listing-specifications.js';
import { canUseInListing } from '../../keyword-research/scripts/terms.js';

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
  row.confirmed !== false &&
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
    row.verifiedDigest === proofDigest(row) && text(row.benefit);
}

export function competitorBulletExamples(rows) {
  return rows.flatMap(row => {
    const raw = row.页面要点;
    const bullets = (Array.isArray(raw) ? raw : text(raw).split(/\r?\n/u))
      .map(text).filter(Boolean).slice(0, 7).map(point => point.slice(0, 250));
    if (!bullets.length) return [];
    return [{ productId: row.商品ID || row.id, platform: row.平台, title: row.标题, url: row.链接, bullets }];
  });
}

// The affirmative answer is limited to the exact question the user selected.
function questionFor(row) {
  return row.questionForPoint === row.point && row.confirmationQuestion ? row.confirmationQuestion : row.point;
}

function confirmationClaim(row) {
  const match = /^([^？?。！!；;\n]*?)(是否|能否|可否)([^？?。！!；;\n]+)[？?]$/u.exec(text(questionFor(row)));
  if (!match || /如何|怎样|怎么|多少|哪些|什么|多久|多远|多长|是否|能否|可否|待核实|以及|并且/u.test(match[1]+match[3])) return '';
  return (match[1] || '本品') + (match[2] === '是否' ? '' : '可') + match[3];
}

export function sellingConfirmationFacts(rows) {
  return rows.filter(row => !row.retired && bool(row.active) && row.userSelected &&
    row.confirmedQuestion === questionFor(row) && confirmationClaim(row)).map(row => ({
      id:row.id, field:'用户勾选确认的卖点', value:confirmationClaim(row), confirmed:true, source:'第四步用户确认'
    }));
}

async function formatPendingQuestions(rows, ask) {
  const pending = rows.filter(row => row.status === '待核实' && !row.manual && !row.retired && !confirmationClaim(row));
  if (!pending.length) return;
  let remaining = pending;
  for (let attempt=0; remaining.length && attempt<2; attempt++) {
    const prompt = [
      '把以下待核实候选改写为用户能直接答是或否的单项能力、附件或资料问题。返回 {"questions":[{"number":1,"point":"本品是否……？"}]}。',
      '每项只问一件可观察的事。不问多少、哪些、如何，不补造数值或条件。只缺精确指标时可问说明书是否载明测试条件。按 number 对应，句末加问号。',
      JSON.stringify(remaining.map(({themeKey,point},i)=>({number:i+1,themeKey,point})))
    ].join('\n');
    const {questions} = await ask(prompt,'正在整理卖点的是非确认问题');
    remaining = remaining.filter((row,i)=>{
      const answers = Array.isArray(questions) ? questions.filter(q=>q?.number===i+1) : [];
      if (answers.length !== 1 || !confirmationClaim(answers[0])) return true;
      if (modified(row).includes('point')) {
        row.questionForPoint = row.point;
        row.confirmationQuestion = text(answers[0].point);
      } else {
        row.point = text(answers[0].point);
        if (row.baseline) row.baseline = {...row.baseline,point:row.point};
      }
      return false;
    });
  }
  if (remaining.length) throw Error('候选卖点需要一个明确的是非问题：'+remaining.map(row=>row.themeKey).join('、'));
}

export async function reviseSellingQuestions(prior, ask) {
  const rows = structuredClone(prior.filter(row=>!row.retired));
  await formatPendingQuestions(rows, ask);
  for (const row of rows) {
    if (row.status === '待核实') {
      row.active = row.userSelected === true && bool(row.active) && row.confirmedQuestion === questionFor(row);
      row.userSelected = row.active;
    } else row.active = sellingCandidateChecked(row);
    if (row.baseline) row.baseline.active = row.status === '可写';
  }
  return rows;
}

export function selectedSellingCandidates(rows) {
  const ranked = rows
    .filter(row => !row.retired && sellingCandidateChecked(row) && text(row.point) &&
      (verifiedSellingCandidate(row) || (row.userSelected === true &&
        (!confirmationClaim(row) || row.confirmedQuestion === questionFor(row)))))
    .sort((a, b) => Number(a.rank) - Number(b.rank));
  const claims = new Map(sellingConfirmationFacts(ranked).map(f => [f.id,f.value]));
  return deduplicate(ranked).map(row => {
    const claim = claims.get(row.id);
    if (claim) return {id:row.id,version:row.version,rank:row.rank,point:claim,feature:claim,proof:claim,
      factIds:[row.id],analysisIds:row.analysisIds,reviewIds:row.reviewIds};
    return verifiedSellingCandidate(row) ? row : {...row, matchConfirmedFacts:true};
  });
}

export function confirmSellingCandidates(rows, candidateIds, additions, batch) {
  const requested = new Set(candidateIds ?? selectedSellingCandidates(rows).map(row=>row.id));
  const pointKey = value => text(value).normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
  const byPoint = new Map(rows.filter(row => text(row.point)).map(row => [pointKey(row.point), row]));
  const selected = new Set(requested);
  const appended = [];
  let rank = rows.reduce((highest, row) => Math.max(highest, Number(row.rank) || 0), 0);
  for (const point of additions) {
    const normalized = pointKey(point);
    if (!normalized) continue;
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
  return [...rows, ...appended].map(row => {
    const active = Boolean(text(row.point) && selected.has(row.id));
    return { ...row, active, userSelected: active,
      confirmedQuestion:active && row.status === '待核实' && confirmationClaim(row) ? questionFor(row) : '' };
  });
}

function evidenceLine(row) {
  return [
    row.field,
    row.value,
    row.dimension,
    row.ownValue,
    row.competitorValue,
    row.sentiment,
    row.theme,
    row.finding,
    row.excerpt,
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

const coreFields = {themeKey:'主题', point:'卖点', benefit:'收益', reason:'取舍理由'};

async function completeProposals(proposals, inputs, ask) {
  const missing = proposals.flatMap((row,index) => {
    const fields = Object.keys(coreFields).filter(field => !text(row?.[field]));
    return fields.length ? [{number:index+1, fields, candidate:row}] : [];
  });
  if (!missing.length) return proposals;
  const prompt = [
    '补全候选卖点缺失字段。按 number 返回 JSON {"repairs":[{"number":1,"fields":{"reason":"取舍理由"}}]}。',
    '只补每条 fields 列出的字段，保留原候选的意思。themeKey 为稳定主题，point 为候选说法，benefit 为具体买家收益，reason 为取舍理由。',
    '根据本批输入及原候选已有证据补全。缺少证据的方向写清待核实条件和核实后的用途，不能编造参数、承诺或引用。',
    JSON.stringify({inputs, missing})
  ].join('\n');
  const response = await ask(prompt, '正在补全候选卖点缺失字段');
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

export async function prepareSellingCandidates(book, ask) {
  const batch = book.project.batch;
  const { facts, questions } = splitProductInputs(listingFacts(book));
  const analysis = scopeRows(book, '竞品分析');
  const reviews = scopeRows(book, '评论原文').filter((r) => r.kind === 'reviewTheme');
  const keywords = book.stages?.keywords?.status === 'confirmed' ? scopeRows(book, '关键词')
    .filter(r => text(r.term) && r.active !== false && canUseInListing(r))
    .map(({id, term, layer, searchIntent}) => ({id, term, layer, searchIntent})) : [];
  const prior = scopeRows(book, '卖点提取');
  const edits = prior.filter(r => !r.retired && bool(r.active) && modified(r).some(k => claimFields.includes(k)))
    .map(r => ({themeKey:r.themeKey, ...Object.fromEntries(modified(r).filter(k => claimFields.includes(k)).map(k => [k,r[k]]))}));
  const title = book.sheets.标题?.find((r) => r.id === 'current');
  if (!title?.text) throw Error('提取卖点前需要已确认的标题。');
  const inputs = {
    product: book.project.name,
    market: book.project.market,
    title: { text: title.text },
    facts: facts.map((r) => ({ id: r.id, field: r.field, value: r.value, evidence: r.evidence, source:r.source })),
    userSpecifications:userSpecifications(facts),
    customerQuestions: questions.map(({id,field,value}) => ({id,field,value})),
    keywords,
    editedClaims: edits,
    competitorExamples: competitorBulletExamples(scopeRows(book, '官网竞品')),
    comparisons: analysis.map((r) => ({
      id: r.id,
      dimension: r.dimension,
      ownFactId: r.ownFactId,
      ownValue: r.ownValue,
      competitorValue: r.competitorValue,
      scene: r.scene,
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
      source: r.excerptSource,
      boundary: r.boundary
    }))
  };
  const signature = digest(['selling-yes-no-v1',batch, inputs]);
  if (book.project.sellingContext === signature) return null;
  let sameLegacyInputs = book.project.sellingContext === digest(['painpoint-map-v3',batch, inputs]);
  // An older workbook keyed these same inputs by title revision as well.
  if (book.project.sellingContext) {
    const versions = new Set([title.version]);
    for (const event of book.sheets.版本记录 || []) if (event.reference === '标题:current') {
      for (const row of [event.before,event.after]) if (row?.text === title.text) versions.add(row.version);
    }
    for (const version of versions) {
      const legacy = {...inputs,title:{text:title.text,version}};
      if (book.project.sellingContext === digest(['painpoint-map-v2',batch,legacy])) sameLegacyInputs = true;
    }
  }
  if (sameLegacyInputs && prior.some(row=>!row.retired)) {
    return {signature,rows:await reviseSellingQuestions(prior,ask)};
  }
  const [guide, method, mappingPrompt, template] = await Promise.all(
    ['../SKILL.md', '../references/decision-guide.md', '../prompts/painpoint-mapping-prompt.md', '../templates/extraction.json'].map((f) =>
      readFile(new URL(f, import.meta.url), 'utf8')
    )
  );
  const prompt = [
    guide,
    method,
    mappingPrompt,
    '提取本批卖点候选；按以下 JSON 模板输出 candidates 数组，每项采用一个不同的买家收益。空数组表示现有证据不能形成候选。',
    template,
    JSON.stringify(inputs)
  ].join('\n\n');
  let proposals = [];
  if (facts.length || questions.length || analysis.length || reviews.length) {
    const result = await ask(prompt);
    if (!Array.isArray(result?.candidates)) throw Error('卖点提取未返回候选列表，请重试。');
    proposals = await completeProposals(result.candidates, inputs, ask);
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
      let status = raw.status === '待核实' ? '待核实' : '可写';
      let reason = text(raw.reason);
      const evidenceGap = !proof || !Array.isArray(raw.factIds) ||
        citedFacts.length !== new Set(raw.factIds).size;
      if (!completeMapping({...mapping,feature:raw.feature}) || evidenceGap) {
        status = '待核实';
        reason += evidenceGap ? ' 需补充对应本品材料、工艺或规格／实测数据原句。' :
          ' 需补全需求、购买问题、解决方案、证据类型、决策环节或图片模块。';
      }
      try {
        verifySpecifications(
          { text: [raw.point, raw.feature, raw.benefit, raw.scenario, raw.imageModule].join(' '), zh: '' },
          { facts, citedFactIds:citedFacts.map(f=>f.id), market: String(book.project.market).toLowerCase() }
        );
      } catch (e) {
        status = '待核实';
        reason += ' ' + e.message;
      }
      return {
        id,
        batch,
        version,
        retired: false,
        themeKey: text(raw.themeKey),
        ...mapping,
        point: text(raw.point),
        feature: text(raw.feature),
        benefit: text(raw.benefit),
        scenario: text(raw.scenario),
        buyer: text(raw.buyer),
        priority: Math.max(1, Math.min(3, Math.round(Number(raw.priority) || 1))),
        status,
        reason,
        evidence: evidence || '缺少可追溯的本品资料',
        factIds: citedFacts.map(fact => fact.id),
        analysisIds,
        reviewIds,
        rank: index + 1
      };
    })
    .filter((r) => !manuallyDeleted.has(r.id));
  rows.sort(
    (a, b) =>
      Number(b.status === '可写') - Number(a.status === '可写') ||
      b.priority - a.priority ||
      Number(!!b.reviewIds.length) - Number(!!a.reviewIds.length) ||
      Number(!!b.analysisIds.length) - Number(!!a.analysisIds.length) ||
      a.rank - b.rank
  );
  const fresh = deduplicate(rows);
  for (const [index, row] of fresh.entries()) {
    row.rank = index + 1;
    row.active = row.status === '可写';
    row.verifiedDigest = row.status === '可写' ? proofDigest(row) : '';
    row.baseline = Object.fromEntries(editable.map((k) => [k, row[k]]));
    const old = byId.get(row.id);
    if (typeof old?.userSelected === 'boolean' && !old.retired && old.point === row.point && old.status === row.status) {
      row.userSelected = old.userSelected;
      row.active = bool(old.active);
    }
    if (old && !old.retired) for (const field of modified(old)) {
      if (claimFields.includes(field)) row.baseline[field] = old.baseline[field];
      row[field] = old[field];
      if (field === 'userQuestion') row.questionSource = '用户编辑';
    }
    if (!completeMapping(row) || row.verifiedDigest !== proofDigest(row) || row.baseline.status !== '可写') {
      row.status = '待核实';
      row.active = old?.userSelected === true && bool(old.active);
      row.verifiedDigest = '';
    }
  }
  // An edited theme may have been rephrased by a subsequent extraction. Keep the user's wording for review.
  const freshIds = new Set(fresh.map((r) => r.id));
  const manual = prior.filter(row => !row.retired && row.manual === true);
  const carried = prior
    .filter((r) => !r.retired && !r.manual && !freshIds.has(r.id) && modified(r).length)
    .map((r) => ({
      ...r,
      version,
      status: '待核实',
      verifiedDigest: '',
      active: false,
      reason: '来源已更新，请核对该手改候选的证据。'
    }));
  const current = deduplicate([
    ...manual,
    ...deduplicate([
      ...carried,
      ...fresh.filter((r) => modified(byId.get(r.id) || {}).length),
      ...fresh
    ]).slice(0, 20)
  ]);
  await formatPendingQuestions(current, ask);
  for (const row of current.filter(r=>r.status === '待核实' && !r.manual)) {
    const old = byId.get(row.id);
    row.active = Boolean(old?.userSelected && bool(old.active) && old.confirmedQuestion === questionFor(row));
    row.userSelected = row.active;
    row.confirmedQuestion = row.active ? questionFor(row) : '';
  }
  const retained = new Set(current.map((r) => r.id));
  const retired = prior
    .filter((r) => !r.retired && !retained.has(r.id))
    .map((r) => ({ ...r, active: false, retired: true }));
  return { signature, rows: [...current, ...retired] };
}
