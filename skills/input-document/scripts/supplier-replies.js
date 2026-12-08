import { readFile } from 'node:fs/promises';
import { numberedSupplierQuestions, pendingSupplierReplies, supplierQuestionHistory, supplierQuestionText } from '../../../public/js/supplement-questions.js';
import { packBySize } from '../../competitor-analysis/scripts/evidence-packets.js';
import { parseSupplierFile } from './parser.js';
import { questionnaireSections } from './supplier-sections.js';

function productModels(book) {
  const models = new Set();
  for (const row of book.sheets['本品资料'] || []) {
    if (row.confirmed===false || row.superseded || !row.value) continue;
    const value = String(row.value);
    const label = /型号|款号|\b(?:sku|model[os]?)\b/iu;
    if (label.test(row.field || '')) models.add(row.field+'：'+value.trim().slice(0,160));
    else for (const clause of value.split(/[\n;；。]/u)) {
      const index = clause.search(label);
      if (index>=0) models.add(clause.slice(Math.max(0,index-80),index+100).trim());
    }
  }
  return [...models].slice(0,16);
}

function collectMatches(result, questions, document, file, candidates, conflicts) {
  if (!Array.isArray(result?.matches) || (result.conflicts!=null && !Array.isArray(result.conflicts)))
    throw Error('供应商回复匹配结果不完整，请重新导入。');
  for (const match of result.matches) {
    const row = questions.get(match?.number);
    if (!row) continue;
    const quote = typeof match.quote==='string' ? match.quote.trim() : '';
    let value = typeof match.answer==='string' ? match.answer.trim() : '';
    if (!value || !document.includes(quote) || !quote.includes(value) || /[？?]$/u.test(quote) || /[？?]$/u.test(value) ||
        /^(?:待确认|待核实|不清楚|不确定|未知|待定|暂无资料)[。.!！]?$/u.test(value)) continue;
    // Keep qualifications from the source when the proposed short answer omits them.
    const qualifiers = quote.match(/不支持|不能|不含|不带|不适用|仅(?:限|供|支持|适用)|只(?:能|支持|适用)|除外|含包装|\b(?:not|only|except|without)\b/giu) || [];
    if (qualifiers.some(term=>!value.includes(term))) value = quote;
    const replies = candidates.get(row.id) || new Map();
    const key = value.normalize('NFKC').replace(/\s+/gu,' ').trim();
    replies.set(key,{value,quote,file,question:supplierQuestionText(row),base:String(row.value ?? '').trim()});
    candidates.set(row.id,replies);
  }
  for (const number of result.conflicts || []) {
    if (questions.has(number)) conflicts.add(questions.get(number).id);
  }
}

export async function importSupplierReplies(book, upload, ask, progress) {
  const numbered = numberedSupplierQuestions(book);
  if (!numbered.length) throw Error('当前批次没有待补资料的问题。');
  const instructions = await readFile(new URL('../references/supplier-matching.md',import.meta.url),'utf8');
  const items = numbered.map(({row,number})=>({number,field:row.field,question:supplierQuestionText(row)}));
  const retired = supplierQuestionHistory(book).filter(({row})=>row.superseded).map(({row})=>({
    field:row.field,question:supplierQuestionText(row),originalQuestion:row.supplierQuestion
  }));
  const {sections,ambiguous} = questionnaireSections(await parseSupplierFile(upload),numbered.map(({row,legacyNumber},i)=>({
    ...items[i],legacyNumber,originalQuestion:row.supplierQuestion
  })),retired);
  const groups = packBySize(items,item=>JSON.stringify(item).length,4500,35);
  const rowsByNumber = new Map(numbered.map(({row,number})=>[number,row]));
  const models = productModels(book);
  const candidates = new Map(), conflicts = new Set();
  const packets = sections.flatMap(({targetNumber,...section})=>{
    const relevant = targetNumber ? [[items[targetNumber-1]]] : groups;
    return relevant.map(questions=>({questions,section}));
  });
  for (const [i,{questions,section}] of packets.entries()) {
    await progress?.('正在匹配供应商回复（'+(i+1)+'/'+packets.length+'）');
    const result = await ask(instructions+'\n'+JSON.stringify({product:book.project.name,models,questions,...section}));
    const groupRows = new Map(questions.map(({number})=>[number,rowsByNumber.get(number)]));
    collectMatches(result,groupRows,section.document,upload.name,candidates,conflicts);
  }
  const drafts = pendingSupplierReplies(book);
  let matched = 0;
  for (const [id,replies] of candidates) {
    if (replies.size !== 1) conflicts.add(id);
    if (conflicts.has(id)) continue;
    const [reply] = replies.values();
    if (reply.value === reply.base) delete drafts[id];
    else drafts[id] = reply;
    matched++;
  }
  for (const id of conflicts) delete drafts[id];
  return {id:book.project.batch+'/supplier-replies',batch:book.project.batch,kind:'supplierReplies',
    drafts,file:upload.name,matched,conflicts:[...conflicts],ambiguousNumbers:[...ambiguous]};
}
