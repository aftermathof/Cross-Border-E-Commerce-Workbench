import { exampleDescription, exampleDescriptionMX, exampleMapping, exampleTerm, exampleTitle } from './fixtures/listing-material.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate as title } from '../skills/title-generation/scripts/validate.js';
import { evaluate as bullets, verifySpecifications } from '../skills/five-point-writing/scripts/validate.js';
import { evaluate as detail } from '../skills/detailed-description/scripts/validate.js';
import { askWorkbench, hydrogenFailure } from '../lib/workbench-model.js';

import { readWritingSections, peerSections } from '../skills/competitor-analysis/scripts/listing-passages.js';

test('超长栏目逐段读取，同一主题下每个商品和每段尾句均进入最终上下文', async () => {
  const rows = Array.from({length:8}, (_,i)=>({id:'ml-'+i,平台:'美客多',页面要点:['要点'+i],
    详细描述:('原文'+i).repeat(3300)+'第'+i+'件末句'}));
  rows.push({id:'us',平台:'Amazon',页面要点:['真实美国站要点'],详细描述:'非采集栏目'});
  const sections = peerSections(rows,'description','br');
  assert.equal(sections.length,8);
  assert.equal(peerSections(rows,'points','br').length,9);
  const received = new Map();
  let calls = 0;
  const readings = await readWritingSections(sections,'excerpt','本品用途',async prompt=>{
    calls++;
    const {passages} = JSON.parse(prompt.split('\n').at(-1));
    for (const part of passages) received.set(part.sourceId,(received.get(part.sourceId) || '')+part.text);
    return {readings:passages.map(p=>({number:p.number,summary:'本段最后内容',quotes:[p.text.slice(-8)]}))};
  });
  assert.ok(calls>1 && calls<=3);
  const duplicates=Array.from({length:8},(_,i)=>({...sections[0],sourceId:'same-'+i}));
  let chars=0;
  const shared=await readWritingSections(duplicates,'excerpt','商品',async prompt=>{
    const {passages}=JSON.parse(prompt.split('\n').at(-1));
    chars+=passages.reduce((sum,p)=>sum+p.text.length,0);
    return {readings:passages.map(p=>({number:p.number,summary:'共同要点',quotes:[p.text.slice(-8)]}))};
  });
  assert.equal(chars,sections[0].excerpt.length);
  assert.deepEqual(shared.map(row=>row.sourceId),duplicates.map(row=>row.sourceId));
  assert.ok(shared.every(row=>row.readings.at(-1).quotes[0].endsWith('第0件末句')));
  for (const [i,row] of sections.entries()) {
    assert.equal(received.get(row.sourceId),rows[i].详细描述);
    assert.equal(readings[i].sourceId,row.sourceId);
    assert.ok(readings[i].readings.at(-1).quotes[0].endsWith('第'+i+'件末句'));
  }
  await assert.rejects(readWritingSections(sections,'excerpt','商品',async()=>({readings:[]})),/未读完/);
});

test('新标题核对品名、选购需求及实际采用的场景短语',()=>{
  const material={product:{name:'Secador'},keywords:[{layer:'属性',placement:'标题'},{layer:'场景',placement:'标题'}]};
  assert.equal(title(exampleTitle,material).count,199);
  for (const coverage of [{...exampleTitle.coverage,scene:'编造的场景'},{...exampleTitle.coverage,need:'防过热'}])
    assert.throws(()=>title({...exampleTitle,coverage},material),/coverage/);
});

test('勾选场景词不强制标题写用途，已知关键规格仍可用于选型',()=>{
  const facts=[{field:'铭牌电压',value:'220 V'}];
  const scene={term:'para uso doméstico',fit:'可采用',placement:'详细描述',layer:'场景'};
  const material={product:{name:'Secador'},facts,keywords:[scene]};
  const without=(field)=>({...exampleTitle,coverage:{...exampleTitle.coverage,[field]:''}});
  assert.equal(title(without('scene'),material).text,exampleTitle.text);
  assert.throws(()=>title(without('parameter'),material),/coverage.parameter/);
  const onlyBackground={product:material.product,keywords:[{...scene,active:false},{...scene,fit:'待核实'}],
    facts:[{field:'铭牌电压',value:'未知'},{field:'电源线长度',value:'18 cm'}]};
  const genericTitle = {...exampleTitle, text:exampleTitle.text.replace('220 V','suave'), zh:'家用吹风机'};
  assert.equal(title({...genericTitle,coverage:{product:'Secador',need:'secar os fios'}},onlyBackground).count,199);
});

