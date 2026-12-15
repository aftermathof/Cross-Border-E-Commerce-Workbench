import { exampleDescription, exampleMapping, exampleTerm, exampleTitle } from './fixtures/listing-material.js';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { runWorkbenchCLI } from '../lib/workbench-cli.js';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execute } from '../skills/wo-mercado-workbench/scripts/run.js';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { runWorkbookPython, trashProject } from '../lib/project-workbook.js';

test('新建页的类目候选按市场和中外文首级名称筛选', async t => {
  const server = createWorkbenchApp().listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const options = (market, rootCategory) => {
    const params = new URLSearchParams({ market });
    if (rootCategory !== undefined) params.set('rootCategory', rootCategory);
    return fetch('http://127.0.0.1:' + server.address().port + '/api/v2/category-options?' + params);
  };
  const { roots } = await (await options('br')).json();
  assert.equal(new Set(roots.map(root => root.rootName)).size, roots.length);
  const electronics = roots.find(root => root.rootName === '电子产品、音频和视频');
  const antiques = roots.find(root => root.rootName === '古董和收藏品');
  const [first, second] = await Promise.all([electronics.rootName, antiques.rootLocalName]
    .map(async root => (await (await options('br', root)).json()).leaves));
  assert.deepEqual(first.filter(row => row.categoryName === '电视机').map(row => row.categoryId), ['MLB1002']);
  assert.deepEqual(second.filter(row => row.categoryName === '电视机').map(row => row.categoryId), ['MLB40206']);
  const mexicanRoots = await (await options('mx')).json();
  const { leaves } = await (await options('mx', mexicanRoots.roots[0].rootName)).json();
  assert.ok(leaves.length && leaves.every(row => row.categoryId.startsWith('MLM')));
  assert.equal((await options('br', '不存在的首级')).status, 422);
  assert.equal((await options('us')).status, 400);
});

test('本地采集进程回报建档和暂停，恢复项从工作簿读取', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wb-worker-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const labels = [];
  let projectId;
  const paused = await runWorkbenchCLI({
    action:'create', root, data:{market:'br', category:'MLB5412', price:189, name:'工作流验证'}
  }, {
    attach:dir => { if (dir) writeFileSync(join(dir, 'pause'), '1'); },
    created:id => { projectId = id; },
    progress:label => labels.push(label)
  });
  assert.equal(projectId, paused.id);
  assert.equal(labels[0], '正在建立项目');
  assert.equal(labels.at(-1), '已暂停');
  const saved = await runWorkbenchCLI({action:'refresh', root, file:paused.file});
  assert.equal(saved.project.paused, true);
});

test('回收项目仅允许当前目录内的空闲项目，文件占用时保留原件', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wb-delete-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = '20261130_测试', file = join(root, id + '.xlsx');
  const other = join(root, 'other');
  await mkdir(other);
  await writeFile(file, 'fixture');
  await writeFile(join(root, '~$' + id + '.xlsx'), 'lock');
  await assert.rejects(trashProject(file, other), /项目工作簿/u);
  await assert.rejects(trashProject(file, root), {code: 'WORKBOOK_LOCKED'});
  await access(file);

  let done;
  const server = createWorkbenchApp({ root, run: () => new Promise(resolve => { done = resolve; }) })
    .listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v2/projects/' + encodeURIComponent(id);
  const legacyId = '20261128_旧项目', legacyDir = join(root, legacyId);
  await mkdir(legacyDir);
  await writeFile(join(legacyDir,legacyId + '.xlsx'),'legacy');
  await writeFile(join(root,'其他表格.xlsx'),'other');
  const list = await (await fetch(url.slice(0,url.lastIndexOf('/')))).json();
  assert.deepEqual(list.map(row => row.id).sort(),[legacyId,id]);
  assert.equal(await (await fetch(url + '/download')).text(),'fixture');
  assert.equal(await (await fetch(url.slice(0,url.lastIndexOf('/') + 1) + encodeURIComponent(legacyId) + '/download')).text(),'legacy');
  await writeFile(join(root,legacyId + '.xlsx'),'conflict');
  const afterConflict = await (await fetch(url.slice(0,url.lastIndexOf('/')))).json();
  assert.deepEqual(afterConflict.map(row => row.id).sort(), [legacyId,id]);
  assert.equal((await fetch(url.slice(0,url.lastIndexOf('/') + 1) + encodeURIComponent(legacyId) + '/download')).status,409);
  assert.equal((await fetch(url + '/refresh', { method: 'POST' })).status, 202);
  try {
    assert.equal((await fetch(url, { method: 'DELETE' })).status, 409);
  } finally {
    done({});
  }
});

