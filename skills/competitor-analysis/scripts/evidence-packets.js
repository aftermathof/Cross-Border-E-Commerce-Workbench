// Short inputs pass through untouched. For long reports and listings, inspect every
// section separately and pass verified, verbatim excerpts into the comparison.
export function packBySize(items, sizeOf, limit, count = Infinity) {
  const packets=[];
  let packet=[],size=0;
  for (const item of items) {
    const length=sizeOf(item);
    if (packet.length && (size+length>limit || packet.length>=count)) {
      packets.push(packet);packet=[];size=0;
    }
    packet.push(item);size+=length;
  }
  if (packet.length) packets.push(packet);
  return packets;
}

export function scooterWheelDimension(productName,competitorTitle,topic) {
  const scooter=/滑板车|scooter|patinete|patineta/iu;
  const replacement=/替换轮|替换用轮|滑板车车轮|滑板车轮子|replacement wheels?|ruedas? (?:de repuesto |para patinete)|rodas? (?:de reposição |para patinete)/iu;
  return (scooter.test(productName) || scooter.test(competitorTitle)) && !replacement.test(productName) &&
    /轮径|轮直径|车轮.{0,6}(?:尺寸|几英?寸|多大|直径)|轮子.{0,6}(?:尺寸|几英?寸|多大|直径)|轮胎.{0,6}(?:直径|尺寸)|wheel (?:size|diameter)/iu.test(topic);
}

export async function evidenceExcerpts(values, subject, ask, budget=6500) {
  let extracts=[...new Set(values.filter(Boolean).map(String))];
  while (extracts.reduce((sum,v)=>sum+v.length,0)>budget) {
    const pieces=extracts.flatMap(value=>{
      const sections=[];
      for(let start=0;start<value.length;start+=4900) sections.push(value.slice(start,start+5000));
      return sections;
    });
    const packets=packBySize(pieces,s=>s.length,9500);
    const perPacket=await mapLimit(packets,4,async packet=>{
      const result=await ask('为同场景比较摘取证据。资料可能来自报告、规格、要点或详情。按原顺序阅读本批全部段落，只保留能识别实际任务、购买需求、使用方式、部位、相关配置、限制或已证实差异的连续原句，优先保留关键数值、单位和前提。普通重复参数略过。返回 {"quotes":["原句"]}，最多 12 句，每句至多 180 字；无关则返回空数组。\n'+JSON.stringify({subject,sections:packet}),{tier:'fast'});
      if (!Array.isArray(result?.quotes)) throw Error('场景分析未返回原文摘句。');
      const kept=[];
      let size=0;
      for (const quote of result.quotes.slice(0,12))
        if(typeof quote==='string' && quote.trim() && quote.length<=200 && size+quote.length<=Math.min(2200,budget) &&
           packet.some(section=>section.includes(quote))) {
          kept.push(quote.trim());size+=quote.length;
        }
      return kept;
    });
    const selected=perPacket.flat();
    extracts=[...new Set(selected)];
  }
  return extracts;
}


export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

export async function factExcerpts(facts, subject, ask, budgetTotal=32000) {
  // A long specification alongside many short replies can fit intact.
  if (JSON.stringify(facts).length<=budgetTotal) return facts.map(f=>({...f,value:String(f.value)}));
  const budget = Math.max(300, Math.floor(budgetTotal / Math.max(1, facts.length)));
  const rows = await mapLimit(facts, 3, async fact => {
    const quotes = await evidenceExcerpts([fact.value], subject + ' · ' + fact.field, ask, budget);
    return quotes.length ? {...fact, value: quotes.join('\n')} : null;
  });
  return rows.filter(Boolean);
}
