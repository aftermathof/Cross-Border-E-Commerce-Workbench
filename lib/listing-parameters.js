// Keep the longer phrases first: the "ruído" in "redução de ruído" describes
// what is reduced. It is not a second measurement of the operating noise.
const acoustic = {
  reduction: /降噪|减噪|隔音量|衰减量|(?:降低|减少)(?:噪声|噪音)|(?:噪声|噪音)(?:衰减|降低|减少)|\b(?:reducao|reduccion|atenuacao|atenuacion|reduz(?:ir)?|reduce|reducir|cancelamento|cancelacion)(?:\s+(?:(?:ativa?|ativo|activa?|activo|del?|do|el|o)\s+)*(?:nivel\s+de\s+)?(?:ruido|som|sonido))?\b|\bnoise reduction\b/,
  noise: /噪声|噪音|声级|声压级|\b(?:ruido|noise|nivel (?:sonoro|de sonido)|pressao sonora|presion sonora)\b/
};
const length = {
  range: /(?:工作|测量|投线|投射|投影)距离|量程|射程|\b(?:alcance|distancia (?:maxima (?:de )?)?(?:de )?(?:medicao|medicion|trabalho|trabajo|projecao|proyeccion)|working (?:range|distance))\b/,
  precision: /精度|\b(?:precisao|precision|accuracy)\b/,
  cable: /(?:电源线|线缆|电缆|线)长(?:度)?|\b(?:comprimento|longitud|largo) (?:do cabo|de cabo|del cable|de cable)\b|\bcable length\b/,
  width: /宽度?|\b(?:largura|ancho|anchura|ancha|width|wide)\b/,
  height: /高度|^(?:的\s*)?三脚架(?=$|上|架起|[，。、\s])|\b(?:tripe|tripode|tripod)\s+de\s*$|高(?=\s*(?:$|约|为|达|[:：]))|\b(?:altura|alto|alta|height|tall)\b/,
  depth: /深度?|\b(?:profundidade|profundidad|fondo|depth)\b/,
  diameter: /直径|口径|\b(?:diametro|diameter)\b/,
  length: /长度|长(?=\s*(?:$|约|为|达|[:：]))|\b(?:comprimento|longitud|largo|larga|length|long)\b/
};

function compile(dictionary) {
  const patterns = Object.entries(dictionary).map(([attribute, expression]) => '(?<' + attribute + '>' + expression.source + ')');
  return new RegExp(patterns.join('|'), 'gu');
}
const noise = compile(acoustic);
const matchers = {noise, weightedNoiseA:noise, weightedNoiseC:noise, weightedNoiseZ:noise, length:compile(length)};
const electrical = {
  input:/输入(?:电压|功率|电流)?|\b(?:(?:tensao|voltaje|voltagem|potencia|corrente|corriente) de )?entrada\b|\binput\b/,
  output:/输出(?:电压|功率|电流)?|\b(?:(?:tensao|voltaje|voltagem|potencia|corrente|corriente) de )?(?:saida|salida)\b|\boutput\b/
};
Object.assign(matchers,{
  power:compile({...electrical,power:/(?:额定)?功率|\b(?:potencia|power)\b/}),
  voltage:compile({...electrical,voltage:/(?:额定)?电压|\b(?:tensao|voltaje|voltagem|voltage)\b/}),
  current:compile({...electrical,current:/(?:额定)?电流|\b(?:corrente|corriente|current)\b/}),
  degree:compile({
    projection:/投线|投射|激光覆盖|全向|水平(?:[与和及]垂直)?|垂直(?:[与和及]水平)?|\b(?:projecao|proyeccion|projection|cobertura|linhas?(?:\s+verdes?)?|lineas?(?:\s+verdes?)?|horizontais?|horizontal(?:es)?|verticais?|vertical(?:es)?|4d|3d)\b/,
    leveling:/(?:自[动]?调平|自动找平)(?!\s*(?:激光|水平仪))|\b(?:autonivelamento|autonivelacion|self[ -]leveling)\b|\bauto[ -]?nivelante(?=\s*(?:de|em|en|ate|hasta|a|±|\+|-)?\s*$)/,
    rotation:/旋转|转动|\b(?:rotacao|rotacion|rotation|giro|giratori[oa])\b/
  }),
  mass:compile({net:/净重|产品重量|本品重量|\b(?:peso (?:liquido|neto)|net weight)\b/,
    gross:/毛重|包装重量|\b(?:peso bruto|gross weight)\b/})
});
const clauseEnd = /[\n.,;!?。；，、？！]|\s+(?:e|y|con|com|and)\s+|以及|与|和|及/u;
export const ambiguousParameter = Symbol('ambiguous');

function identify(fragment, dimension) {
  const matcher = matchers[dimension];
  if (!matcher) return;
  const normalized = fragment.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
  const names = new Set();
  for (const match of normalized.matchAll(matcher))
    names.add(Object.keys(match.groups).find(key => match.groups[key] !== undefined));
  if (names.size > 1) return ambiguousParameter;
  return names.values().next().value;
}

export function parameterAt(before, after, dimension, field, followsMeasurement) {
  const prefix = before.split(clauseEnd).at(-1);
  const suffix = after.split(clauseEnd)[0];
  const left = identify(prefix, dimension);
  const right = identify(suffix, dimension);
  // A postposed label can be explicit ("20 cm de largura", "20厘米宽").
  // Neighbouring numbers bound both fragments so each gets its own label.
  const attachedSuffix = /^\s*(?:de\b|的)/iu.test(suffix);
  let attribute = left || right;
  if (dimension === 'length' && /\d\s*×\s*$/u.test(before)) attribute = ambiguousParameter;
  if (left && right && left !== right && attachedSuffix) attribute = ambiguousParameter;
  const fullPrefix = before.split(/[\n.,;!?。；，、？！]/u).at(-1);
  const followsSuffix = followsMeasurement && /^\s*(?:de\b|的)/iu.test(fullPrefix);
  if (left && !followsSuffix && identify(fullPrefix,dimension) === ambiguousParameter) attribute = ambiguousParameter;
  // "reduz o ruído para 20 dB" gives an end level. A 20 dB reduction
  // alone cannot establish that level or its operating conditions.
  if (left === 'reduction' && /(?:\b(?:para|hasta|até|a|to)\s*(?:(?:los|os|apenas|solo)\s*)?|[至到])$/iu.test(prefix.trim()))
    attribute = ambiguousParameter;
  attribute ||= identify(field,dimension);
  const context = prefix + ' ' + suffix;
  if (attribute && attribute !== ambiguousParameter) {
    const condition = context + ' ' + field;
    if (/低(?:速|温)?[档挡]|(?:velocidade baixa|velocidad baja|baixa velocidade|baja velocidad)\b/iu.test(condition)) attribute += ':low';
    else if (/高(?:速|温)?[档挡]|(?:velocidade alta|velocidad alta|alta velocidad[e]?)\b/iu.test(condition)) attribute += ':high';
  }
  return {attribute,context};
}
