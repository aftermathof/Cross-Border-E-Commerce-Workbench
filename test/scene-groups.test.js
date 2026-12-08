import test from 'node:test';
import assert from 'node:assert/strict';
import { groupSceneTasks, refreshSceneGroups } from '../skills/competitor-analysis/scripts/scene-groups.js';

const batch = 'current';
const a = '安装多个柜体时要一次对齐几面墙', b = '多面同时投线方便装柜，无需搬动机器';
const different = '调整地板坡度时标出排水方向';
const book = {project:{batch,name:'样品',socialSceneResearch:{batch,scenes:[{scene:a,quote:'original social quote'}]}}};
const peer = {kind:'comparison',batch,dimension:'使用方式',链接:'https://example.test/product'};
const rows = [b,different,b+'；'+different].map(scene=>({...peer,scene}));

test('一次核对完整候选，只存经验证的同义任务组，排除旧批、价格与已拆出的汇总行', async()=>{
  let calls = 0;
  const groups = await groupSceneTasks(book,[...rows,{...peer,dimension:'价格',scene:'不参与'},{...peer,batch:'old',scene:'已过期'}],async prompt=>{
    calls++;
    const {candidates} = JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(candidates.map(x=>x.scene),[a,b,different]);
    return {groups:[[candidates[0].id,candidates[1].id]]};
  });
  assert.deepEqual(groups,{batch,groups:[[a,b]]});
  assert.equal(calls,1);
});

test('模型返回未知、重复编号或服务失败时保留本批已有判定',async()=>{
  for (const groups of [[['s1','s9']],[['s1','s2'],['s2','s3']],[['s1','s1']],[['s1']]]) {
    await assert.rejects(groupSceneTasks(book,rows,async()=>({groups})),/场景/);
  }
  const previous = {batch,groups:[[a,b]]};
  const history = {project:{...book.project,sceneTaskGroups:previous}};
  const failure = async()=>{throw Error('offline')};
  assert.deepEqual(await refreshSceneGroups(history,rows,failure),previous);
  assert.deepEqual(await refreshSceneGroups(book,rows,failure),{batch,groups:[]});
});
