// Symbols and common local spellings share a unit. SI prefixes with different
// meanings stay distinct (mW/MW, mPa/MPa), even when their letters fold alike.
const definitions = [
  ['dB', 'noise', 1, '分贝 decibel decibels decibéis decibelio decibelios decibeles'],
  ['dB(A)', 'weightedNoiseA', 1, 'dBA'],
  ['dB(C)', 'weightedNoiseC', 1, 'dBC'],
  ['dB(Z)', 'weightedNoiseZ', 1, 'dBZ'],
  ['W', 'power', 1, '瓦 瓦特 watt watts vatio vatios'],
  ['mW', 'power', .001, '毫瓦 mw'],
  ['kW', 'power', 1000, '千瓦'],
  ['MW', 'power', 1e6, '兆瓦'],
  ['V', 'voltage', 1, '伏 伏特 volt volts voltio voltios'],
  ['mV', 'voltage', .001, '毫伏 mv'], ['kV', 'voltage', 1000, '千伏'], ['MV', 'voltage', 1e6, '兆伏'],
  ['A', 'current', 1, '安 安培 amperes amperios'], ['mA', 'current', .001, '毫安 ma'],
  ['kA', 'current', 1000, '千安'], ['MA', 'current', 1e6, '兆安'],
  ['mAh', 'charge', 1, '毫安时 毫安小时'], ['Ah', 'charge', 1000, '安时 安培小时'], ['kAh', 'charge', 1e6, '千安时'],
  ['Wh', 'energy', 1, '瓦时'], ['mWh', 'energy', .001, '毫瓦时'], ['kWh', 'energy', 1000, '千瓦时'],
  ['g', 'mass', 1, '克 grama gramas gramo gramos'], ['mg', 'mass', .001, '毫克'],
  ['µg', 'mass', .000001, 'μg 微克'], ['cg', 'mass', .01, '厘克'],
  ['kg', 'mass', 1000, '千克 公斤 quilograma quilogramas kilogramo kilogramos'],
  ['mm', 'length', 1, '毫米 milímetro milímetros milimetro milimetros'],
  ['cm', 'length', 10, '厘米 centímetro centímetros centimetro centimetros'],
  ['m', 'length', 1000, '米 metro metros'], ['km', 'length', 1e6, '千米 公里 quilômetro quilômetros kilómetro kilómetros quilometro quilometros kilometro kilometros'],
  ['µm', 'length', .001, 'μm 微米'], ['in', 'length', 25.4, '英寸 inch inches pol polegada polegadas pulgada pulgadas'],
  ['mL', 'volume', 1, '毫升 mililitro mililitros'], ['L', 'volume', 1000, '升 litro litros'],
  ['cL', 'volume', 10, '厘升'], ['µL', 'volume', .001, 'μL 微升'], ['kL', 'volume', 1e6, '千升'],
  ['Hz', 'frequency', 1, '赫兹'], ['kHz', 'frequency', 1000, '千赫兹'],
  ['mHz', 'frequency', .001, '毫赫兹 mhz'], ['MHz', 'frequency', 1e6, '兆赫兹'],
  ['s', 'duration', 1, '秒 segundo segundos'], ['min', 'duration', 60, '分钟 minuto minutos'],
  ['h', 'duration', 3600, '小时 hour hours hora horas'],
  ['°C', 'celsius', 1, '摄氏度'], ['°F', 'fahrenheit', 1, '华氏度'], ['°', 'degree', 1, '度 grau graus grado grados'],
  ['%', 'percent', 1, '百分比'],
  ['Pa', 'pressure', 1, '帕 帕斯卡'], ['kPa', 'pressure', 1000, '千帕'],
  ['MPa', 'pressure', 1e6, '兆帕'], ['mPa', 'pressure', .001, '毫帕'],
  ['bar', 'pressure', 100000, '巴'], ['psi', 'pressurePsi', 1, ''],
  ['rpm', 'rpm', 1, '转/分 转/分钟'], ['km/h', 'speed', 1, '公里/小时 千米/小时'],
  ['GB', 'bytes', 1, '吉字节'], ['TB', 'bytes', 1000, '太字节'],
  ['Gb', 'bits', 1, '吉比特'], ['Tb', 'bits', 1000, '太比特'], ['BTU', 'btu', 1, '英热单位']
];

const aliases = new Map();
const folded = new Map();
for (const [symbol, dimension, scale, words] of definitions) {
  const unit = { symbol, dimension, scale };
  for (const word of [symbol, ...words.split(' ').filter(Boolean)]) {
    const alias = word.normalize('NFKC');
    aliases.set(alias, unit);
    const key = alias.toLowerCase();
    if (folded.has(key) && folded.get(key) !== unit) folded.set(key, null);
    else folded.set(key, unit);
  }
}

const alternatives = [...aliases.keys()].sort((a,b) => b.length - a.length)
  .map(word => word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
export const measurementUnitPattern = '(?:' + alternatives.join('|') + ')(?![\\p{Script=Latin}\\d²³]|/\\p{L})';
export function measurementUnit(label) {
  return aliases.get(label) || folded.get(label.toLowerCase());
}
