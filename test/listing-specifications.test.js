import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyStoredSpecifications } from '../lib/listing-specifications.js';
import { verifySpecifications } from '../skills/five-point-writing/scripts/validate.js';
import { evaluate as title } from '../skills/title-generation/scripts/validate.js';
import { evaluate as points } from '../skills/five-point-writing/scripts/validate.js';
import { evaluate as description } from '../skills/detailed-description/scripts/validate.js';
import { createProject, commitProject, readProject } from '../lib/project-workbook.js';
import { runCaseAction } from '../lib/case-library.js';
import { execute } from '../skills/mercado-workbench/scripts/run.js';
import { exampleTitle, exampleDescription, examplePoints } from './fixtures/listing-material.js';

test('历史稿的当地正文按目标市场复核数值，保留中文和型号原样', () => {
  for (const [market,valid,invalid] of [['mx','1,200.5','1.200,5'],['br','1.200,5','1,200.5']]) {
    const book={project:{market},sheets:{本品资料:[{field:'净重',value:'1200.5 g',confirmed:true}]}};
    const row={text:valid+' g · Modelo X-1.5',zh:'净重 1,200.5 克'};
    verifyStoredSpecifications(book,row);
    assert.throws(()=>verifyStoredSpecifications(book,{...row,text:invalid+' g'}),/请核对数值/);
  }
});

test('标题、五点和详情分别核实正文和中文中的噪声值', () => {
  const facts = [{ id:'noise', field:'工作噪声', value:'75 dB' }];
  const heading = { ...exampleTitle, text:exampleTitle.text.replace('220 V','75 dB'),
    zh:'工作噪声 75 分贝', coverage:{ ...exampleTitle.coverage, parameter:'75 dB' } };
  const bullet = { text:'Ruído de 75 dB durante o funcionamento do aparelho enquanto você seca o cabelo em casa.', zh:'噪声 75 分贝', type:'使用方式', factIds:['noise'] };
  const detail = { text:'Ruído de 75 dB. ' + exampleDescription.text, zh:'噪声 75 分贝。' + exampleDescription.zh };
  for (const [copy, evaluate] of [
    [heading, data => title(data, {facts,market:'br'})],
    [bullet, data => points({points:[data,...['Ajuste','Use','Limpe','Guarde'].map(text => ({...bullet,text:text+' durante o uso diário para obter o resultado desejado de acordo com a tarefa escolhida.',zh:'使用说明'}))]}, {facts,market:'br'})],
    [detail, data => description(data,{facts,market:'br'})]
  ]) {
    assert.doesNotThrow(() => evaluate(copy));
    for (const field of ['text','zh']) {
      const bad = { ...copy, [field]:copy[field].replace('75','20') };
      if (bad.coverage && field === 'text') bad.coverage = { ...bad.coverage, parameter:'20 dB' };
      assert.throws(() => evaluate(bad), /复核规格.*20/);
    }
  }
});

test('本品实测值优先于旧稿，区分正负、单位前缀、噪声计权和市场写法', () => {
  const facts = [
    { field:'声级（dB）',value:'75.5' }, {value:'1200.5 kPa'}, {value:'−5 ℃'},
    {value:'5 mW'}, {value:'10 litros'}, {value:'0.01 %'},
    {value:'20 dB',confirmed:false}
  ];
  for (const [market, sound, pressure] of [['br','75,5','1.200,5'], ['mx','75.5','1,200.5']]) {
    const material = {facts,market,preserveUnits:true,points:{text:'Antigo 20 dB',zh:'旧稿 20 分贝'}};
    const check = (text, zh) => verifySpecifications({text,zh}, material);
    assert.doesNotThrow(() => check(sound+' dB, '+pressure+' kPa, -5 °C, 10 L, 5 mW',
      '噪声75.5分贝，压力1200.5千帕，温度−5摄氏度'));
    for (const bad of ['20 dB','20 decibéis','20 decibelios','5 °C','5 MW',sound+' dB (A)','8 litros','12%'])
      assert.throws(()=>check(bad, ''), /复核规格/);
    for (const bad of ['20分贝','1,2,3 千帕','5摄氏度','8 升','12％'])
      assert.throws(()=>check('', bad), /复核规格/);
  }
});

test('相同单位的双语数值核对，避免把千位空格和省略的整数位读成另一规格', () => {
  const check = (text,zh,facts) => verifySpecifications({text,zh}, {
    market:'br',checkTranslation:true,facts:facts.map(value=>({value}))
  });
  assert.throws(()=>check('Ruído 70 dB','噪声75分贝',['70 dB','75 dB']), /当地语言与中文/);
  assert.throws(()=>check('1 200,5 kg','',['200.5 kg']), /复核规格/);
  assert.doesNotThrow(()=>check('1.200,5 kg','1200.5 千克',['1 200.5 kg']));
  assert.throws(()=>check('.5 W','',['5 W']), /复核规格/);
});