test('中文词组对应标题中的连续原文，旧生成结果可使用确认过的关键词释义', () => {
  const raw = { text: 'Ventilador '.padEnd(198, 'a'), zh: '桌面风扇' };
  const kws = { keywords: [{ term: 'Ventilador', zh: '风扇' }] };
  assert.deepEqual(title(raw, kws).roles, [{ term: 'Ventilador', zh: '风扇' }]);
  const ordinary={text:'Ventilador profissional '.padEnd(198,'a'),zh:'专业用风扇',roles:[{term:'profissional',zh:'认证工业级'}]};
  assert.deepEqual(title(ordinary,{}).roles,[{term:'profissional',zh:'专业用'}]);
  assert.throws(
    () => title({ ...raw, roles: [{ term: 'inexistente', zh: '不存在' }] }, { keywords: [] }),
    /词组/
  );
});

test('五点保留类型和各条事实编号，允许 5–7 条核心卖点，拒绝竞品编号或重复收益', () => {
  const facts = [{ id: 'self', field: '档位', value: '可调' }];
  const points = [
    'Ajuste o ângulo',
    'Escolha a velocidade',
    'Use sobre a mesa',
    'Guarde após o uso',
    'Confira a entrada'
  ].map((text) => ({ text: text + ' durante o uso diário para obter o resultado desejado de acordo com a tarefa escolhida.', zh: '操作说明', type: '使用方式', factIds: ['self'] }));
  assert.deepEqual(bullets({ points }, { facts }).points[1].factIds, ['self']);
  assert.equal(bullets({ points: [...points, { text: 'Limpe o filtro após o uso para retirar a poeira que ficou acumulada na entrada de ar.', zh: '清洁滤网', type: '使用方式', factIds: ['self'] }] }, { facts }).points.length, 6);
  const seven = [...points, { text: 'Limpe o filtro após o uso para retirar a poeira que ficou acumulada na entrada de ar.', zh: '清洁滤网', type: '使用方式', factIds: ['self'] },
    { text: 'Desligue após usar e aguarde o aparelho esfriar antes de guardá-lo no local escolhido.', zh: '用后关闭', type: '使用方式', factIds: ['self'] }];
  assert.equal(bullets({ points: seven }, { facts }).points.length, 7);
  assert.throws(() => bullets({ points: points.slice(0, 4) }, { facts }), /5–7/);
  assert.throws(() => bullets({ points: [...seven, { ...seven[0], text: 'Confira a base' }] }, { facts }), /5–7/);
  assert.throws(
    () => bullets({ points: [...points.slice(0, 4), { ...points[4], factIds: ['competitor'] }] }, { facts }),
    /事实/
  );
  assert.throws(() => bullets({ points: [...points.slice(0, 4), points[0]] }, { facts }), /重复/);
});

test('中文、巴葡和墨西哥西语五点均拒绝购前核实、括号注释和避免买错',()=>{
  const good=['Alinhe os azulejos','Ajuste a altura','Use a trava','Marque na parede','Prenda o suporte']
    .map(text=>({text,zh:'可沿基准线对齐瓷砖。',type:'使用方式'}));
  for(const bad of [{text:'Evite comprar o modelo errado'},{text:'Evita comprar el modelo equivocado'},
    {text:'Verifique a cor antes de comprar'},{zh:'避免因型号名称误解光线颜色而买错'},
    {zh:'绿色激光（仅外壳为蓝色）'},{zh:'需先核实电池规格'}]) {
    assert.throws(()=>bullets({points:[{...good[0],...bad},...good.slice(1)]}),/实际使用价值/);
  }
});

