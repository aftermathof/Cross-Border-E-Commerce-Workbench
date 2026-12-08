import { isPriceDimension } from './price-fields.js';

export function awaitingSupplement(book) {
  const {flow, batch, supplementConfirmedBatch} = book.project;
  return flow === 'awaitingSupplement' || (flow === 'keywords' && book.stages.keywords?.status === 'draft' &&
    supplementConfirmedBatch !== batch);
}

export function supplierQuestionHistory(book) {
  const linked = new Set((book.sheets['竞品分析'] || []).filter(row=>row.batch===book.project.batch && !row.superseded && !isPriceDimension(row.dimension)).flatMap(row=>row.questionIds || [row.questionId]).filter(Boolean));
  return (book.sheets['本品资料'] || []).filter(row=>(!row.batch || row.batch===book.project.batch) &&
    (row.supplementQuestion || row.confirmed===false || row.id?.includes('/question/') || linked.has(row.id) || (row.source==='用户补充确认' && row.evidence)))
    .map((row,index)=>({row,legacyNumber:index+1}));
}

export function numberedSupplierQuestions(book) {
  return supplierQuestionHistory(book).filter(({row})=>!row.superseded)
    .map((item,index)=>({...item,number:index+1}));
}

export function supplementQuestions(book) {
  return numberedSupplierQuestions(book).map(({row})=>row);
}

const plain = value => String(value ?? '').trim().replace(/^(?:(?:请问[，,\s]*)|(?:这个型号的\s*)|(?:本品的?\s*))+/u,'').trim();
const genericEnd = /(?:具体是什么|具体是怎样的)[？?。]?$/u;
const measurement = /[±+−-]?\d+(?:[.,]\d+)?\s*(?:[a-zA-Z°%]+|毫米|厘米|米|公斤|千克)/u;

function directRequest(sentence,field) {
  const match = /^(?:请提供|能否提供|可否提供)([^，,]+)[，,]\s*(.+?)[？?。]?$/u.exec(sentence);
  if (!match) return sentence;
  const source = match[1].trim(), details = match[2].trim();
  if (!/说明书|记录|原页|铭牌|示意图|投影图|投线图|清单|模式页|操作说明|实拍|演示|测试/u.test(source)) return sentence;
  let target = details.replace(/^(?:注明|标明|标出|写明|显示|记录|说明|确认)\s*/u,'');
  const value = field.match(measurement)?.[0];
  if (value && !target.includes(value)) {
    if (/^它/u.test(target)) target = target.replace(/^它/u, value+' ');
    else if (source.includes(value)) target=value+' '+target;
  }
  const device = field.match(/^(.{1,20}?)(?:的)?\s*(?:配对|控制|操作)/u)?.[1]?.trim();
  if (device && !target.includes(device)) {
    if (target.startsWith('配对设备')) {
      const rest=target.slice(4).replace(/^[、，]/u,'');
      return device+'能和哪些设备配对？'+(rest?'请同时说明'+rest+'，并附':'请附')+source+'。';
    }
    if (target.startsWith('能配对')) target=device+target;
  }
  const firstClause = target.split(/[、，]/u)[0];
  if (!/^[是能可]否/u.test(firstClause) &&
      /多(?:少|远|高|长|重|大)|哪[些个侧面]|几[块个种]|能否|有无|是否|还是|什么|能配对/u.test(firstClause))
    return target.replace(/[？?。]$/u,'')+'？请附'+source+'。';
  if (/^(?:注明|标明|标出)/u.test(details) && /图|实拍/u.test(source))
    return '能发一份'+source+'吗？请在图上标出'+target+'。';
  return sentence;
}

