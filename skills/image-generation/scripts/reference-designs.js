import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runCodex } from './codex.js';
import { referenceAttachment } from './media.js';

const schema = {
  type:'object', additionalProperties:false, required:['observations'],
  properties:{
    observations:{type:'array', items:{type:'object', additionalProperties:false, required:['number','evidence'],
      properties:{number:{type:'integer'}, evidence:{type:'string'}}}},
  }
};
const batchSize = 4;

async function reverseMethod() {
  const up = new URL('../../image-prompt-reverse/', import.meta.url);
  const docs = ['SKILL.md','references/analysis-framework.md','references/category-guides.md'];
  return (await Promise.all(docs.map(name => readFile(new URL(name, up), 'utf8')))).join('\n');
}

export async function referenceDesigns({references = [], saveDesigns}, temp, run = (_op,request)=>runCodex(request)) {
  const designs = references.map((ref,i)=>({number:i+1,source:ref.source,evidence:ref.designEvidence}));
  const missing = designs.filter(row=>!row.evidence);
  if (!missing.length) return designs;
  const rules = await reverseMethod();
  const schemaFile = join(temp, 'reverse-schema.json');
  await writeFile(schemaFile, JSON.stringify(schema));
  for (let start = 0; start < missing.length; start += batchSize) {
    const packet = missing.slice(start, start + batchSize);
    const images = [];
    const labels = [];
    for (const {number} of packet) {
      const reference = references[number-1];
      try { images.push(await referenceAttachment(reference.url, temp, 'reference-' + number,reference.bytes)); }
      catch (error) { throw Error(`参考图 ${number}（${reference.title || reference.id || '已选竞品'}）读取失败。\n${error.message}`); }
      labels.push({number, title:reference.title, role:reference.role,source:reference.source});
    }
    const result = await run('analyze', {cwd:temp, images, schema:schemaFile, prompt:[
      '附件全部是当前图位选中的设计参考图。按反推 Skill 的借构图模式读取每张原图，提取版面结构、机位与空间层次、卖点表达方式和视线动线。',
      '每个编号输出一段可重建该图设计思路的中文记录放入 evidence。写明机位、主体占幅与摆放、前后层次、视线落点、光色；若有局部小窗、手部动作、场景或对照分区，写清其位置、对象及它解释的购买问题。若原图存在 CGI 塑料感、失真透视、硬抠图或笨重黑框气泡，只记其卖点与版面结构，不照搬失真画法与旧排版；竞品独有的外形、品牌、参数不用作本品事实。',
      '参考图清单：' + JSON.stringify(labels), rules
    ].join('\n')});
    if (!Array.isArray(result?.observations) || result.observations.length !== labels.length ||
        !labels.every(({number}) => result.observations.some(row => row?.number === number && typeof row.evidence === 'string' && row.evidence.trim()))) {
      throw Error('视觉模型未逐张返回所选参考图的分析，请重试。');
    }
    for (const design of packet) {
      const number = design.number;
      const {evidence} = result.observations.find(row => row.number === number);
      design.evidence = evidence.trim();
    }
    await saveDesigns?.(packet.map(({number,evidence})=>({ref:references[number-1],evidence})));
  }
  return designs;
}
