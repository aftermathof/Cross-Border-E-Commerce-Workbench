const fold = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();

// A review may contain usable observations alongside an order complaint. Split only
// where one of these topics actually occurs, retaining exact source substrings.
const excluded = [
  /发漏|少寄|寄错|发来的.{0,8}(?:不对|错)|有质量问题|质量不好|虚假宣传|参数.{0,5}(?:不实|造假)|商家不回复/u,
  /\b(?:(?:late|delayed|slow|fast|prompt|overnight|on.time|free) (?:shipping|delivery)|(?:shipping|delivery) (?:was |is )?(?:late|delayed|slow|fast|on time|charge|fee|date|driver)|(?:order|package|parcel) (?:arrived|never arrived|was delivered)|seller support|sent (?:me )?(?:the |a )?wrong|missing from (?:the |my )?(?:box|order)|exaggerated specs?|overstated specifications?|falsely advertised|return(?:ed)? (?:the |this )?item)\b/u,
  /\b(?:veio faltando|nao veio (?:na caixa|no pacote)|mandaron otro|me enviaron (?:otro|otra)|llego incompleto|peca faltando|(?:prazo|plazo|fecha|taxa|custo|problema) (?:da |de |con la )?entrega|entrega (?:do pedido|del pedido|foi rapida|a tiempo|no prazo)|devolver el dinero|servicio posventa|especificaciones infladas|potencia anunciada (?:e |es )?falsa|(?:caja|caixa).{0,30}(?:aplastad|amassad)\w*|(?:aplastad|amassad)\w*.{0,22}(?:caja|caixa))\b/u,
  /售后|客服|退换货|退款|错发|发错|漏发|少发|缺件|少件|没发货|虚标|虚假标注|参数造假|质量(?:很|太|真|极|非常)?[差烂]|品质(?:很|太)?差|物流|快递|包装.{0,6}(?:压扁|破损)/u,
  /\b(?:refund\w*|customer service|after.sales|wrong (?:item|product|model|color)|missing (?:item|parts?|piece|accessor\w*)|(?:didn.?t|did not) (?:receive|arrive)|(?:not|never) delivered|arrived late|poor quality|bad quality|low quality|false advertising|fake specs?|overstated (?:specs?|ratings?)|not as advertised)\b/u,
  /\b(?:reembolso|devolucion|atendimento|posventa|pos.venda|atencion al cliente|(?:enviaron|mandaron|llego|recebi|enviaram|mandaram|veio) (?:el |o |un |um )?(?:producto |produto |modelo |color |cor )?(?:errad[oa]|equivocad[oa]|incorrect[oa]|trocad[oa])|(?:falta(?:ban?|ram)?|faltou|faltando) (?:piezas?|pecas?|accesorios?|acessorios?)|(?:mala|pessima|ruim|baixa) (?:calidad|qualidade)|(?:calidad|qualidade) (?:mala|ruim|pessima)|publicidad enganosa|propaganda enganosa|especificac\w* falsas?|potencia (?:falsa|inflada)|(?:caja|caixa).{0,25}(?:aplastad|amassad)|(?:aplastad|amassad).{0,18}(?:caja|caixa)|(?:entrega|envio) (?:tardio|atrasad\w*|demorad\w*))\b/u
];
export const excludedReviewIssue = value => excluded.some(pattern => pattern.test(fold(value)));

export function reviewPassages(value) {
  const sentences = String(value ?? '').split(/(?<=[!?。！？；;])\s*|(?<=\.)\s+|\r?\n/gu);
  return sentences.flatMap(sentence => {
    if (!excludedReviewIssue(sentence)) return [sentence.trim()];
    return sentence.split(/[,，；;](?!\d)|\s+(?:but|and|however|pero|aunque|mas|porem|porém|y|e)\s+|(?:但是|不过|然而|同时|而且|但)/giu)
      .map(part => part.trim()).filter(part => !excludedReviewIssue(part));
  }).filter(part => /[\p{L}\p{N}]/u.test(part));
}

export function usableReviewThemes(rows) {
  const originals = new Map(rows.filter(r => !r.kind && !r.superseded).map(r => [r.id,r]));
  return rows.filter(r => r.kind === 'reviewTheme' && !r.superseded).flatMap(theme => {
    if ([theme.dimension,theme.theme,theme.finding,theme.scene,theme.boundary].some(excludedReviewIssue)) return [];
    const passages = [];
    for (const id of new Set(theme.reviewIds || [])) {
      const raw = originals.get(id);
      if (!raw || (theme.商品身份 && raw.商品身份 && raw.商品身份 !== theme.商品身份)) continue;
      const allowed = reviewPassages(raw.评论原文 || raw.text);
      const saved = Array.isArray(theme.passages) ? theme.passages.filter(p => p.reviewId === id).map(p => p.quote) :
        // Historic themes cite whole reviews. Retain only a unique usable passage or the recorded excerpt.
        allowed.filter(p => allowed.length === 1 || p === theme.excerpt);
      for (const quote of new Set(saved))
        if (quote && allowed.some(p => p.includes(quote)) && !excludedReviewIssue(quote))
          passages.push({reviewId:id,quote,page:raw.页码,source:raw.证据位置 || raw.链接 || ''});
    }
    if (!passages.length) return [];
    const reviewIds = [...new Set(passages.map(p => p.reviewId))];
    return [{...theme,passages,reviewIds,sampleCount:reviewIds.length,excerpt:passages[0].quote,
      excerptSource:passages[0].source,evidence:passages.map(p => [p.quote,p.page && '第 '+p.page+' 页',p.source].filter(Boolean).join(' · ')).join('\n')}];
  });
}

export function reviewEvidenceRows(rows) {
  const cited = Map.groupBy(usableReviewThemes(rows).flatMap(t => t.passages), p => p.reviewId);
  return rows.filter(r => cited.has(r.id) && !r.kind && !r.superseded).map(r => {
    const quotes = [...new Set(cited.get(r.id).map(p => p.quote))].join('\n');
    return {...r,评论原文:quotes,...(r.text && {text:quotes})};
  });
}

export function usableComparisons(rows,themes) {
  const byId=new Map(themes.map(t=>[t.id,t]));
  return rows.filter(r=>!(r.reviewThemeIds || []).some(id=>!byId.has(id)) &&
    !(r.reviewEvidence || []).some(q=>typeof q?.quote!=='string' ||
      !byId.get(q.themeId)?.passages.some(p=>p.reviewId===q.reviewId && p.quote.includes(q.quote))) &&
    ![r.scene,r.need,r.finding,r.impact,r.boundary].some(excludedReviewIssue));
}
