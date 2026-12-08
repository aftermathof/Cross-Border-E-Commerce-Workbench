const limit = 12000;
const overlap = 360;

function nextCut(text,start) {
  if (text.length-start <= limit) return text.length;
  const end = start+limit;
  const windowStart = start+limit/2;
  const tail = text.slice(windowStart,end);
  for (const separator of ['\n','。','；','. ']) {
    const at = tail.lastIndexOf(separator);
    if (at>=0) return windowStart+at+separator.length;
  }
  return /[\uD800-\uDBFF]/u.test(text[end-1]) ? end-1 : end;
}

function updateContext(context,section) {
  for (const raw of section.split('\n')) {
    const line = raw.trim();
    if (/^\[[^\]]{1,90}\]$/u.test(line)) {
      Object.assign(context,{sheet:line,columns:'',model:'',question:''});
      continue;
    }
    if (context.sheet && !context.columns && line.includes('\t')) context.columns=line.slice(0,400);
    if (/^[-#*\s]*(?:本次)?(?:(?:产品|本品|适用|出货|销售|其他)?型号|款式|SKU|model|variant)(?=\s|[：:为是A-Z\d])/iu.test(line)) {
      context.model = line.split(/[。；;\t]/u,1)[0].slice(0,320);
      context.question = '';
    }
    const question = /^(?:第\s*)?\d+\s*(?:[.．、):：）]|题)\s*[^？?]{1,300}[？?]/u.exec(line);
    if (question) context.question=question[0];
  }
}

export function supplierSections(text, initialContext={}) {
  const sections = [];
  const context = {sheet:'',columns:'',model:'',question:'',...initialContext};
  let start = 0;
  while (start < text.length) {
    const end = nextCut(text,start);
    // The preceding text keeps a question and its answer together across a split.
    sections.push({document:text.slice(start,end),context:{...context}});
    if (end===text.length) break;
    let next = end-overlap;
    const newline = text.slice(next,end-80).indexOf('\n');
    if (newline>=0) next+=newline+1;
    else if (/[\uDC00-\uDFFF]/u.test(text[next])) next--;
    updateContext(context,text.slice(start,next));
    start = next;
  }
  return sections;
}

// Older questionnaires numbered retired questions as well. Where their numbers
// overlap a different current question, require an identifiable question or field.
export function questionnaireSections(text, questions, retired) {
  const ambiguous = new Set();
  if (!retired.length) return {sections:supplierSections(text),ambiguous};
  const current = new Map(questions.map(q=>[q.number,q]));
  const old = new Map(questions.map(q=>[q.legacyNumber,q]));
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'');
  const heading = /^[ \t]*(?:(?:第\s*)?(\d{1,3})[ \t]*(?:题\s*[:：]?|[、）):：]|[.．](?!\d))|(?:第\s*)?(\d{1,3})\t+|\[[^\]\n]{1,90}\]$)/gmu;
  const starts = [...text.matchAll(heading)];
  if (!starts.length) return {sections:supplierSections(text),ambiguous};
  const sections = supplierSections(text.slice(0,starts[0].index));
  const context = {sheet:'',columns:'',model:'',question:''};
  updateContext(context,text.slice(0,starts[0].index));
  for (const [i,start] of starts.entries()) {
    const block = text.slice(start.index,starts[i+1]?.index ?? text.length);
    const sourceNumber = Number(start[1] || start[2]);
    if (!sourceNumber) {
      sections.push(...supplierSections(block,context));
    } else {
      const content = normalize(block.slice(start[0].length));
      const options = [...questions,...retired];
      const named = options.filter(q=>[q.question,q.originalQuestion].some(s=>s && content.includes(normalize(s))));
      const byField = named.length ? named : options.filter(q=>normalize(q.field).length>=2 && content.includes(normalize(q.field)));
      let target = byField.length===1 ? byField[0] : undefined;
      if (!byField.length) {
        const previous = old.get(sourceNumber), visible = current.get(sourceNumber);
        if (previous && (!visible || previous.number===visible.number)) target=previous;
        else if (visible) ambiguous.add(sourceNumber);
      }
      if (target?.number) {
        sections.push(...supplierSections(block,{...context,question:''}).map(section=>({...section,targetNumber:target.number})));
      }
    }
    updateContext(context,block);
  }
  return {sections,ambiguous};
}
