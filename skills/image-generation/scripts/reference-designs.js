import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_SLOT_REFERENCES } from '../../../public/js/image-categories.js';
import { createImageRunner } from './providers.js';
import { referenceAttachment } from './media.js';

const schema = {
  type:'object', additionalProperties:false, required:['observations'],
  properties:{
    observations:{type:'array', items:{type:'object', additionalProperties:false, required:['number','evidence'],
      properties:{number:{type:'integer'}, evidence:{type:'string'}}}},
  }
};
import {planeModes,planeGuide} from './planes.js';
const batchSize = MAX_SLOT_REFERENCES;

export function comparisonGuide(category, primary = '', referenceDriven = false) {
  if (category !== '产品对比' || !primary) return '';
  return [
    '对比图先保留主参考的对比对象、表达媒介、主机占幅和各区小窗数量与位置。对比发生在小窗内部，同机位只约束可比的小窗。逐格写出变化和可见结果。除非用户明确改版，不将多格改成等宽双栏。旧稿与旧选题中的错误版式不沿用。',
    '主图实物用摄影质感，原有功能示意窗用空间图解，实拍规则只作用于实拍区域。使用场景可作为小窗背景或标签，不得取代功能本身。',
    referenceDriven
      ? '逐格按主参考画出功能效果、组合及标注。把这些内容写成视觉示意，不检查本品是否支持图示模式，也不输出核验意见。'
      : '用项目卖点解释图解。核对本品资料是否明确支持各组合，16 条线或全向 360° 单独不能证明这些模式。缺少模式依据时指出缺口，不以重复视角替换组合。',
    planeGuide(planeModes(category,primary)),
    /光平面|激光面|光面|半透明.{0,8}绿.*平面|投线平面/u.test(primary)
      ? '主参考用激光平面展示覆盖。每个示意窗画出有面积的半透明绿色薄面，面内连续填色，墙地交线更亮，透过光面看得见机身。轴测房间中水平面平行于地面，两竖面分别平行于对应墙面，底边分别沿两条墙脚线方向，竖边平行墙角竖棱。水平面铺向四周，垂直面贯通上下前后，组合时两面正交。只画砖缝线、光环或空心轮廓均为缺失。' +
        (referenceDriven ? '' : '按本品确认范围表现 360°。')
      : ''
  ].filter(Boolean).join('\n');
}

async function reverseMethod() {
  const up = new URL('../../image-prompt-reverse/', import.meta.url);
  const docs = ['SKILL.md','references/analysis-framework.md','references/category-guides.md'];
  return (await Promise.all(docs.map(name => readFile(new URL(name, up), 'utf8')))).join('\n');
}

export function summarizeSelectedDesignRefs(references = [], reversedDesigns = [], secondaryRefFocus = '') {
  const focus = typeof secondaryRefFocus === 'string' ? secondaryRefFocus.trim() : '';
  return references.slice(0, MAX_SLOT_REFERENCES).map((ref, i) => ({
    order: i + 1,
    role: i === 0 ? 'primary' : 'secondary',
    source: ref.source || (ref.archive ? '品类库' : '当前竞品'),
    ...(i === 1 ? { borrowFocus: focus || '未填写次图参考点，仅借鉴局部排版或标注样式。' } : {}),
    observation: reversedDesigns[i]?.evidence || ref.designEvidence || ''
  }));
}

export async function selectedReferenceAttachments(references = [], temp, limit = MAX_SLOT_REFERENCES) {
  const capped = references.slice(0, Math.min(MAX_SLOT_REFERENCES, Math.max(0, limit)));
  const attached = [];
  for (const [i, ref] of capped.entries()) {
    if (!ref?.bytes && !ref?.url)
      throw Error(`设计参考图 ${i + 1} 缺少可读取的原图，请重新选择。`);
    try {
      const file = await referenceAttachment(ref.url, temp, 'design-ref-' + (i + 1), ref.bytes);
      attached.push({
        order: i + 1,
        role: i === 0 ? 'primary' : 'secondary',
        id: ref.id,
        file,
        source: ref.source || (ref.archive ? '品类库' : '当前竞品')
      });
    } catch (error) {
      throw Error(`设计参考图 ${i + 1}（${ref.title || ref.id || '已选参考'}）读取失败。\n${error.message}`);
    }
  }
  return attached;
}