test('详细描述按原顺序拼接双语自然段，对发布正文执行独立校验', () => {
  const sections = [
    { text: 'Ajustá '.repeat(100).trim(), zh: '适合桌面。' },
    { text: 'Posición '.repeat(100).trim(), zh: '选择角度。' }
  ];
  assert.deepEqual(detail({ sections }), {
    text: sections.map(part => part.text).join('\n\n'),
    zh: '适合桌面。\n\n选择角度。'
  });
  const short = {text:'¡Qué bien quedan las juntas alineadas!', zh:'砖缝对齐后真漂亮！'};
  assert.deepEqual(detail(short, {market:'mx'}), short);
  assert.throws(() => detail({ sections: [{ text: '<div>Compra aquí</div>', zh: '立即购买。' }] }), /纯文本/);
  assert.throws(() => detail({ text: 'Para el escritorio.', zh: '桌面。\n\n第二段。' }), /段落/);
});

test('墨西哥和巴西详情各用当地语种，单个外文商品名不改变语种判断', () => {
  const spanish = {...exampleDescriptionMX, text: 'Modelo “Secador de cabelo”. ' + exampleDescriptionMX.text};
  assert.equal(detail(spanish,{market:'MX'}).text, spanish.text);
  assert.equal(detail(exampleDescription,{market:'BR'}).text, exampleDescription.text);
  assert.throws(()=>detail(exampleDescription,{market:'MX'}), /墨西哥.*西班牙语/);
  assert.throws(()=>detail(spanish,{market:'BR'}), /巴西.*葡萄牙语/);
});

test('发布规格按市场校验千位和小数，保留证据、型号和版本号', () => {
  for (const [market, correct, wrong] of [
    ['br', '1.200,5 kg e 1,3 kg', '1,200.5 kg e 1.3 kg'],
    ['mx', '1,200.5 kg y 1.3 kg', '1.200,5 kg y 1,3 kg']
  ]) {
    const description = text => detail({sections:[{text:'Modelo ABC-5.3 con Bluetooth 5.3, ' + text + '\n' + 'Texto '.repeat(200).trim(),zh:'产品规格。'}]}, {market});
    assert.ok(description(correct));
    assert.throws(() => description(wrong), /请核对数值/);
    assert.throws(() => description('1200 kg'), /请核对数值/);
    assert.throws(() => description(market === 'br' ? '-1.3 °C' : '-1,3 °C'), /请核对数值/);
    assert.throws(() => description(market === 'br' ? '1.3 litros' : '1,3 litros'), /请核对数值/);
    const facts = [{field:'重量',value:'1200.5 kg / 1.3 kg'}];
    const before = JSON.stringify(facts);
    verifySpecifications({text:correct,zh:'1200.5 千克，1.3 千克'}, {facts,market});
    assert.equal(JSON.stringify(facts), before);
  }
  assert.throws(() => verifySpecifications({text:'1 kW',zh:''},{market:'mx',facts:[{value:'1000 W'}],preserveUnits:true}), /复核规格/);
  assert.throws(() => verifySpecifications({text:'1.200 kg',zh:''},{market:'br',facts:[{value:'1.200 kg'}]}), /复核规格/);
  assert.doesNotThrow(() => verifySpecifications({text:'1.200 kg',zh:''},{market:'br',facts:[{value:'1.200 kg',numberLocale:'pt-BR'}]}));
  assert.throws(() => verifySpecifications({text:'1,200 kg',zh:''},{market:'br',facts:[{value:'1.200 kg',numberLocale:'pt-BR'}]}), /复核规格/);
});

test('跨市场规格只从本品和已确认上游核对，支持中文单位、量纲换算和明确范围', () => {
  const material = {
    facts: [
      { field: '调节范围', value: '10–20厘米' },
      { field: '功率（W）', value: '1500' }
    ],
    title: { text: 'Modo USB 5 V', zh: 'USB 5伏' },
    analysis: [{ finding: '竞品 1800 W' }]
  };
  verifySpecifications({ text: '100 mm, 200 mm, 1,5 kW, 5 V', zh: '10厘米、20厘米、1500瓦、5伏' }, material);
  assert.throws(() => verifySpecifications({ text: '1800 W', zh: '1800瓦' }, material), /规格/);
});