function questionFromEvidence(row) {
  for (const line of String(row.evidence || '').split('\n')) {
    const note = line.split(' · ').at(-1);
    for (let sentence of note.match(/[^。？?！!]+[。？?！!]?/gu) || []) {
      sentence = sentence.split(/[，,；;]\s*(?:用于|便于|以便|以判断|以确认|以确定|以便于|补齐后|从而)/u)[0].trim();
      if (!sentence || /竞品|对手|卖点|文案|宣传|选购|买家|工作台|对照|比较/u.test(sentence)) continue;
      // Older analyses put known facts before a request and the comparison rationale after it.
      sentence = sentence.replace(/^.+?[，,]\s*(?=请(?:提供|确认|说明|注明|标明))/u,'');
      const request = /^(?:请(?:提供|确认|说明|注明|标明|告知|补充)|[能可]否提供)/u.test(sentence);
      if (!request && !/[？?]$/u.test(sentence)) continue;
      const quantity = String(row.field || '').match(measurement)?.[0];
      if (quantity) sentence=sentence.replace(/这个值|该数值/gu,' '+quantity+' ').replace(/([，。？]) /gu,'$1');
      sentence=plain(sentence).replace(/提供本品(?=[\p{Script=Han}\d\s])/gu,'提供');
      sentence=directRequest(sentence,plain(row.field));
      if (sentence) return /[？?。]$/u.test(sentence) ? sentence : sentence+'。';
    }
  }
  return '';
}

function questionFromField(field) {
  if (/[？?]$/u.test(field)) return field;
  if (/是否|能否|可否|有没有|有无|几[个档种]|多少|哪些|怎样|如何/u.test(field)) return field+'？';
  const common = {电压:'额定电压是多少伏（V）？',功率:'额定功率是多少瓦（W）？',
    重量:'产品有多重？请写上单位，并注明称重时是否带包装。',配件:'包装盒里有哪些配件？每种各有几个？'};
  if (Object.hasOwn(common,field)) return common[field];
  if (/数量$/u.test(field)) return (field.slice(0,-2).replace(/的$/u,'') || '同一包装里的产品')+'有多少？';
  if (/(?:材质|材料)$/u.test(field))
    return (field.replace(/(?:的)?(?:材质|材料)$/u,'') || '产品')+'用的是什么材料？';
  if (/位置$/u.test(field)) return (field.slice(0,-2).replace(/的$/u,'') || '这个部件')+'位于哪里？';
  if (/(?:长度|宽度|高度|直径|重量|容量|功率|电压|时长|角度|尺寸|距离)$/u.test(field)) return field+'是多少（请注明单位）？';
  if (/清单$/u.test(field)) return field+'上列了哪些物品？每种各有几个？';
  if (/(?:方式|方法|步骤)$/u.test(field))
    return (field.replace(/(?:的)?(?:方式|方法|步骤)$/u,'') || '使用')+'时要怎么操作？';
  return '说明书或规格表里怎样描述“'+field+'”？';
}

export function supplierQuestionText(row) {
  const written = plain(row.supplierQuestion);
  if (written && !genericEnd.test(written)) return written;
  const field = plain(written || row.field).replace(genericEnd,'').trim();
  if (/[？?]$/u.test(field)) return field;
  return questionFromEvidence(row) || questionFromField(field);
}

export function supplierQuestionLabel({number, row}) {
  return number + '. ' + supplierQuestionText(row).replace(/\s+/gu,' ');
}

export function supplierReplies(book) {
  return (book.sheets['采集进度'] || []).find(row=>row.kind==='supplierReplies' && row.batch===book.project.batch);
}

export function pendingSupplierReplies(book) {
  const drafts = supplierReplies(book)?.drafts || {};
  return Object.fromEntries(supplementQuestions(book).flatMap(row=>{
    const draft = drafts[row.id];
    if (!draft || draft.base !== String(row.value ?? '').trim()) return [];
    const original = String(row.supplierQuestion || row.field || '').trim();
    const oldField = plain(draft.question).replace(genericEnd,'').trim();
    const same = draft.question === supplierQuestionText(row) || draft.question === original ||
      (!row.supplierQuestion && genericEnd.test(draft.question) && oldField===plain(row.field)) ||
      (!row.supplierQuestion && plain(draft.question)===questionFromField(plain(row.field))) ||
      (!row.supplierQuestion && row.field==='重量' && draft.question==='这个型号有多重？请写上单位，并注明称重时是否带包装。');
    return same ? [[row.id,draft]] : [];
  }));
}