test('工作噪声和降噪量各自核对，单句多量值及双语都不能借用另一项', () => {
  const facts = [{field:'机器工作噪声',value:'75 dB'}, {field:'降噪量',value:'20 dB'}];
  for (const [market,valid,bad] of [
    ['br','Ruído de operação de 75 dB e redução de ruído de 20 dB.',
      'Ruído de operação de 20 dB e redução de ruído de 75 dB.'],
    ['mx','75 dB de ruido en funcionamiento y 20 dB de reducción de ruido.',
      '20 dB de ruido en funcionamiento y 75 dB de reducción de ruido.']
  ]) {
    const check = (text,zh) => verifySpecifications({text,zh}, {facts,market,checkTranslation:true});
    assert.doesNotThrow(()=>check(valid,'工作噪声75分贝，降噪量20分贝。'));
    assert.throws(()=>check(bad,'工作噪声75分贝，降噪量20分贝。'),/复核规格/);
    assert.throws(()=>check(valid,'工作噪声20分贝，降噪量75分贝。'),/复核规格/);
    assert.throws(()=>check('20 dB','20分贝'),/复核规格/);
    assert.throws(()=>check('Reduz o ruído para 20 dB','降噪后噪声为20分贝'),/复核规格/);
    assert.throws(()=>check('Reduce el ruido a 20 dB',''),/复核规格/);
  }
  assert.throws(()=>verifySpecifications({text:'',zh:'噪声降低20分贝'},
    {facts:[{field:'噪声',value:'20 dB'}]}), /复核规格/);
});

test('长宽分别绑定相邻量值，允许同属性换算，未明确的同单位参数需核对', () => {
  for (const facts of [
    [{field:'长度',value:'20 cm'},{field:'宽度',value:'5 cm'}],
    [{field:'本品尺寸',value:'Comprimento de 20 cm e largura de 5 cm'}],
    [{field:'Ficha técnica',value:'20 cm de longitud y 5 cm de ancho'}]
  ]) {
    const check = (text,zh='') => verifySpecifications({text,zh}, {facts,market:'mx',checkTranslation:true});
    assert.doesNotThrow(()=>check('Longitud de 200 mm y ancho de 50 mm','长20厘米、宽5厘米'));
    assert.throws(()=>check('Largura de 200 mm'),/复核规格/);
    assert.throws(()=>check('El ancho es de 5 cm','宽20厘米'),/复核规格/);
    assert.throws(()=>check('Mide 5 cm'),/复核规格/);
    assert.throws(()=>check('Comprimento e largura de 5 cm'),/复核规格/);
  }
  assert.throws(()=>verifySpecifications({text:'5 V'}, {facts:[
    {field:'测试端口甲',value:'5 V'},{field:'测试端口乙',value:'12 V'}
  ]}), /复核规格/);
  assert.throws(()=>verifySpecifications({text:'20 dB'}, {facts:[
    {field:'高档工作噪声',value:'75 dB'},{field:'低档工作噪声',value:'20 dB'}
  ]}), /复核规格/);
  assert.throws(()=>verifySpecifications({text:'Ancho de 200 × 5 cm'}, {facts:[
    {field:'长度',value:'20 cm'},{field:'宽度',value:'5 cm'}
  ]}), /复核规格/);
});

test('复核历史稿只检查当前已确认的量纲，已有事实仍按参数消歧', () => {
  const facts = [{field:'工作噪声',value:'75 dB'}, {field:'降噪量',value:'20 dB'},
    {field:'电压',value:'5 V',confirmed:false}];
  const check = (text,zh='') => verifySpecifications({text,zh}, {facts,checkTranslation:true,conflictsOnly:true});
  assert.doesNotThrow(()=>check('Ruído de 75 dB, 127 V','工作噪声75分贝，电压220伏'));
  assert.throws(()=>check('Ruído de 20 dB'), /复核规格/);
  assert.throws(()=>check('20 dB'), /复核规格/);
});