test('标题和详情按版本保存引用，详情遇到网络问题由 Codex 继续', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { createProject, commitProject } = await import('../lib/project-workbook.js');
  const { execute } = await import('../skills/mercado-workbench/scripts/run.js');
  const root = await mkdtemp(join(tmpdir(), 'wb-category-methods-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [stage, sheet, copy] of [['title','标题',exampleTitle], ['description','详细描述',exampleDescription]]) {
    const book = await createProject({market:'br', category:'MLB5412', price:99, name:'吹风机', projectsDir:root,
      facts:[{field:'铭牌电压', value:'220 V', confirmed:true}]});
    const prior = stage === 'title' ? ['keywords'] : ['keywords','title','selling','points'];
    await commitProject(book.file, {expectedRevision:book.revision, project:{flow:stage},
      stages:Object.fromEntries(prior.map(name => [name,{status:'confirmed'}])),
      append:{关键词:[{id:'keyword',batch:book.project.batch,...exampleTerm('Secador de cabelo')}],
        官网竞品:[{id:'peer-title',商品ID:'MLB123456',平台:'美客多',站点:'BR',标题:'Secador de cabelo com difusor',batch:book.project.batch},
          {id:'old-title',商品ID:'MLB654321',平台:'美客多',站点:'BR',标题:'Título antigo',batch:'old'}],
        ...(stage === 'description' && {标题:[{id:'current',text:exampleTitle.text,version:'title-v1'}],
          五点:[{id:'current',text:'Uso após o banho',version:'points-v1'}]})}});
    const versions = [];
    for (const revision of [false, true]) {
      const methodId = stage + (revision ? '-new' : '-initial');
      const progress = [];
      const generate = async prompt => {
        const material = JSON.parse(prompt.split('\n').findLast(line => line.startsWith('{"product":')));
        assert.deepEqual(material.iterationMethods.map(m=>m.id),[methodId]);
        assert.equal(material.categoryRules,undefined);
        assert.doesNotMatch(prompt,/蓝鲸属于参考数据|划线原价|离线校验|SKILL\.md/);
        if (stage==='title') assert.doesNotMatch(prompt,/倒数第二段|写全品牌|随箱配件标题/);
        assert.equal(Boolean(material.previous),revision);
        if (stage==='title') assert.deepEqual(material.competitorTitles,[{id:'peer-title',platform:'美客多',market:'BR',title:'Secador de cabelo com difusor'}]);
        return {...copy,usedMethodIds:revision ? [methodId] : [],...(stage==='title' && {inputIds:['peer-title']})};
      };
      const result = await execute({action:'write',file:book.file,root,data:{stage,feedback:revision ? '调整写法' : ''}}, null, {
        cases:async (action, query) => {
          assert.deepEqual([action, query.market, query.categoryId, query.stage], ['select','br','MLB5412', stage]);
          return {cases:[],methods:[{id:methodId,stage,caseId:'case',projectId:'earlier',version:'v1',changes:[],suggestions:['先写用途']}]};
        },
        onProgress:label=>progress.push(label),
        ask:stage==='title' ? generate : (prompt,options) => askWorkbench(prompt,options,{
          hydrogen() { throw hydrogenFailure(null,'There was a network issue connecting to the server, please try again.',480000); },
          codex:generate
        })
      });
      if (stage==='description') {
        assert.ok(progress.some(label=>label.includes('Codex')));
        assert.ok(progress.every(label=>!label.includes('调用失败') && !label.includes('额度不足')));
        assert.equal(result.sheets.详细描述.find(row=>row.id==='current').text,copy.text);
      }
      const version = result.sheets[sheet].find(row => row.id === 'current').version;
      assert.ok(!versions.includes(version));
      versions.push(version);
      if (stage==='title') assert.ok(result.stages.title.inputs.includes('官网竞品:peer-title'));
      const refs = result.sheets.案例引用.filter(row => row.stage === stage && row.kind === 'iterationMethod');
      assert.deepEqual(refs.map(row => [row.version,row.methodId]), revision ? [[version,methodId]] : []);
    }
  }
});