test('长采集通过 CLI 接续同一来源的已保存断点', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wb-slice-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cursors = [];
  const services = {
    sliceMs: 0,
    cases: async () => ({cases: []}),
    ask: async () => ({ query: 'secador', englishQuery: 'hair dryer' }),
    collect: async ({ source, cursor }) => {
      if (source !== 'bluewhale') return { error: '测试来源暂停', rows: {} };
      cursors.push(cursor);
      return {
        rows: { 蓝鲸候选: [{ id: cursor ? 'second' : 'first' }] },
        cursor: { page: cursor ? 2 : 1 },
        done: !!cursor
      };
    }
  };
  const first = await execute(
    { action: 'create', root, data: { market: 'br', category: 'MLB5412', name: '接续', price: 189 } },
    root,
    services
  );
  assert.equal(first.continuationSource, 'bluewhale');
  const final = await execute(
    { action: 'resumeSource', root, file: first.file, data: { source: first.continuationSource } },
    root,
    services
  );
  assert.deepEqual(cursors, [null, { page: 1 }]);
  assert.equal(final.sheets['蓝鲸候选'].length, 2);
  assert.equal(final.continuationSource, undefined);
});

test('新版工作流保留失败来源并在补资料、标题、五点处等待确认', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'wb-flow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seen = [];
  const services = {
    collectSocialScenes:async()=>({scenes:[],coverage:[]}),
    collect: async ({ source }) => {
      seen.push(source);
      if (source === 'amazon') return { error: '\u001b[31m需要登录\u001b[0m', rows: {}, done: false };
      return {
        rows: {
          [source === 'suggestions' ? '关键词' : source === 'mercado' ? '官网竞品' : '蓝鲸候选']: [
            { id: source, 商品ID: source === 'suggestions' ? undefined : 'MLB999888', 平台: source === 'mercado' ? '美客多' : undefined,
              标题: 'Secador', 详细描述: source === 'mercado' ? 'Secagem prática para o dia a dia.' : undefined, 来源: source }
          ]
        },
        cursor: { page: 1 },
        done: true
      };
    },
    ask: async (prompt, options) => {
      if (prompt.includes('所有候选关键词的语义同义关系')) return {groups:[]};
      if (prompt.includes('识别商品标题中实际出现的商业品牌'))
        return {identified:[{index:0,terms:[]}]};
      if (prompt.includes('# 补充本品资料'))
        return {questions:[{field:'电压',supplierQuestion:'额定电压是多少伏？',decisionImpact:'决定家用插座是否适配。',comparisonKeys:['C1']}]};
      if (prompt.includes('提供本地语言')) return { query: 'secador', englishQuery: 'hair dryer' };
      if (prompt.includes('归纳竞品差异'))
        return {
          needs:[{key:'N1',scene:'日常吹发',need:'接家用电源',sources:[{productKey:'P1',quote:'dia a dia'}]}],
          missing: [{ productKey:'P1',sceneKey:'N1', dimension:'电压', field:'电压',supplierQuestion:'额定电压是多少伏？',decisionImpact:'决定家用插座是否适配。' }],
          analysis: [{ productKey:'P1',sceneKey:'N1', dimension:'电压', competitorValue:'未披露', impact:'电源兼容性', finding:'双方供电规格待核实' }]
        };
      if (prompt.includes('根据用户刚确认的本品资料')) {
        const id=JSON.parse(prompt.slice(prompt.indexOf('[{"id":')).split('\n来源规则')[0])[0].id;
        return {updates:[{id,ownValue:'220 V',impact:'适用 220 V 电源',finding:'竞品电压未披露'}]};
      }
      if (prompt.includes('从竞品原文中的场景和操作出发'))
        return { terms: [exampleTerm('secador',{sourceKeys:['K1']})] };
      if (prompt.includes('为用户确认的词组补全分层和标题适用依据'))
        return {terms:[exampleTerm('portátil',{layer:'补充词'})]};
      if (prompt.includes('为用户另加的卖点匹配')) {
        const input=JSON.parse(prompt.split('\n').find(line=>line.startsWith('{"directions":')));
        const fact=input.facts.find(f=>f.value.includes('220 V'));
        return {matches:input.directions.map(d=>({number:d.number,quotes:fact?[{factId:fact.id,quote:'220 V'}]:[]}))};
      }
      if (prompt.includes('核验候选卖点与本品原文')) return {supported:JSON.parse(prompt.split('\n').find(line=>line.startsWith('[{"number":'))).map(c=>c.number)};
      if (prompt.includes('提取本批卖点候选')) {
        assert.equal(options.timeoutMs, 480000);
        const material = JSON.parse(prompt.split('\n').findLast(x => x.startsWith('{"product":')));
        return {candidates:[...['功率','冷风','调速','挂环','集风嘴'].map((feature,i) => ({
          ...exampleMapping(feature, i===0?'1600W':feature), themeKey:feature, point:feature, feature,
          benefit:['吹干头发','切换冷风整理头发','根据需要调节风量','便于悬挂收纳','集中风向'][i], factIds:[material.facts[0].id],
          priority:2, reason:'产品报告载明此项功能'})), {
          ...exampleMapping('风速选择',''), themeKey:'风速使用', point:'本品是否支持调节风速？',
          feature:'调速', benefit:'选择出风强度', factIds:[], reason:'等待用户取舍'
        }]};
      }
      if (prompt.includes('JSON {points:[{text,zh,type:')) {
        const material = JSON.parse(prompt.split('\n').findLast(x => x.startsWith('{"product":')));
        assert.ok(!material.keywords.some(k => k.term === 'portátil'));
        assert.ok(!material.sellingCandidates.some(row=>row.point==='本品支持调节风速'));
        const manual = material.sellingCandidates.find(row => row.point === '补充电压适配');
        assert.ok(!material.facts.some(row=>row.field==='用户勾选确认的卖点'));
        assert.equal(manual.manual, true);
        return {
          points: [...material.sellingCandidates.filter(row => !row.manual).slice(0,4), manual].map((row,i) => ({
            text: 'Utilização ' + i + ' durante o uso diário para obter o resultado desejado de acordo com a tarefa escolhida.',
            zh: '使用方法',
            candidateId:row.id, factIds:row.factIds,
            type: '使用方式'
          }))
        };
      }
      if (prompt.includes('标题 170–200')) {
        const material = JSON.parse(prompt.split('\n').findLast(x => x.startsWith('{"product":')));
        assert.ok(material.keywords.some(row=>row.term==='portátil'));
        return exampleTitle;
      }
      if (prompt.includes('生成完整详细描述')) {
        const material = JSON.parse(prompt.split('\n').findLast(x => x.startsWith('{"product":')));
        assert.deepEqual(material.referenceSections, [{
          caseId: 'mercadolibre:MLB12345678', platform: 'mercadolibre',
          section: 'Descrição', excerpt: 'Para uso diário.\n\nConfira a voltagem antes da compra.'
        }]);
        assert.equal(material.references[0].id, 'mercadolibre:MLB12345678/P1');
        assert.equal(material.sellingCandidates.length, 5);
        assert.equal(material.peerPassages.length,1);
        assert.equal(material.peerPassages[0].section,'Descrição');
        assert.equal(material.peerPassages[0].excerpt,'Secagem prática para o dia a dia.');
        assert.ok(!JSON.stringify(material.referenceSections).includes('Título do concorrente'));
        if (!prompt.includes('请修正以下问题')) return { text: '<b>Secador de cabelo.</b>', zh: '吹风机。' };
        assert.match(prompt, /纯文本/);
        return { ...exampleDescription, used: ['mercadolibre:MLB12345678/P1'] };
      }
      throw Error('未预期的提示 ' + prompt.slice(0, 40));
    },
    cases: async (action, data) => ({
      cases: action === 'select' && data.stage === 'description' ? [{
        id: 'mercadolibre:MLB12345678', market: 'br', platform: 'mercadolibre',
        title: 'Título do concorrente', url: 'https://produto.mercadolivre.com.br/MLB-12345678-secador',
        bullets: ['Ponto do concorrente'], description: 'Para uso diário.\n\nConfira a voltagem antes da compra.',
        points: [{ id: 'P1', text: '前置说明购买条件', scope: '有电压适配要求', stages: ['description'] }]
      }, {
        id: 'mercadolibre:MLB23456789', market: 'br', platform: 'mercadolibre',
        title: 'Sem descrição', bullets: ['其他栏目中的内容'], description: '',
        points: [{ id: 'P1', text: '无正文的旧借鉴点', scope: '通用', stages: ['description'] }]
      }] : []
    })
  };
  let b = await execute(
    {
      root,
      action: 'create',
      data: { market: 'br', category: 'MLB5412', name: '测试', price: 199, facts: '1600W，支持冷风、调速，带挂环和集风嘴。' }
    },
    null,
    services
  );
  const run = async (action, data = {}) => execute({ action, root, file: b.file, data }, null, services);
  assert.equal(b.project.flow, 'collection');
  assert.deepEqual(seen, ['bluewhale', 'mercado', 'amazon']);
  b = await run('skip', { source: 'amazon' });
  assert.equal(b.project.flow, 'awaitingSupplement');
  assert.ok(!b.stages.keywords);
  b = await run('collect');
  assert.equal(b.project.flow, 'awaitingSupplement');
  await assert.rejects(run('confirm',{stage:'keywords'}),/先完成补充/);
  const missing = b.sheets['本品资料'].find((r) => r.confirmed === false);
  b = await run('supply', { answers: { [missing.id]: '220 V' } });
  assert.equal(b.project.flow, 'keywords');
  await assert.rejects(run('write', { stage: 'points' }), /先确认/);
  b = await run('confirm', { stage: 'keywords', terms: ['secador', 'portátil'] });
  assert.ok(b.sheets['关键词'].find((x) => x.term === 'portátil'));
  for (const s of ['title', 'selling', 'points', 'description']) {
    if (s !== 'selling') {
      b = await run('write', { stage: s });
      assert.equal(b.stages[s].status, 'draft');
    } else {
      assert.equal(b.stages.selling.status, 'draft');
    }
    b = await run('confirm', s === 'selling' ? {
      stage:s, candidateIds:b.sheets.卖点提取.filter(row => row.point !== '集风嘴').map(row=>row.id),
      additionalPoints:['补充电压适配', ' 补充电压适配 ']
    } : { stage: s });
    assert.equal(b.stages[s].status, 'confirmed');
    if (s === 'title') {
      assert.equal(b.project.flow, 'selling');
      assert.equal(b.sheets.卖点提取.filter(row => row.active).length, 5);
      const visible = await runWorkbookPython('-c', [
        'import sys,json,openpyxl; wb=openpyxl.load_workbook(sys.argv[1],read_only=True); ' +
        'ws=wb["卖点提取"]; cells=list(ws.values); col=cells[0].index("候选卖点"); ' +
        'print(json.dumps([ws.sheet_state,[r[col] for r in cells[1:]]]))', b.file]);
      assert.equal(visible[0], 'visible');
      assert.deepEqual(visible[1], ['功率','冷风','调速','挂环','集风嘴']);
      assert.equal(b.sheets.五点.length, 0);
    }
  }
  assert.equal(b.project.flow, 'complete');
  assert.equal(b.sheets.详细描述.find(row => row.id === 'current').text, exampleDescription.text);
  assert.equal(b.sheets.卖点提取.filter(row => row.manual && row.active).length, 1);
  assert.ok(!b.sheets.卖点提取.some(row=>row.point==='本品是否支持调节风速？'));
  assert.equal(b.sheets.卖点提取.find(row => row.point === '集风嘴').active, false);
  assert.ok(b.sheets.五点[0].points.some(point => point.candidateId.includes('/selling/manual/')));
  assert.deepEqual(b.sheets['案例引用'].filter(r => r.stage === 'description').map(r => [r.caseId,r.pointId]),
    [['mercadolibre:MLB12345678','P1']]);
  assert.ok(b.sheets['采集进度'].some((r) => r.status === 'skipped'));
  const completedCalls = seen.length;
  for (const action of ['retry','collect','skip','resumeSource']) {
    await assert.rejects(run(action, {source:'amazon'}), /已定稿/);
  }
  assert.equal(seen.length, completedCalls);
  const reopened = await run('refresh');
  assert.equal(reopened.revision,b.revision);
  assert.deepEqual(reopened.sheets['采集进度'],b.sheets['采集进度']);
  assert.ok(b.sheets['版本记录'].length > 10);
});