test('确认与入库直接使用当前详情，不要求重新对齐规格或段落', async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-confirm-copy-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let book = await createProject({market:'br',category:'MLB5412',name:'水平仪',price:99,projectsDir:root});
  const detail = {id:'current',version:'edited',text:'Faixa de 3°.\n\nUse na parede.',zh:'用于墙面。'};
  const upstream = Object.fromEntries(['keywords','title','selling','points'].map(name=>[name,{status:'confirmed'}]));
  book = await commitProject(book.file,{expectedRevision:book.revision,project:{flow:'description'},
    stages:{...upstream,description:{status:'review',excelEdited:true}},append:{详细描述:[detail]}});
  book = await execute({action:'confirm',file:book.file,root,data:{stage:'description'}},null,{
    ask:()=>assert.fail('确认详情不需要生成或复核')
  });
  assert.equal(book.stages.description.status,'confirmed');
  const current = book.sheets.详细描述.find(row=>row.id==='current');
  for (const key of ['text','zh','version']) assert.equal(current[key],detail[key]);
  const cases = (operation,payload)=>runCaseAction(operation,payload,{casesDir:join(root,'cases')});
  await execute({action:'caseArchiveOwn',file:book.file,root,
    data:{stage:'description',confirmed:true,expectedRevision:book.revision}},null,{cases,ask:async()=>({})});
  const inventory = await cases('list',{market:'br',categoryId:book.project.categoryId});
  assert.equal(inventory.cases[0].description,detail.text);
});

test('确认五点后，详情的 3° 校验只交给模型自动修正', async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-confirm-and-write-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let book = await createProject({market:'br',category:'MLB5412',name:'水平仪',price:99,projectsDir:root,
    facts:[{field:'自动找平范围',value:'±3°',confirmed:true},{field:'投线覆盖角度',value:'360°',confirmed:true}]});
  book = await commitProject(book.file,{expectedRevision:book.revision,project:{flow:'points'},
    stages:{keywords:{status:'confirmed'},title:{status:'confirmed'},selling:{status:'confirmed'},points:{status:'draft'}},
    append:{五点:[{id:'current',version:'original',...examplePoints}]}});
  let attempts = 0;
  await assert.rejects(execute({action:'confirm',file:book.file,root,
    data:{stage:'points',generateDescription:true}},null,{
    cases:async()=>({cases:[]}),
    ask:async prompt=>{
      if (++attempts>1) assert.match(prompt,/请复核规格 3 °/u);
      return {text:'Ângulo de 3°.',zh:'角度 3°。'};
    }
  }),error=>{
    assert.match(error.message,/五点描述已确认.*详细描述暂未生成/u);
    assert.doesNotMatch(error.message,/请复核规格|3 °/u);
    return true;
  });
  assert.equal(attempts,3);
  const saved = await readProject(book.file,{readOnly:true});
  assert.equal(saved.stages.points.status,'confirmed');
  assert.equal(saved.sheets.五点.find(row=>row.id==='current').version,'original');
});

test('写作保存前反馈冲突，校正后生成一版，连续失败保留这版', async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-noise-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  let book = await createProject({market:'br',category:'MLB5412',name:'样品',price:99,projectsDir:root,
    facts:[{field:'工作噪声',value:'75 dB',confirmed:true},{field:'降噪量',value:'20 dB',confirmed:true}]});
  book = await commitProject(book.file,{expectedRevision:book.revision,project:{flow:'description'},
    stages:Object.fromEntries(['keywords','title','selling','points'].map(name=>[name,{status:'confirmed'}])),
    append:{五点:[{id:'current',version:'old',text:'Ruído 20 dB',zh:'噪声 20 分贝'}]}});
  const write = ask => execute({action:'write',file:book.file,root,data:{stage:'description'}},null,
    {cases:async()=>({cases:[]}),ask});
  const draft = value => ({text:'Ruído de '+value+' dB. '+exampleDescription.text,zh:'噪声 '+value+' 分贝。'+exampleDescription.zh});
  let attempts = 0;
  const saved = await write(async prompt => {
    if (++attempts === 1) return draft(20);
    assert.match(prompt,/复核规格.*20 dB/);
    return draft(75);
  });
  assert.equal(attempts,2);
  assert.equal(saved.sheets.详细描述.find(row=>row.id==='current').text,draft(75).text);
  attempts = 0;
  await assert.rejects(write(async()=>{attempts++;return draft(20);}), error => {
    assert.match(error.message,/详细描述暂未生成/u);
    assert.match(error.cause?.message,/复核规格.*20 dB/u);
    return true;
  });
  assert.equal(attempts,3);
  const reopened = await readProject(book.file);
  for (const sheet of ['详细描述','版本记录','案例引用']) assert.deepEqual(reopened.sheets[sheet],saved.sheets[sheet]);
});

test('巴西装箱清单只翻译一次，保留三脚架量值，不再匹配本品量程',async()=>{
  const {translateDescription}=await import('../skills/detailed-description/scripts/translate.js');
  const zh='随箱清单\n三脚架 ×1（1.2 米）';
  const text='Itens inclusos\nTripé ×1 (1,2 m)';
  let calls=0;
  const result=await translateDescription(zh,{market:'br',facts:[{field:'量程',value:'30 米'}]},async prompt=>{
    calls++;
    assert.match(prompt,/pt-BR/);
    assert.match(prompt,/小数符「,」/);
    assert.doesNotMatch(prompt,/量程|省略该数值/);
    return {translations:[text]};
  },()=>{});
  assert.equal(calls,1);
  assert.deepEqual(result,{zh,text});
});

