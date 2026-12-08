const affirmative = value => value === true || ['是','入选','true','1'].includes(String(value).toLowerCase());
const claimFields = ['point','feature','benefit','scenario','imageModule','painpoint','userQuestion'];

export function sellingCopyText(value) {
  const text = String(value ?? '').trim();
  // Preserve meaningful subjects such as 本品牌 and quoted source wording.
  return text.replace(/^本品(?:的\s*|\s*[：:]\s*|\s+|(?=[\p{Script=Han}])(?![牌类种名质相系]))(?=\S)/u,'') || text;
}
// Applied to buyer-facing copy only. Evidence quotes keep their original punctuation.
// Internal evidence notes do not belong in any published language. Keep this
// separate from bullet-only formatting and ordinary installation instructions.
const evidenceNotes = [
  /(?:有待|尚待|仍待|还需|仍需|有必要|需|须)(?:进一步|另行|再次)?(?:核实|核对)|(?:有待|尚待|需进一步)(?:进一步)?确认|未(?:提供|注明|附带)(?:光照|测试|测量|续航|容量|误差)|待(?:核实|核验|补证据)|(?:资料|参数表|厂家|数值|规格).{0,16}(?:未(?:提供|注明|披露|附带|说明)|没有(?:提供|说明))/u,
  /\b(?:ainda (?:precisa|é necessário)|precisam? ser|devem? ser|falta|es necesario|queda por|pendiente de)\s+(?:de\s+)?(?:confirm\w*|verific\w*|confer\w*|comprob\w*)\b/iu,
  /\b(?:fabricante|ficha(?: técnica)?|manual|documentação|documentación|especificaç[õã]o|especificaciones)\s+(?:não|no)\s+(?:inform\w*|especific\w*|indic\w*|detalh\w*|detall\w*)\b/iu,
  /\b(?:sem especificação|sin especificación|sem informaç(?:ão|ões)|sin información)\s+(?:sobre|de)\s+(?:(?:as?|las?|la)\s+)?(?:ilumina[çc][aã]o|iluminación|dist[aâ]ncia de (?:teste|prueba)|condiç[õo]es de teste|condiciones de prueba)\b/iu,
  /\b(?:pendente de confirmação|pendiente de confirmación|a confirmar|por confirmar)\b/iu
];
export function containsEvidenceNote(value) {
  return evidenceNotes.some(pattern => pattern.test(String(value ?? '').normalize('NFKC')));
}

const sellingAsides = [
  /[()]|待(?:核实|核验|确认|补证据)|(?:需|须|请|下单前|购前).{0,8}(?:核实|核对|确认规格)|未(?:明确|注明|说明|证实|披露)|(?:资料|规格|参数表).{0,6}未提供/u,
  /买错|误购|选错型号|误解.{0,8}(?:型号|颜色)|避免.{0,12}(?:误选型号|误买|混淆型号)/u,
  /\b(?:a confirmar|pendente de confirmação|por (?:confirmar|verificar)|(?:não|no) (?:especificad[oa]|informad[oa]))\b/iu,
  /\b(?:verifi\w*|confir\w*|compru\w*|revis\w*).{0,35}antes (?:da compra|de comprar)\b/iu,
  /\b(?:compr\w*|escolh\w*|eleg\w*).{0,24}(?:errad[oa]|equivocad[oa]|incorrect[oa])\b/iu,
  /\b(?:evit\w*|sem|sin).{0,24}(?:confus[aã]o|confusi[oó]n|confundir|equivocar\w*|enganar\w*).{0,24}(?:modelo|compra|escolha|elegir)\b/iu
];
export function containsSellingAside(value) {
  const copy = String(value ?? '').normalize('NFKC');
  return containsEvidenceNote(copy) || sellingAsides.some(pattern => pattern.test(copy));
}

const usableFact = f => f && f.confirmed !== false && !f.superseded && String(f.value ?? '').trim() &&
  !/^(?:不详|未知|不清楚|待核实|未确认|未提供|不适用)$/u.test(String(f.value).trim());

export function historicalSellingClaim(row) {
  const question = row.legacyConfirmedQuestion || (row.questionForPoint === row.point && row.confirmationQuestion) || row.point;
  if (!question || row.confirmedQuestion !== question) return '';
  const match = /^([^？?。！!；;\n]*?)(是否|能否|可否)([^？?。！!；;\n]+)[？?]$/u.exec(question);
  if (!match || /如何|怎样|怎么|多少|哪些|什么|多久|多远|多长|是否|能否|可否|待核实|以及|并且/u.test(match[1]+match[3])) return '';
  const claim = (match[1] || '本品') + (match[2] === '是否' ? '' : '可') + match[3];
  if (row.legacyConfirmedQuestion) return row.point === claim ? claim : '';
  return row.status === '待核实' && row.userSelected === true && affirmative(row.active) ? claim : '';
}

export function sellingConfirmationFacts(rows) {
  return rows.filter(row=>!row.retired).flatMap(row=>{
    const value=historicalSellingClaim(row);
    return value ? [{id:row.id,field:'旧版第四步明确确认的卖点',value,confirmed:true,source:'第四步用户确认'}] : [];
  });
}

export function sellingOptions(rows,facts) {
  const byFact=new Map([...(facts || []),...sellingConfirmationFacts(rows)].filter(usableFact).map(f=>[f.id,f]));
  return rows.filter(r=>!r.retired && r.point?.trim()).flatMap(row=>{
    const legacy=historicalSellingClaim(row);
    if ([legacy || row.point,row.benefit,row.feature].some(containsSellingAside)) return [];
    if (legacy) return [{...row,point:legacy,feature:legacy,benefit:'',scenario:'',buyer:'',painpoint:'',userQuestion:'',imageModule:'',keywords:'',
      reason:'旧版第四步明确确认的原回答',proof:legacy,factIds:[row.id],analysisIds:[],reviewIds:[],status:'可写',
      legacyConfirmedQuestion:row.confirmedQuestion}];
    if (row.manual) return [row];
    if (!row.verifiedDigest && !['待核实','待补证据'].includes(row.status) && !/[？?]/u.test(row.point)) {
      const fact=row.factIds?.map(id=>byFact.get(id)).find(f=>f && String(f.value).trim()===row.point.trim());
      if (fact) return [{...row,legacyFactMatch:true,point:fact.value,feature:fact.value,benefit:'',scenario:'',buyer:'',proof:fact.value,
        factIds:[fact.id],reason:'取自已确认的本品原文',painpoint:'',userQuestion:'',imageModule:'',keywords:'',analysisIds:[],reviewIds:[]}];
    }
    if (row.status!=='可写' || !row.verifiedDigest || !row.proof || !row.factIds?.length ||
        !row.baseline || claimFields.some(k=>row[k]!==row.baseline[k])) return [];
    if (facts) {
      const quotes=row.factQuotes || row.factIds.map((factId,i)=>({factId,quote:row.factIds.length===1 ? row.proof : row.proof.split('\n')[i]}));
      if (row.proof!==quotes.map(q=>q.quote).join('\n') ||
          row.factIds.some(id=>!quotes.some(q=>q.factId===id && q.quote && String(byFact.get(id)?.value ?? '').includes(q.quote) &&
            (!q.supplierQuestion || byFact.get(id)?.supplierQuestion===q.supplierQuestion)))) return [];
    }
    return [row];
  });
}

export function sellingCandidateChecked(row) {
  if (typeof row.userSelected === 'boolean') return affirmative(row.active);
  if (row.status === '可写' && (row.active == null || (row.active === false && row.baseline?.active === false))) return true;
  return affirmative(row.active);
}
