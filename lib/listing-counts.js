// A setting count carries its own parameter. Two speeds and three heat
// settings can occur next to each other and cannot corroborate one another.
const words = [
  ['零','zero','cero'], ['一','un','uno','una','um','uma'], ['二','两','兩','dos','dois','duas'],
  ['三','tres'], ['四','cuatro','quatro'], ['五','cinco'], ['六','seis'],
  ['七','siete','sete'], ['八','ocho','oito'], ['九','nueve','nove'], ['十','diez','dez']
];
const values = new Map(words.flatMap((names,i)=>names.map(name=>[name,i])));
const token = '(?<![\\p{Script=Latin}\\d/#-])(?<!\\d[.,])(?:\\d+|[一二三四五六七八九]?十[一二三四五六七八九]?|' +
  [...values.keys()].join('|') + ')';
const level = '(?:个|種|种)?\\s*(?:档位?|挡位?|段|级)';
const localLevel = '(?:(?:niveis|niveles|ajustes?|opcoes|opciones|posicoes|posiciones|modos?)\\s+de\\s+)?';
const settings = [
  { dimension:'speedSettings', zh:'(?:风速|風速|风量|风力|调速|速度)', short:'风档', local:'(?:velocidades?|velocidad)' },
  { dimension:'heatSettings', zh:'(?:温度|風溫|风温|热度|热力|调温)', short:'温档|热档', local:'(?:temperaturas?|calor|aquecimento|calentamiento)' }
];
const compile = pattern => new RegExp(pattern,'gu');
for (const spec of settings) {
  spec.unit = {symbol:spec.dimension, dimension:spec.dimension, scale:1};
  const noun = '(?:' + spec.zh + '|' + spec.short + ')';
  spec.field = new RegExp(noun+'|\\b'+spec.local+'\\b','u');
  spec.claim = compile([
    '('+token+')\\s*(?:(?:'+level+'|[种種])\\s*(?:的)?\\s*'+spec.zh+'|(?:个|種|种)?\\s*(?:'+spec.short+'))',
    noun+'\\s*(?:档位数?|档数|挡位数?|挡数|档位|设置)?\\s*[:：]?\\s*(?:为|有|共)?\\s*('+token+')\\s*'+level,
    noun+'\\s*(?:档位数?|档数|挡位数?|挡数)\\s*[:：]?\\s*(?:为|有|共)?\\s*('+token+')',
    '('+token+')\\s+'+localLevel+spec.local+'\\b'
  ].join('|'));
}
// Keep each accessory independent: the number of diffusers cannot verify a concentrator count.
const accessories = [
  ['concentrator','集风嘴|集風嘴|集风口|集中风嘴|扁嘴|窄嘴','(?:bicos?|boquillas?)\\s+(?:concentrador(?:es|as|a)?|estreit[oa]s?|estrech[oa]s?)'],
  ['diffuser','扩散风嘴|扩散风罩|扩散器|风罩','(?:bicos?\\s+)?difusor(?:es)?'],
  ['nozzle','风嘴|風嘴|吹嘴|喷嘴','bicos?|boquillas?'],
  ['comb','梳子|梳齿配件','pentes?|peines?'],
  ['filter','滤网|滤芯','filtros?'],
  ['accessory','配件|附件','acessorios?|accesorios?'],
  ['piece','件套|件装','pecas?|piezas?']
];
const accessoryNames = (index) => accessories.map(([name,...names]) => '(?<' + name + '>' + names[index] + ')').join('|');
const accessoryClaim = compile('(?<number>' + token + ')\\s*(?:个|把|只|件|张|支|套)?\\s*(?:' + accessoryNames(0) +
  '|(?:' + accessoryNames(1).replaceAll('(?<','(?<local_') + ')\\b)');
const supplied = /\b(?:inclui|incluye|incluem|incluyen|acompanha|acompanham|contem|contiene|traz|trajo|vem com|viene con|com|con)\s*$/u;
const accessoryField = new Map(accessories.map(([name,zh,local])=>[name,new RegExp('^(?:随附|包装)?(?:'+zh+'|'+local+')(?:数量|数目|数)?$','u')]));

const bareCount = new RegExp('^\\s*('+token+')\\s*(?:'+level+')?\\s*$','u');

function amount(word) {
  if (values.has(word)) return values.get(word);
  if (word.includes('十')) {
    const [tens,ones] = word.split('十');
    return (values.get(tens) || 1) * 10 + (values.get(ones) || 0);
  }
  return Number(word);
}

export function settingCounts(text, field, source, locale) {
  const normalize = s => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
  const normalized = normalize(text);
  const counts = [];
  for (const {claim, field:fieldPattern, unit} of settings) {
    const matches = [...normalized.matchAll(claim)];
    if (!matches.length && fieldPattern.test(normalize(field)) && bareCount.test(normalized))
      matches.push(normalized.match(bareCount));
    for (const match of matches) {
      const value = match.slice(1).find(v=>v!==undefined);
      // In Portuguese "dos níveis" is "of the levels", not two levels.
      if (value === 'dos' && (/^(?:br|pt)/iu.test(locale) || /^dos\s+(?:n[ií]veis|ajustes de aquecimento)/iu.test(match[0]))) continue;
      // A singular indefinite article alone ("escolha uma temperatura")
      // does not specify how many settings the appliance has.
      if (/^(?:un[ao]?|um[a]?)$/u.test(value) && !fieldPattern.test(normalize(field))) continue;
      counts.push({label:text.slice(match.index,match.index+match[0].length),unit,amount:amount(value),
        attribute:unit.dimension,field,source,context:match[0]});
    }
  }
  function addAccessory(name, value, label) {
    const dimension = 'included:' + name;
    counts.push({label,unit:{symbol:dimension, dimension, scale:1},amount:amount(value),attribute:dimension,field,source,context:label});
  }
  for (const match of normalized.matchAll(accessoryClaim)) {
    const {number,...matched} = match.groups;
    const name = Object.keys(matched).find(key=>matched[key] !== undefined).replace(/^local_/u,'');
    // Articles in directions ("use uma boquilha") do not state the package contents.
    if (/^(?:un[ao]?|uma?)$/u.test(number) && !supplied.test(normalized.slice(0,match.index))) continue;
    if (number === 'dos' && /^(?:br|pt)/iu.test(locale)) continue;
    addAccessory(name, number, match[0]);
  }
  const quantity = normalized.match(new RegExp('^\\s*('+token+')\\s*(?:个|把|只|件|张|支|套)?\\s*$','u'));
  if (quantity) for (const [name,pattern] of accessoryField) {
    if (pattern.test(normalize(field))) addAccessory(name,quantity[1],text);
  }
  return counts;
}