test('墨西哥详情按手改中文生成只读译文，失败不改稿，确认只接受对应版本', async t => {
  const root = await mkdtemp(join(tmpdir(),'wb-description-mx-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let book = await createProject({market:'mx',category:'MLM4597',name:'样品',price:99,projectsDir:root});
  book = await commitProject(book.file,{expectedRevision:book.revision,project:{flow:'description'},
    stages:{keywords:{status:'confirmed'},title:{status:'confirmed'},selling:{status:'confirmed'},
      points:{status:'confirmed'},description:{status:'draft',inputs:['五点:current']}},
    append:{五点:[{id:'current',...examplePoints}],详细描述:[{id:'current',version:'zh1',zh:'中文初稿。',text:''}],
      案例引用:[{id:'citation',stage:'description',version:'zh1',pointId:'p1',caseId:'c1'}]}});
  const run = (action, data, ask) => execute({action, file:book.file,root,
    data:{stage:'description',expectedRevision:book.revision,...data}},null,{ask});
  await assert.rejects(run('confirm',{}), /生成翻译/);
  const zh = '先将头发分区。\n\n三脚架 ×1（1.2 米）';
  const request = {descriptionMode:'translate', zh};
  await assert.rejects(run('write',request,async()=>({translations:['Falta un párrafo.']})), /未返回完整译文/);
  assert.equal((await readProject(book.file)).revision,book.revision);
  const translations = ['Divide el cabello en secciones.', 'Trípode ×1 (1.2 m)'];
  let translationsRequested=0;
  book = await run('write',request,async prompt=>{
    translationsRequested++;
    assert.match(prompt,/墨西哥西班牙语（es-MX）/);
    assert.ok(prompt.includes(JSON.stringify(zh.split('\n\n'))));
    return {translations,zh:'不能覆盖原稿。'};
  });
  const row = book.sheets.详细描述.find(r=>r.id==='current');
  assert.equal(translationsRequested,1);
  assert.equal(row.zh,zh);
  assert.equal(row.text,translations.join('\n\n'));
  assert.ok(book.sheets.案例引用.some(r=>r.version===row.version && r.pointId==='p1'));
  await assert.rejects(run('confirm',{zh:'手动又改了一次。'}),/重新生成翻译/);
  await run('confirm',{zh});
  const saved = await readProject(book.file);
  assert.equal(saved.stages.description.status,'confirmed');
  assert.equal(saved.project.flow,'complete');
  assert.deepEqual(saved.sheets.详细描述.find(r=>r.id==='current'),row);
});

test('工作距离、精度与三脚架高度按各自的参数核对', () => {
  const facts = [{field:'本品资料',value:'Distância máxima de medição: 30 m\nPrecisão do laser: 2 mm'},
    {field:'用户核实的关键词',value:'1.2 米三脚架'}];
  const check = (text, zh) => verifySpecifications({text, zh}, {facts,market:'br',checkTranslation:true,preserveUnits:true});
  check('Alcance de até 30 m.', '最大工作距离 30 米。');
  check('Precisão de 2 mm.', '激光精度 2 毫米。');
  check('Tripé de 1,2 m.', '随附 1.2 米三脚架。');
  check('Kit com tripé de 1,2 m e 2 baterias.', '套装含 1.2 米三脚架与 2 块电池。');
  assert.throws(() => check('O alcance é de 1,2 m.', '工作距离 1.2 米。'), /请复核规格/);
});

test('360° 投线与 3° 自动找平按各自参数核对，不被品名修饰词 autonivelante 误伤', () => {
  const facts = [
    {field:'本品资料',value:'Intervalo de autonivelamento: 3°'},
    {field:'360° 全向投线',value:'360° · 360° 全向投线'}
  ];
  const check = (text, zh) => verifySpecifications({text, zh}, {facts,market:'br',checkTranslation:true,preserveUnits:true});
  assert.doesNotThrow(() => check(
    'Nível a laser autonivelante de 16 linhas verdes com projeção horizontal e vertical em 360°',
    '16线绿光自动找平激光水平仪，360°水平与垂直投线'
  ));
  assert.doesNotThrow(() => check(
    'Nível a laser autonivelante 16 linhas verdes 360° com autonivelamento de 3°',
    '16线绿光自动找平激光水平仪 360°全向投线，3°自动找平'
  ));
  assert.throws(() => check('Autonivelamento de 360°', '自动找平 360°'), /请复核规格/);
  assert.throws(() => check('Projeção em 3°', '3°投线'), /请复核规格/);
});
