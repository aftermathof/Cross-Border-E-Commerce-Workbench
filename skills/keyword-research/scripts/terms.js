import { evidenceLocale, listingNumberGuide, sourceNumber, validateListingNumbers } from '../../../lib/listing-numbers.js';
import { factExcerpts, mapLimit, packBySize } from '../../competitor-analysis/scripts/evidence-packets.js';
import { reviewPassages } from '../../review-analysis/scripts/passages.js';
import { keywordRepresentatives, reviewedKeyword, canUseInListing } from '../../../public/js/keyword-number.js';
import { isMarketingModifier, normalizeMarketingKeyword } from '../../../public/js/keyword-marketing.js';
import { identifierTerms, keywordHasIdentifier } from '../../../public/js/listing-identifiers.js';
import { keywordSynonymGroups, applySynonymGroups } from './synonyms.js';
import { sites } from '../../../lib/mercado-page.js';
import { isAmazonListing } from '../../../public/js/listing-translation.js';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { verifySpecifications } from '../../five-point-writing/scripts/validate.js';
import { checkModifier, reviewModifiers } from './modifier-evidence.js';

const categories = ['品类主体','品牌型号','材质','规格属性','功能技术','用途场景','需求痛点','其他'];
const fitValues = ['可采用','待核实','不适用'];
const layers = ['核心','功能','场景','属性','问题','同义词','补充词'];
const norm = value => String(value || '').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/gu,' ');
const hasText = value => typeof value === 'string' && value.trim().length > 0;
function sourceMarket(row) {
  const code = value => ({mlb:'br', mlm:'mx'})[value] || value;
  const itemSite = norm(row.商品ID || row.productId).match(/^(ml[mb])-?\d+$/u)?.[1];
  const markets = new Set([norm(row.站点), itemSite].filter(Boolean).map(code));
  for (const value of [row.证据位置, row.链接, row.url]) {
    let host;
    try { host = new URL(value).hostname.toLowerCase().replace(/\.$/u, ''); }
    catch { continue; }
    const market = Object.keys(sites).find(m => host === sites[m].domain || host.endsWith('.' + sites[m].domain));
    if (market) markets.add(market);
    else if (host === 'amazon.com' || host.endsWith('.amazon.com')) markets.add('us');
  }
  return markets.size === 1 ? [...markets][0] : undefined;
}
export {canUseInListing, verifiedTitleKeywordFacts} from '../../../public/js/keyword-number.js';

export function keywordExtractionChanges(existing, fresh, input, batch, keepMissing, {resetSelection=false}={}) {
  fresh = fresh.filter(row=>!keywordHasIdentifier(row,input.identifiers)).map(normalizeMarketingKeyword);
  const forms = keywordRepresentatives([...existing,...fresh].map(row=>row.term),input.market);
  const incoming = new Map(fresh.map(row=>[forms.get(row.term),row]));
  const matched = new Set();
  const changes = [];
  for (const prior of existing) {
    if (keywordHasIdentifier(prior,input.identifiers)) {
      changes.push({id:prior.id,superseded:true,active:false,userSelected:false});
      continue;
    }
    const form = forms.get(prior.term);
    if (matched.has(form)) {
      changes.push({id:prior.id,superseded:true});
      continue;
    }
    let updated = incoming.get(form);
    if (!updated) {
      if (!keepMissing) changes.push({id:prior.id,superseded:true});
      else {
        const checked = storedKeywordFit(prior,input);
        if (checked !== prior) changes.push({...checked,active:canUseInListing(checked) && checked.active!==false});
      }
      continue;
    }
    if (prior.userVerification) {
      const sameClaim = prior.userVerification.term === updated.term && prior.userVerification.zh === updated.zh;
      updated = reviewedKeyword({...updated,userVerification:sameClaim && updated.fit !== '不适用' ? prior.userVerification : null});
    }
    incoming.delete(form);
    matched.add(form);
    const priorChoice=normalizeMarketingKeyword(prior);
    const preference = resetSelection ? null : canUseInListing(priorChoice) ? (priorChoice.active ?? priorChoice.userSelected) : priorChoice.userSelected;
    // Workbook updates merge fields. Remove evidence for an older formulation before saving the new one.
    const cleared = Object.fromEntries(['anchor','factIds','modifierReview'].filter(k=>k in prior && !(k in updated)).map(k=>[k,null]));
    changes.push({...cleared,...updated,id:prior.id,batch,
      ...(resetSelection ? {userSelected:null} : typeof preference==='boolean' ? {userSelected:preference} : {}),
      active:canUseInListing(updated) && preference!==false});
  }
  for (const row of incoming.values()) changes.push({...row,id:randomUUID(),batch});
  return changes;
}

