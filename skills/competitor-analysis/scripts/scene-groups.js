import { isPriceDimension } from '../../../public/js/price-fields.js';

const plain = value => typeof value === 'string' ? value.trim() : '';
const clauseKey = value => value.normalize('NFKC').replace(/[\s。！？!?]+/gu,'').toLowerCase();

export async function groupSceneTasks(book, analysis, ask) {
  const {batch, socialSceneResearch} = book.project;
  const scenes = new Map();
  function add(scene, source, quote) {
    const text = plain(scene);
    if (text && !scenes.has(text)) scenes.set(text, {scene:text, source, quote:plain(quote).slice(0,350)});
  }
  if (socialSceneResearch?.batch === batch) {
    for (const row of socialSceneResearch.scenes || []) add(row.scene,'社媒',row.quote);
  }
  for (const row of analysis) {
    if (row.batch !== batch || row.kind !== 'comparison' || row.superseded || isPriceDimension(row.dimension || row.topic)) continue;
    const citation = row.sceneEvidence?.find(entry=>entry.quote && (entry.source || row.链接));
    if (citation || row.链接) add(row.scene,'竞品',citation?.quote);
  }
  const single = new Set([...scenes.keys()].filter(s=>!/[;；]/u.test(s)).map(clauseKey));
  const candidates = [...scenes.values()].filter(({scene})=>{
    const parts = scene.split(/[;；]/u).map(clauseKey).filter(Boolean);
    return parts.length < 2 || !parts.every(part=>single.has(part));
  }).map((entry,index)=>({id:'s'+(index+1), ...entry}));
  if (candidates.length < 2) return {batch, groups:[]};
  const result = await ask([
    '将下列商品使用场景中实质相同的买家任务归为同一组，用中文场景和原话核对。跨社媒和竞品、不同商品、改写语序或换同义词也可能是同一任务。',
    '只合并可互相替代的使用场景：买家要完成的动作、目的和影响决策的使用条件一致。一个从操作写起，另一个把同一操作省去的步骤写出来，两者仍可能是同一项任务。仅同类目、同功能、同地点或相同原文链接不足以合并。',
    '不同对象、限制、距离或工况会改变任务时分开。提问、亲历结果、正反体验有实质差别时也分开。只有部分重叠或无法确定时保留独立。每组所有成员须两两等价，不可仅靠中间成员串接。',
    '仅返回 JSON {"groups":[["s1","s4"]]}。只列两条及以上的重复组，独有场景不列。成员只可使用输入 id，每个 id 至多出现一次。',
    JSON.stringify({product:book.project.name,candidates})
  ].join('\n'));
  if (!Array.isArray(result?.groups)) throw Error('场景去重未返回分组列表。');
  const byId = new Map(candidates.map(({id,scene})=>[id,scene]));
  const seen = new Set();
  const groups = result.groups.map(group=>{
    if (!Array.isArray(group) || group.length < 2) throw Error('重复场景组至少需要两个成员。');
    return group.map(id=>{
      if (!byId.has(id) || seen.has(id)) throw Error('场景分组引用了未知或重复的编号。');
      seen.add(id);
      return byId.get(id);
    });
  });
  return {batch, groups};
}

export async function refreshSceneGroups(book, analysis, ask, progress) {
  try {
    return await groupSceneTasks(book,analysis,ask);
  } catch (error) {
    await progress?.('同义场景核对未完成，本次沿用已核实的分组并按文字去重。'+error.message);
    const saved = book.project.sceneTaskGroups;
    return saved?.batch === book.project.batch ? saved : {batch:book.project.batch,groups:[]};
  }
}