test('写作入口读取五点方法和模板，隔离旧批材料，错误引用修正后按版本落表', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { createProject, commitProject } = await import('../lib/project-workbook.js');
  const { execute } = await import('../skills/mercado-workbench/scripts/run.js');
  const root = await mkdtemp(join(tmpdir(), 'wb-copy-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let book = await createProject({
    market: 'br',
    category: 'MLB5412',
    price: 99,
    name: '纸面样品',
    projectsDir: root,
    facts: ['角度可调','风速三档','卡扣安装','送风模式可选','桌面底座'].map(value => ({field: value, value, confirmed:true}))
  });
  const factId = book.sheets.本品资料[0].id;
  book = await commitProject(book.file, {
    expectedRevision: book.revision,
    project: { flow: 'points' },
    append: {
      标题: [{ id: 'current', version: 'title-v1', text: 'Ventilador de mesa', zh: '桌面风扇' }],
      卖点提取: book.sheets.本品资料.slice(0, 5).map((fact, index) => ({
        id: 'selected-' + index, batch: book.project.batch, rank: index + 1, point: fact.value, themeKey: fact.value,
        factIds: [fact.id], active: true, userSelected: true
      })),
      官网竞品: [
        { id: 'local', batch: book.project.batch, 商品ID: 'MLB100', 平台: '美客多', 页面要点: ['Ajuste o fluxo', 'Limpe a grade'] },
        ...Array.from({length:6},(_,i)=>({id:'peer-'+i,batch:book.project.batch,商品ID:'MLB20'+i,平台:'美客多',
          页面要点:['要点 A','要点 B','要点 C','要点 D','要点 E','完整原文'.repeat(120)+'末句-'+i]})),
        { id: 'old-rival', batch: 'old', 平台: '美客多', 页面要点: ['Old bullets'] }
      ],
      竞品分析: [
        { id: 'old', batch: 'old', finding: '仅限别批证据' },
        { id: 'obs', batch: book.project.batch, finding: '买家问调节方式' }
      ]
    },
    stages: { keywords: { status: 'confirmed' }, title: { status: 'confirmed' }, selling: { status: 'confirmed' } }
  });
  let attempts = 0;
  const services = {
    cases: async (op, query) => {
      assert.deepEqual([op, query.market, query.categoryId, query.stage], ['select', 'br', 'MLB5412', 'bullets']);
      return {
        methods: [{id:'M1', caseId:'a', projectId:'earlier', version:'published', stage:'bullets', changes:['先说用途'], suggestions:['对应买家问题']},
          {id:'M2', stage:'title'}],
        cases: [{ id: 'a', platform: 'mercadolibre', title: '参考风扇', bullets: ['Uso sobre a mesa'],
          description: 'Texto de descrição',
          points: [{ id: 'p', text: '先说用途', scope: '可调节商品', stages: ['bullets'] }] },
        { id: 'b', platform: 'mercadolibre', bullets: ['Ajuste o ar', 'Limpe após o uso'] }]
      };
    },
    ask: async (prompt) => {
      if (prompt.includes('核验候选卖点与本品原文')) return {supported:JSON.parse(prompt.split('\n').find(line=>line.startsWith('[{"number":'))).map(c=>c.number)};
      const material = JSON.parse(prompt.split('\n').findLast(x => x.startsWith('{"product":')));
      if (prompt.includes('提取本批卖点候选')) {
        return {candidates: material.facts.map(f => ({...exampleMapping(f.value,f.value),themeKey:f.value, point:f.value, feature:f.value,
          benefit:'使用时支持' + f.value, priority:2, reason:'本品已确认', factIds:[f.id]}))};
      }
      attempts++;
      assert.deepEqual(material.iterationMethods.map(row => row.id), ['M1']);
      assert.deepEqual(material.referenceSections, [{
        caseId: 'a', platform: 'mercadolibre', section: '页面要点', excerpt: 'Uso sobre a mesa'
      }, {
        caseId: 'b', platform: 'mercadolibre', section: '页面要点', excerpt: 'Ajuste o ar\nLimpe após o uso'
      }]);
      assert.equal(material.peerPassages.length,7);
      assert.equal(material.peerPassages.find(row=>row.sourceId==='local').excerpt,'Ajuste o fluxo\nLimpe a grade');
      assert.ok(material.peerPassages.every(row=>row.section==='页面要点'));
      assert.ok(material.peerPassages.find(row=>row.sourceId==='peer-5').excerpt.endsWith('完整原文'.repeat(120)+'末句-5'));
      assert.match(prompt, /每条写清一个不同的功能或使用条件/);
      assert.match(prompt, /pt-BR 发布稿.*1\.200,5 kg、1,3 kg/);
      assert.doesNotMatch(prompt, /Escolha entre três inclinações/);
      assert.match(prompt, /"factIds": \[/);
      assert.match(prompt, /巴西葡萄牙语/);
      assert.ok(prompt.includes('先说明调节方式') && !prompt.includes('仅限别批证据'));
      return {
        points: [
          'Ajuste a posição',
          'Selecione a velocidade',
          'Confira o encaixe',
          'Escolha o modo',
          'Posicione a base'
        ].map((text,i) => ({ text: text + ' durante o uso diário para obter o resultado desejado de acordo com a tarefa escolhida.', zh: '操作说明', type: '使用方式', candidateId:material.sellingCandidates[i].id,
          factIds: material.sellingCandidates[i].factIds })),
        inputIds: [factId, 'obs'],
        used: ['a/p'], usedMethodIds:[attempts === 1 ? 'unknown' : 'M1']
      };
    }
  };
  const write = feedback => execute({action:'write', file:book.file, root, data:{stage:'points', feedback}}, null, services);
  const saved = await write('先说明调节方式');
  assert.equal(attempts, 2);
  assert.equal(saved.stages.points.status, 'draft');
  assert.equal(saved.stages.points.inputs.filter(id => id.startsWith('卖点提取:')).length, 5);
  assert.equal(saved.sheets.卖点提取.filter(row => row.active).length, 5);
  assert.ok(
    saved.stages.points.inputs.includes('标题:current') && saved.stages.points.inputs.includes('竞品分析:obs')
  );
  const version = saved.sheets.五点.find((r) => r.id === 'current').version;
  assert.deepEqual(saved.sheets.案例引用.filter(r => r.version === version && r.kind === 'iterationMethod')
    .map(r => [r.methodId,r.sourceVersion]), [['M1','published']]);
  assert.ok(
    saved.sheets.案例引用.some((r) => r.version === version && r.caseId === 'a' && r.pointId === 'p')
  );
  await assert.rejects(
    execute({ action: 'write', file: book.file, root, data: { stage: 'description' } }, null, {}),
    /先确认/
  );
  const revised = await write('先说明调节方式，再补使用场景');
  const revisedVersion = revised.sheets.五点.find(row => row.id === 'current').version;
  assert.notEqual(revisedVersion, version);
  assert.deepEqual(revised.sheets.案例引用.filter(row => row.kind === 'iterationMethod')
    .map(row => [row.version, row.methodId]), [[version, 'M1'], [revisedVersion, 'M1']]);
  await commitProject(revised.file, {expectedRevision:revised.revision, stages:{selling:{status:"confirmed"}}, append:{卖点提取:[{...saved.sheets.卖点提取[0],active:false}]}});
  await assert.rejects(
    execute({ action:'write', file:saved.file, root, data:{stage:'points'} }, null, {
      ask:async()=>{throw Error('不应补造卖点');}, cases:async()=>({cases:[]})}),
    /只有 4 个/
  );
});

test('标题、五点和详情都排除资料核对备注，并保留具体安装动作', () => {
  assert.throws(() => title({...exampleTitle, zh:'容量需进一步核对'}), /发布稿/);
  const points = ['按键', '手柄', '外壳', '支架', '开关'].map((zh, i) =>
    ({type:'卖点', zh, text:'Marca ' + i}));
  assert.throws(() => bullets({points:[{...points[0], text:'Capacidade a confirmar'}, ...points.slice(1)]}), /核实/);
  for (const note of ['这两项数值均未附带光照条件。', 'La ficha técnica no indica la distancia de prueba.',
    'O fabricante não informa a duração da bateria.', 'Valores informados sem especificação de iluminação.']) {
    const chinese = /数值/u.test(note);
    assert.throws(() => detail({sections:[{text:chinese ? 'Alinhe os furos.' : note, zh:chinese ? note : '对齐孔位。'}]}), /发布稿/);
  }
  assert.equal(detail(exampleDescription, {market:'br'}).text, exampleDescription.text);
});
