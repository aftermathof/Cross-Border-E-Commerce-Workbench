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
import { validateStoredCopy } from '../skills/wo-mercado-workbench/scripts/stored-copy.js';
import { execute } from '../skills/wo-mercado-workbench/scripts/run.js';
import { exampleTitle, exampleDescription } from './fixtures/listing-material.js';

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
  const bullet = { text:'Ruído de 75 dB', zh:'噪声 75 分贝', type:'使用方式', factIds:['noise'] };
  const detail = { text:'Ruído de 75 dB. ' + exampleDescription.text, zh:'噪声 75 分贝。' + exampleDescription.zh };
  for (const [copy, evaluate] of [
    [heading, data => title(data, {facts,market:'br'})],
    [bullet, data => points({points:[data,...['Ajuste','Use','Limpe','Guarde'].map(text => ({...bullet,text,zh:'使用说明'}))]}, {facts,market:'br'})],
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

test('确认历史稿和 Excel 改稿时采用用户核对的规格', () => {
  const row = {text:exampleTitle.text,zh:exampleTitle.zh,id:'current',version:'historical'};
  const book = {project:{market:'BR'},sheets:{本品资料:[],版本记录:[]}};
  assert.equal(validateStoredCopy(book,'title',row).text,row.text);
  assert.doesNotThrow(()=>validateStoredCopy(book,'title',{...row,zh:'吹风机'}));
  book.sheets.版本记录.push({source:'外部 Excel',reference:'标题:current',after:row});
  assert.doesNotThrow(()=>validateStoredCopy(book,'title',row));
  book.sheets.本品资料.push({field:'电压',value:'220 V'});
  assert.equal(validateStoredCopy(book,'title',row).text,row.text);
  book.sheets.本品资料=[{field:'本品资料',value:'30 m、2 mm'}];
  const detail={text:'Tripé de 1,2 m.',zh:'随附 1.2 米三脚架。'};
  assert.equal(validateStoredCopy(book,'description',detail).text,detail.text);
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
  await assert.rejects(write(async()=>{attempts++;return draft(20);}),/复核规格.*20 dB/);
  assert.equal(attempts,3);
  const reopened = await readProject(book.file);
  for (const sheet of ['详细描述','版本记录','案例引用']) assert.deepEqual(reopened.sheets[sheet],saved.sheets[sheet]);
});

test('工作距离、精度与三脚架高度按各自的参数核对', () => {
  const facts = [{field:'本品资料',value:'Distância máxima de medição: 30 m\nPrecisão do laser: 2 mm'},
    {field:'用户核实的关键词',value:'1.2 米三脚架'}];
  const check = (text, zh) => verifySpecifications({text, zh}, {facts,market:'br',checkTranslation:true,preserveUnits:true});
  check('Alcance de até 30 m.', '最大工作距离 30 米。');
  check('Precisão de 2 mm.', '激光精度 2 毫米。');
  check('Tripé de 1,2 m.', '随附 1.2 米三脚架。');
  assert.throws(() => check('O alcance é de 1,2 m.', '工作距离 1.2 米。'), /请复核规格/);
});
