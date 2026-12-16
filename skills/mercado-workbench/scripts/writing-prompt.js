import { listingNumberGuide } from '../../../lib/listing-numbers.js';

const rules = {
  title: [
    '标题 170–200 字符（含空格标点）。从已确认 keywords 和本地竞品原标题判断买家搜索意图。以当地常用品名和关键区别开头，按选款价值排列功能、参数和套装，数量、容量、上限紧跟对应部件。保留必要连接词，同义去重，不堆词。',
    '用途须有当地搜索依据且影响选款。续航须有本品数据及搜索价值。省去线长、自重、通用操作和空泛修饰。专业用途修饰词译为“专业用”，一般日常用途译为“日常使用”。',
    'coverage 和 roles.term 逐项截取标题连续原文，need 可用体现选款意图的配置或功能，已知关键参数填 parameter，无独立用途则 scene 留空。'
  ],
  points: [
    '写 5–7 条五点描述，每条当地语 80–120 字符（含空格标点）。每条写清一个不同的功能或使用条件，用具体动作说明买家能得到什么结果。按购买影响排序，首条突出关键差异，第六、七条须有独立价值，纯场景最多一条。',
    '每条关联不同的已选 sellingCandidates 项，candidateId 和 factIds 取该项及其实际支持的事实。手工项同样须有依据。随附配件按用途单列或融入对应功能。省去标配、外观凑数、括号补注、下单核对和避免买错的话术。'
  ],
  description: [
    '生成完整详细描述，纯文本，篇幅按需。开头交代已确认的本品品牌、完整型号和用途。逐项覆盖已确认五点，结合已选卖点按操作顺序合并同类主题，写清动作、结果和限制。',
    '有明确随附物品时，单列随箱配件标题并换行，品名 ×数量，未知件数只写品名，附已知规格；用分号分隔，长清单每行约三至四项。排除另购、仅兼容物品和售后、保修、退换、平台保障、链接。',
    '倒数第二段单列使用注意事项，依据本品说明与结构写具体操作、风险，保留警示力度。末段用自然语气表达完成任务的期待或成就感。'
  ]
};

export function writingPrompt(stage, input, format, chineseOnly) {
  const peers = stage === 'title' ? input.competitorTitles : input.peerPassages;
  const language = input.market === 'br' ? '巴西葡萄牙语' : '墨西哥西班牙语';
  return [
    ...rules[stage],
    stage !== 'description' && '正文及中文释义排除本品、竞品及兼容对象的品牌、系列、商业型号及译名，保留有据的通用规格。',
    chineseOnly ? '本次只生成中文稿，采用中文数字格式，只返回 zh 和引用数组。'
      : language + '和中文逐项对应，保留换行。' + listingNumberGuide(input.market),
    '仅以已确认的本品事实写参数、功能及随附关系。用户明确更正优先，保留部位、量值和限制，省略无依据内容。竞品、评论和案例仅供判断需求与写法。',
    peers?.length && '通读全部' + (stage === 'title' ? ' competitorTitles，借鉴当地命名' : ' peerPassages，比较顺序、句式与使用条件') + '，优先目标市场。',
    [input.facts, input.referenceSections, peers].some(rows => rows?.some(row => row.readings?.length)) &&
      '综合每个来源全部 readings 分段和引句。',
    input.referenceSections.length && '按 caseId 对照 referenceSections 原文和 references 借鉴点，仅借鉴当前栏目。',
    input.iterationMethods.length && '按适用条件借鉴 iterationMethods.suggestions，changes 中的历史要求仅供理解当时修改。',
    input.previous && '以 previous 为底稿，按本次反馈修改并保留其他有效内容，无新意见时优化顺序、去重。返回完整稿。',
    '按模板返回。inputIds 填实际使用的输入行 ID（含借鉴的竞品 id 或 sourceId），used 填完整案例借鉴点 ID，usedMethodIds 填复盘 ID，未用填空数组。',
    format.trim(),
    JSON.stringify(input)
  ].filter(Boolean).join('\n');
}