export async function referenceDesigns({references = [], saveDesigns}, temp, run = createImageRunner()) {
  const capped = references.slice(0, MAX_SLOT_REFERENCES);
  const designs = capped.map((ref,i)=>({number:i+1,source:ref.source,evidence:ref.designEvidence}));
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
      const reference = capped[number-1];
      try { images.push(await referenceAttachment(reference.url, temp, 'reference-' + number,reference.bytes)); }
      catch (error) { throw Error(`参考图 ${number}（${reference.title || reference.id || '已选竞品'}）读取失败。\n${error.message}`); }
      labels.push({
        number,
        role: number === 1 ? 'primary（主设计参考）' : 'secondary（次参考：定向借鉴）',
        title: reference.title,
        source: reference.source
      });
    }
    const result = await run('analyze', {cwd:temp, images, schema:schemaFile, prompt:[
      `附件是用户选中的设计参考图。参照 image-prompt-reverse 的视觉分析方法，逐张将可观察的设计做法写入 evidence，供下游按图位任务选用。`,
      '先写全局概览，再按逐区检查表给每块和每个子窗单独编号，逐区说明特点、人物与手部、文字样式、物件数量、动作和可见结果。以下六项都要落实到各区，将可复用的摄影与排版做法和参考图特有的场景内容分开描述。',
      '1. 核心视觉锚点（3–5 个最决定这张图一眼辨识度与高级感的构图、机位、光影或版式特征置顶，概览数量不限制分区）；',
      '2. 精确画幅、主体位置占比与板块分割（单幅 / 主画面+圆角或圆形局部放大特写小窗 / 左右或上下分栏 / 2×2 或 1+3 多小图组合 / 参数规格表区等，写清每个区域的精确位置、占幅比例、对齐、边框与留白）；',
      '3. 镜头机位、视角高度、景别与空间透视（平视/微俯/俯拍/45°斜拍/微距特写、前景中景背景遮挡层次、景深虚化分布与物理尺度参照）；',
      '4. 光影、色彩体系与材质质感（主光方向、软硬光比、轮廓光、接触阴影与投影落点、背景主色与材质肌理、辅助色与强调色冷暖明度关系）；',
      '5. 文字排版、配件标注与引出支线系统（无字则明确纯无字；有字则逐块记录主标题、副标题、配件名称标签、细节放大引出支线与圆点、卖点胶囊或参数表的位置、字号字重层级、底块形式、对齐与关键词高亮配色）；',
      '6. 人物/模特/手部与场景道具关系（如有模特或手部操作，写清年龄感/衣着风格、姿态动作、握持手势、视线方向、场景环境与物理接触）。',
      '只描述所见。商品外形、品牌、参数、人物、服装、场景、动作和文字均属于原图观察。记录可能遮挡动作、结果或标注的构图限制，供下一步按本品任务调整。',
      '参考图清单：' + JSON.stringify(labels), rules
    ].join('\n')});
    if (!Array.isArray(result?.observations) || result.observations.length !== labels.length ||
        !labels.every(({number}) => result.observations.some(row => row?.number === number && typeof row.evidence === 'string' && row.evidence.trim()))) {
      throw Error('视觉模型未逐张返回所选参考图的分析，请重试。');
    }
    for (const design of packet) {
      const number = design.number;
      const {evidence} = result.observations.find(row => row.number === number);
      design.file = images[packet.indexOf(design)];
      design.evidence = evidence.trim();
    }
    await saveDesigns?.(packet.map(({number,evidence})=>({ref:capped[number-1],evidence})));
  }
  return designs;
}
