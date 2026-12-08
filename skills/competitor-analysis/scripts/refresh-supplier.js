import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { readProject, commitProject } from '../../../lib/project-workbook.js';
import { askWorkbench } from '../../../lib/workbench-model.js';
import { collectSocialScenes } from '../../social-scenes/scripts/collect.js';
import { supplementQuestions } from '../../../public/js/supplement-questions.js';
import { supplierShortlist } from './supplier-shortlist.js';
import { refreshSceneGroups } from './scene-groups.js';

export async function refreshSupplierQuestions(file,{collect=collectSocialScenes,ask=askWorkbench,progress}={}) {
  const book = await readProject(file);
  const batch = book.project.batch;
  const comparisons = book.sheets['竞品分析'].filter(row=>row.batch===batch && !row.superseded && row.kind==='comparison');
  if (!comparisons.length || book.pendingChanges) throw Error('请先完成当前批次的竞品分析并确认项目变更。');
  const previous = book.project.socialSceneResearch;
  const candidateUrls = previous?.batch===batch ? previous.scenes.map(s=>s.url) : [];
  const research = await collect(book,{ask,progress,candidateUrls});
  const provider = new Set();
  const askDetailed = prompt=>ask(prompt,{timeoutMs:480000,onProvider:name=>provider.add(name)});
  const result = await supplierShortlist(book,comparisons,research,{
    ask:askDetailed,
    candidates:supplementQuestions(book)
  });
  const changed = result.analysis.filter((r,i)=>!isDeepStrictEqual(r,comparisons[i]));
  const project = {...book.project,socialSceneResearch:{...research,batch}};
  const sceneTaskGroups = await refreshSceneGroups({...book,project},result.analysis,askDetailed,progress);
  const updated = await commitProject(file,{expectedRevision:book.revision,source:[...provider].join(' / ') || '重新生成补充资料',
    project:{socialSceneResearch:project.socialSceneResearch,sceneTaskGroups},
    append:{本品资料:[...result.retired,...result.selected],竞品分析:changed}});
  return {project:updated.id,revision:updated.revision,providers:[...provider],questions:supplementQuestions(updated).map(q=>q.supplierQuestion || q.field)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw Error('请提供项目工作簿路径。');
  console.log(JSON.stringify(await refreshSupplierQuestions(process.argv[2],{progress:console.error}),null,2));
}