const format = '输出 JSON {terms:[{term,zh,intent,intentSecondary,fit,reason,layer,searchIntent,origin,sourceKeys:[],anchor,factKeys:[]}]}。'
  + 'layer 选其一：'+layers.join('、')+'。searchIntent 用具体句子说明买家想找、比较或解决什么。所有可采用的词都供标题选用。'
  + 'intent 从 '+categories.join('、')+' 中选，intentSecondary 有交叉时填另一分类，否则空。fit 从 '+fitValues.join('、')+' 中选。'
  + 'zh 直接写词义。reason 写出支持该词的规格、部件或使用场景，按材料选择主语和句式，避免每项都以“本品”开头。';

export function keywordInputs(project, facts, evidence) {
  const entries = [];
  const market = norm(project.market);
  const seen = new Set();
  function add(row, label, fragments) {
    const pieces=[];
    for (const fragment of fragments.flat().filter(hasText)) {
      // Overlap long sections so a phrase spanning a packet boundary remains citable.
      for (let start=0; start<fragment.length; start+=3000) {
        pieces.push(fragment.slice(start,start+3200));
        if (start+3200>=fragment.length) break;
      }
    }
    const productId=row.商品ID || row.ASIN || row.productId;
    const url=row.证据位置 || row.链接 || row.url || '';
    const location=productId || row.输入词 || row.搜索词 || url || row.id;
    const site=sourceMarket(row);
    for (const excerpts of packBySize(pieces,piece=>piece.length,3200)) {
      const local=!isAmazonListing(row) && site===market;
      const identity=JSON.stringify([label,row.id,location,url,excerpts,site,local]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      entries.push({key:'K'+(entries.length+1),label:[label,location].filter(Boolean).join(' · '),
        section:label,rowId:row.id,productId,url,site,excerpts,local});
    }
  }
  for (const row of evidence.suggestions || []) add(row,'站内推荐词',[row.关键词 || row.原始证据]);
  const blueRows=new Set(evidence.blue || []);
  for (const row of evidence.candidates || []) {
    if (blueRows.has(row)) continue;
    add(row,'商品标题',[row.标题 || row.title]);
    add(row,'页面要点',[row.页面要点 || row.bullets]);
    if (!isAmazonListing(row)) add(row,'详细描述',[row.详细描述 || row.description]);
  }
  for (const row of blueRows) {
    const raw=row.原始字段 || {};
    const terms = Object.entries(raw).filter(([field])=>/关键词|搜索词|keyword/i.test(field)).flatMap(([,v])=>v);
    add(row,'蓝鲸商品标题',[...new Set([row.标题 || row.title,raw.商品标题 || raw.标题 || raw.Title])]);
    add(row,'蓝鲸页面要点',[row.页面要点 || row.bullets,raw.页面要点 || raw.五点描述]);
    add(row,'蓝鲸详细描述',[row.详细描述 || row.description,raw.详细描述 || raw.商品描述]);
    add(row,'蓝鲸导出词',terms);
  }
  for (const row of evidence.reviews || []) {
    if (!row.kind) add(row,'买家评论原文',reviewPassages(row.评论原文 || row.text));
  }
  const confirmed=facts.filter(f=>f.confirmed!==false && f.value!=null && String(f.value).trim() &&
    !/^(?:未知|不清楚|未确认|未提供|待核实|未核实|未证实|unknown|n\/a)(?:$|[，。；：、 ])/iu.test(String(f.value).trim()));
  const identifiers=evidence.identifiers || identifierTerms({project,sheets:{本品资料:facts,官网竞品:evidence.candidates,蓝鲸候选:evidence.blue}});
  return {market,name:project.name,identifiers,scenes:evidence.scenes || [],sources:entries,facts:confirmed.map(({field,value,id,source,userValueRevisions,numberLocale,locale,supplierQuestion},i)=>
    ({key:'F'+(i+1),id,field,value,source,userValueRevisions,numberLocale,locale,supplierQuestion}))};
}

async function keywordPrompt(task, input, guidance) {
  guidance ??= await Promise.all(['references/decision-guide.md','templates/example.tsv'].map(path =>
    readFile(new URL('../'+path,import.meta.url),'utf8')));
  return [task,format,listingNumberGuide(input.market),...guidance,
    '候选词和中文释义一律排除品牌名、系列名和型号代码。根据来源识别未列入 identifiers 的品牌和型号，保留通用品类、接口、技术标准及量值。',JSON.stringify(input)].join('\n');
}

async function askForTerms(task, project, facts, input, ask, validate) {
  const prompt=await keywordPrompt(task,{market:project.market,name:project.name,
    facts:facts.filter(f=>f.confirmed!==false).map(({field,value})=>({field,value})),...input});
  let correction = '';
  for (let attempt=0; attempt<2; attempt++) {
    const response=await ask(prompt+correction);
    try { return validate(response); }
    catch (error) {
      if (attempt===1) throw error;
      correction='\n上版未通过核对：'+error.message+' 请修正后返回完整的词组列表。';
    }
  }
}

function keywordBatches(sources) {
  const local = sources.filter(source=>source.local);
  if (!local.length) return [];
  const anchor = local.find(source=>source.label.startsWith('商品标题')) || local[0];
  const batches = packBySize(sources, row=>row.excerpts.join('').length, 9500, 30);
  return batches.map(group=>group.includes(anchor) ? group : [anchor,...group]);
}

export async function extractKeywords(project, facts, evidence, ask, {reviewWithExisting=false}={}) {
  const input = keywordInputs(project,facts,evidence);
  const batches = keywordBatches(input.sources);
  if (!batches.length) throw Error('缺少可定位的目标市场词组，请补采站内联想或同类标题。');
  const factsForPrompt = await factExcerpts(input.facts, project.name, ask);
  const task='从竞品原文中的场景和操作出发，判断买家会怎样搜索这个商品。逐项读完本包所有来源，按当地原话和已确认的本品事实提词，核心品名单列一次，按场景、需求和改变使用选择的属性给出独立短语，保留部位、数值、单位和条件。词条要能直接接在标题核心品名后。把评论里的动作、说明书句子、包装清单句留在证据栏，term 用买家会搜的配件、属性或用途短语。结合 retained 中各批已收词补足有依据的购买意图，相同词有新出处时可再次引用。只写一句中文释义和一句适用依据。scenes 与 local=false 的资料供判断使用情境，sourceKeys 必须指向 local=true 的目标市场原文。';
  const report = {rows:new Map(),errors:[]};
  const review = async response => {
    try { return await reviewModifiers(Array.isArray(response?.terms)?response.terms:[],input.facts,ask); }
    catch { return new Map(); }
  };
  const guidance = await Promise.all(['references/decision-guide.md','templates/example.tsv'].map(path =>
    readFile(new URL('../'+path,import.meta.url),'utf8')));
  const batchReports = await mapLimit(batches, 3, async sources => {
    const evidence = {...input,sources};
    const localReport = {rows:new Map(),errors:[]};
    const prompt = await keywordPrompt(task,{
      ...evidence,
      sources:sources.map(({key,label,excerpts,site,local})=>({key,label,excerpts,site,local})),
      facts:factsForPrompt.map(({key,field,value,supplierQuestion})=>({key,field,value,supplierQuestion})),
      retained:[]
    }, guidance);
    const response = await ask(prompt);
    inspectTerms(response,evidence,localReport,await review(response));
    if (localReport.errors.length || !localReport.rows.size) {
      const correction='\n仅修复下列无效词或补所列缺口，返回新增或修复的 terms。已通过的词无须重新生成。没有依据可返回空数组。\n'+
        JSON.stringify({无效词:localReport.errors,缺口:[],已保留:[...localReport.rows.values()].map(row=>row.term)});
      let repaired;
      try { repaired = await ask(prompt+correction, { tier: 'fast' }); }
      catch (error) {
        if (!localReport.rows.size && input.facts.length) throw error;
      }
      if (repaired) inspectTerms(repaired,evidence,localReport,await review(repaired));
    }
    return {evidence,prompt,localReport};
  });
  for (const {localReport} of batchReports) {
    report.errors.push(...localReport.errors);
    for (const [k, row] of localReport.rows) {
      if (!report.rows.has(k)) report.rows.set(k, row);
      else {
        const existing = report.rows.get(k);
        existing.sourceRefs = [...existing.sourceRefs, ...row.sourceRefs.filter(ref => !existing.sourceRefs.some(e => e.rowId === ref.rowId && e.quote === ref.quote))];
      }
    }
  }
  const accepted = [...report.rows.values()].filter(row=>row.active);
  const gaps = [];
  if (input.facts.length && !accepted.some(canUseInListing))
    gaps.push('缺少适合标题的本品核心品名');
  if (input.facts.length >= 3 && !accepted.some(row=>['属性','功能','场景','问题'].includes(row.layer)))
    gaps.push('只补与确认事实及实际使用场景相关的意图');
  if (gaps.length && batchReports.length) {
    const last = batchReports.at(-1);
    const correction='\n仅补所列缺口，返回新增的 terms。已通过的词无须重新生成。没有依据可返回空数组。\n'+
      JSON.stringify({缺口:gaps,已保留:[...report.rows.values()].map(row=>row.term)});
    let repaired;
    try { repaired = await ask(last.prompt+correction, { tier: 'fast' }); }
    catch (error) {
      if (!accepted.length && (input.facts.length || !report.rows.size)) throw error;
    }
    if (repaired) inspectTerms(repaired,last.evidence,report,await review(repaired));
  }
  const rows = usableResults(report,input);
  if (reviewWithExisting) return rows;
  return applySynonymGroups(rows,await keywordSynonymGroups(project,rows,ask)).filter(row=>!row.superseded);
}

export async function classifyManualKeywords(project, facts, terms, ask, legacyCombinations=new Set()) {
  if (!terms.length) return [];
  const input=keywordInputs(project,facts,{});
  const classified=await askForTerms('为用户确认的词组补全分层和标题适用依据。逐词原样返回，不增加同义词。资料不足时标记待核实。sourceKeys 留空。'+
    '可采用的属性、功能和场景词请给出纯品名 anchor 和能证明修饰语的 factKeys。',
    project,facts,{terms,facts:input.facts},ask,response=>{
      if (!Array.isArray(response?.terms) || response.terms.length!==terms.length) throw Error('请逐一返回用户给出的词组。');
      const returned = new Map(response.terms.map(item=>[norm(item?.term),item]));
      return terms.map(term=>{
        const item=returned.get(norm(term));
        if (!item) throw Error('遗漏或改写了用户确认的词组：'+term);
        if (keywordHasIdentifier(item,input.identifiers)) throw Error('关键词不得使用品牌或型号「'+term+'」。');
        const row={...classifiedTerm(normalizeMarketingKeyword(item)),term};
        if (isMarketingModifier(term)) return row;
        if (row.fit==='可采用' && (legacyCombinations.has(term) || hasText(item.anchor) ||
          ['材质','规格属性','品牌型号','功能技术','用途场景','需求痛点'].includes(row.intent))) {
          const anchor=norm(item.anchor);
          Object.assign(row,{origin:'组合拓展',anchor:anchor && anchor!==norm(term) && norm(term).includes(anchor)?anchor:'',
            factKeys:Array.isArray(item.factKeys)?item.factKeys:input.facts.map(f=>f.key)});
        }
        return row;
      });
    });
  let reviews;
  try { reviews=await reviewModifiers(classified,input.facts,ask); }
  catch { reviews=new Map(); }
  return classified.map(row=>{
    try {
      checkModifier(row,input.facts,reviews.get(row.term));
      if(row.fit==='可采用') verifySpecifications({text:row.term,zh:row.zh},{facts:input.facts,market:input.market});
      if (row.origin!=='组合拓展') return row;
      const {factKeys,...rest}=row;
      return {...rest,...modifierRecord(row,input.facts.filter(f=>factKeys.includes(f.key)),reviews.get(row.term))};
    } catch(error) {
      return {...row,fit:'待核实',reason:error.message};
    }
  });
}

function classifiedTerm(item) {
  const secondary=item?.intentSecondary || '';
  if (![item?.term,item?.zh,item?.reason].every(hasText) || !categories.includes(item.intent) ||
      (secondary && (!categories.includes(secondary) || secondary===item.intent)) || !fitValues.includes(item.fit)) {
    throw Error('关键词的释义、分类或适用依据不完整。');
  }
  const {layer, searchIntent}=item;
  if (!layers.includes(layer) || !hasText(searchIntent)) throw Error('关键词缺少分层或搜索意图。');
  return {term:item.term.trim(),zh:item.zh.trim(),intent:item.intent,intentSecondary:secondary,fit:item.fit,
    reason:item.reason.trim(),layer,searchIntent:searchIntent.trim()};
}

function numericTokens(value, locale) {
  return (String(value).match(/\d+(?:[.,]\d+)*/gu) || []).map(token => {
    const amount = sourceNumber(token, locale);
    return amount === undefined ? 'literal:' + token : amount;
  });
}

function modifierRecord(item,citedFacts,review) {
  return {anchor:item.anchor,factIds:citedFacts.map(f=>f.id ?? f.key),...(review ? {
    modifierReview:{fragment:review.fragment,quotes:review.quotes.map(({factKey,quote})=>
      ({factId:citedFacts.find(f=>f.key===factKey)?.id ?? factKey,quote}))}
  } : {})};
}

function checkProfessionalGrade(row,facts) {
  const grade = /\b(?:profissional|profesional|professional)\b|专业级|专业施工级/iu;
  if (row.fit==='可采用' && grade.test(row.term) && /专业.{0,4}级/u.test(row.zh) &&
      !facts.some(f=>grade.test(String(f.value))))
    return {...row,fit:'待核实',active:false,reason:'现有资料列出了规格，尚未说明专业等级。'};
  return row;
}


export function storedKeywordFit(row,input) {
  if (row.userVerification) return reviewedKeyword(row);
  if (isMarketingModifier(row.term)) return normalizeMarketingKeyword(row);
  if (!canUseInListing(row)) return row;
  const graded = checkProfessionalGrade(row,input.facts);
  if (graded !== row) return graded;
  if (row.origin==='组合拓展' && !Array.isArray(row.factIds))
    return {...row,fit:'待核实',reason:'请重新确认旧组合词所引用的本品资料。'};
  const facts=Array.isArray(row.factIds)?input.facts.filter(f=>row.factIds.includes(f.id ?? f.key)):input.facts;
  const review=row.modifierReview;
  try {
    checkModifier(row,facts,review && {...review,quotes:review.quotes?.map(({factId,quote})=>
      ({factKey:facts.find(f=>(f.id ?? f.key)===factId)?.key,quote}))});
    if (row.origin==='组合拓展') verifySpecifications({text:row.term,zh:row.zh},{facts,market:input.market});
    return row;
  } catch(error) { return {...row,fit:'待核实',reason:error.message}; }
}

function isProductName(row) {
  return row.intent==='品类主体' && ['核心','同义词'].includes(row.layer) && row.fit==='可采用';
}

function repeatsProductName(row,names) {
  if (!['功能','属性','场景','问题','补充词'].includes(row.layer) || row.intent==='品牌型号') return false;
  const term=norm(row.term);
  return [...names].some(name=>term.startsWith(name+' ') || term.endsWith(' '+name));
}

function verifiedTerm(item,{sources,facts,market},review,names) {
    item = normalizeMarketingKeyword(item);
    const classified=classifiedTerm(item);
    const term=norm(classified.term);
    if (/^(?:incluye|inclui|viene con|vem com|guarda (?:la|el|los|las)|guarde (?:a|as|o|os)|yo (?:uso|guardo)|eu (?:uso|guardo))\s/u.test(term))
      throw Error('请把整句留作证据，取适合搜索和标题的功能、配件或用途短语：'+item.term);
    if (!Array.isArray(item.sourceKeys) || !item.sourceKeys.length) throw Error('关键词没有关联摘录。');
    const matched = [...new Set(item.sourceKeys)].map(key=>sources.find(s=>s.key===key));
    const origin=item.origin || '市场原词';
    if (!['市场原词','组合拓展'].includes(origin)) throw Error('关键词来源类型应为市场原词或组合拓展。');
    const combined=origin==='组合拓展';
    const anchor=combined ? norm(item.anchor) : term;
    const categoryAnchor=combined && names.has(anchor) && !term.includes(anchor);
    if (!anchor || (!term.includes(anchor) && !categoryAnchor) || (combined && (!/[\p{L}\d]{2}/u.test(anchor) ||
      /^(?:de|do|da|com|con|para|por|em|en|la|el|del)$/u.test(anchor))) ||
      matched.some(s=>!s?.local || !s.excerpts.some(line=>norm(line).includes(anchor)))) {
      throw Error('关键词与引用的目标市场原文不符：'+item.term);
    }
    if ([...term].some(ch=>/\p{L}/u.test(ch) && !/\p{Script=Latin}/u.test(ch))) throw Error('词组须采用目标市场的当地用词：'+item.term);
    const citedKeys=item.factKeys ?? [];
    if (!Array.isArray(citedKeys)) throw Error('本品事实编号应为数组。');
    const citedFacts=[...new Set(citedKeys)].map(key=>facts.find(f=>f.key===key));
    const needsOwnEvidence=!isMarketingModifier(term) && (combined || (item.fit==='可采用' &&
      ['品牌型号','材质','规格属性','功能技术'].includes(item.intent)));
    if (citedFacts.includes(undefined) || (needsOwnEvidence && !citedFacts.length))
      throw Error('组合拓展和本品主张须关联有效的已确认事实：'+item.term);
    if (combined) validateListingNumbers(item.term, market);
    if (combined && numericTokens(term, market).some(n=>!citedFacts.some(f=>numericTokens(f.value, evidenceLocale(f)).includes(n)))) {
      throw Error('组合词中的数值须对应所引用的本品事实：'+item.term);
    }
    if (item.fit==='可采用' && (combined || facts.length)) {
      verifySpecifications({text:item.term,zh:item.zh},{facts,market,
        citedFactIds:citedFacts.length ? citedFacts.map(f=>f.id ?? f.key) : undefined});
    }
    checkModifier(item,citedFacts,review);
    const sourceRefs=matched.map(({rowId,productId,section,url,site,excerpts})=>{
      const excerpt=excerpts.find(v=>norm(v).includes(anchor));
      const quote=excerpt.split(/(?<=[.!?。！？])\s+|\r?\n/u).find(line=>norm(line).includes(anchor)) || excerpt;
      return {rowId,productId,section,url,site,quote};
    });
    return checkProfessionalGrade({...classified,origin,sourceRefs,active:item.fit==='可采用',...(combined || review ? modifierRecord(item,citedFacts,review) : {}),
      source:[origin,...matched.map(s=>s.label)].join('；'),
      evidence:[...sourceRefs.map(s=>[s.quote,s.url].filter(Boolean).join(' · ')),
        ...citedFacts.map(f=>'本品 · '+f.field+'：'+f.value)].join('\n')},facts);
}

function mergeTermEvidence(kept,other) {
  kept.source=[...new Set([...kept.source.split('；'),...other.source.split('；')])].join('；');
  kept.evidence=[...new Set([...kept.evidence.split('\n'),...other.evidence.split('\n')])].join('\n');
  kept.sourceRefs=[...new Map([...kept.sourceRefs,...other.sourceRefs].map(ref=>[JSON.stringify(ref),ref])).values()];
}

function inspectTerms(response,input,report={rows:new Map(),errors:[]},reviews=new Map()) {
  if (!Array.isArray(response?.terms)) {
    report.errors.push({reason:'关键词提取缺少词组列表。'});
    return report;
  }
  const names=new Set([...report.rows.values()].filter(isProductName).map(row=>norm(row.term)));
  // Validate product names first so attribute rows can cite them regardless of model output order.
  const items=response.terms.toSorted((a,b)=>Number(isProductName(b || {}))-Number(isProductName(a || {})));
  for (const item of items) {
    if (keywordHasIdentifier(item,input.identifiers)) continue;
    try {
      const row=verifiedTerm(item,input,reviews.get(item?.term),names);
      if (isProductName(row)) names.add(norm(row.term));
      const key=norm(row.term);
      const existing=report.rows.get(key);
      if (!existing) { report.rows.set(key,row); continue; }
      if (['fit','layer'].some(field=>existing[field]!==row[field]))
        throw Error('同一词组的分层或适用性判断冲突：'+row.term);
      mergeTermEvidence(existing,row);
    } catch (error) {
      report.errors.push({term:item?.term,reason:error.message});
    }
  }
  for (const [key,row] of report.rows) {
    if (!repeatsProductName(row,names)) continue;
    report.rows.delete(key);
    report.errors.push({term:row.term,reason:'品名已单列。请仅返回有依据的特征短语及对应中文释义，保留参数名、单位和限定条件。'});
  }
  return report;
}

function usableResults({rows,errors},{facts,market}) {
  if (!rows.size) throw Error(errors.at(-1)?.reason || '没有可追溯的当地词组，请先核对关键词来源。');
  const extracted=[...rows.values()];
  const canonical=keywordRepresentatives(extracted.map(row=>row.term),market);
  const terms=extracted.filter(row=>row.term===canonical.get(row.term));
  const byTerm=new Map(terms.map(row=>[row.term,row]));
  for (const row of extracted) {
    const kept=byTerm.get(canonical.get(row.term));
    if (kept && kept!==row) mergeTermEvidence(kept,row);
  }
  if (facts.length && !terms.some(row=>row.active)) throw Error('没有可采用的关键词，请核对当地核心品名和已确认本品参数。');
  return terms.sort((a,b)=>Number(b.active)-Number(a.active));
}

export function verifyKeywordTerms(response,input) {
  return usableResults(inspectTerms(response,input),input);
}
