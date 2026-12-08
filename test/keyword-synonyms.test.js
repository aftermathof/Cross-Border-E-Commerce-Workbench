import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {keywordSynonymGroups,deduplicateKeywordChanges} from '../skills/keyword-research/scripts/synonyms.js';
import {extractKeywords} from '../skills/keyword-research/scripts/terms.js';
import {createProject,commitProject,readProject} from '../lib/project-workbook.js';
import {validateStoredCopy} from '../skills/wo-mercado-workbench/scripts/stored-copy.js';
import {execute} from '../skills/wo-mercado-workbench/scripts/run.js';

const project={market:'mx',name:'吹风机',localName:'Secadoras de cabello'};
const base={zh:'吹风机',layer:'核心',fit:'可采用',intent:'品类主体',searchIntent:'寻找吹干头发的整机',reason:'当地同类品名',origin:'市场原词'};
const phrase=(term,more={})=>({...base,term,...more});
function replyFor(prompt, keep, aliases) {
  const {keywords} = JSON.parse(prompt.split('\n').find(line=>line.startsWith('{"market":')));
  const key=term=>keywords.find(row=>row.term===term).key;
  return {groups:[{keep:key(keep),aliases:aliases.map(key),reason:'买家在找相同的整机。'}]};
}

test('整批提词结束后跨来源包比较不同用字的同义品名，采用证据里的代表词',async()=>{
  const first='secadora de cabello',second='secadora de pelo';
  const evidence={suggestions:Array.from({length:32},(_,i)=>({站点:'MX',关键词:i===31 ? second : i===0 ? first : 'nombre'+i,输入词:'q'+i}))};
  let batches=0,reviews=0;
  const ask=async prompt=>{
    if (prompt.includes('所有候选关键词的语义同义关系')) {
      reviews++;
      return replyFor(prompt,first,[second]);
    }
    const term=batches++===0 ? first : second;
    return {terms:[phrase(term,{sourceKeys:[term===first ? 'K1' : 'K32']})]};
  };
  const result=await extractKeywords(project,[],evidence,ask);
  assert.ok(batches>=2);
  assert.equal(reviews,1);
  assert.deepEqual(result.map(row=>row.term),[first]);
  assert.deepEqual(result[0].synonymTerms,[second]);
});

test('首次提词和重新分析都将最后一件竞品详情末尾的有效词写入项目',async t=>{
  const root=await mkdtemp(join(tmpdir(),'wb-all-keyword-sources-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const book=await createProject({projectsDir:root,market:'br',category:'MLB5412',name:'吹风机',price:100});
  const batch=book.project.batch;
  const peers=Array.from({length:7},(_,i)=>({id:'ml'+i,商品ID:'MLB'+(700+i),batch,平台:'美客多',站点:'BR',
    标题:'Secador',详细描述:i===6 ? 'Uso em casa. '.repeat(1200)+'Para uso diário.' : 'Uso em casa.'}));
  await commitProject(book.file,{expectedRevision:book.revision,project:{flow:'keywordExtraction',supplementConfirmedBatch:batch},
    append:{官网竞品:peers}});
  const term='para uso diário';
  for (const reanalyzeKeywords of [false,true]) {
    let packets=0;
    const ask=async prompt=>{
      if (prompt.includes('识别商品标题中实际出现的商业品牌')) return {identified:[{index:0,terms:[]}]};
      if (prompt.includes('所有候选关键词的语义同义关系')) return {groups:[]};
      assert.match(prompt,/从竞品原文中的场景和操作出发/);
      const data=JSON.parse(prompt.split('\n').find(line=>line.startsWith('{"market":')));
      packets++;
      return {terms:['secador',term].flatMap(word=>{
        const hit=data.sources.find(s=>s.local && s.excerpts.some(v=>v.toLowerCase().includes(word)));
        return hit ? [phrase(word,{sourceKeys:[hit.key]})] : [];
      })};
    };
    await execute({root,file:book.file,action:'supply',data:{reanalyzeKeywords}},null,{ask});
    assert.ok(packets>1);
    const saved=await readProject(book.file);
    const chosen=saved.sheets.关键词.filter(row=>row.active && !row.superseded);
    assert.deepEqual(new Set(chosen.map(row=>row.term)),new Set(['secador',term]));
    const ref=chosen.find(row=>row.term===term).sourceRefs[0];
    assert.equal(ref.productId,'MLB706');
    assert.match(ref.quote,/Para uso diário\.$/u);
  }
});

test('模型即使错误合并，异量值、单位、上限、环境、随附条件和相反含义仍分开',async()=>{
  const terms=['alcance 30 m','distancia 30 metros','alcance 30 mm','precisión 30 milímetros','alcance hasta 30 m','distancia máxima 30 m',
    'uso interior','uso interno','uso exterior','uso externo','con cable','sin cable','con soporte','compatible con soporte','compatible con base'];
  // Duplicate numeric buckets make all conflicting entries available to the fake classifier.
  const rows=terms.map(term=>phrase(term));
  for (const [a,b] of [[0,2],[0,4],[6,8],[10,11],[12,13]]) {
    const groups=await keywordSynonymGroups(project,rows,async p=>replyFor(p,terms[a],[terms[b]]));
    assert.deepEqual(groups,[]);
  }
  const groups=await keywordSynonymGroups(project,rows,async p=>replyFor(p,terms[0],[terms[1]]));
  assert.equal(groups.length,1);
});

test('同义旧词保留原始证据，已有取消选择在补入同义新词后仍然有效',async()=>{
  const prior=phrase('secadora de cabello',{id:'a',active:false,userSelected:false});
  const fresh=phrase('secadora de pelo',{id:'b',active:true,evidence:'原始出处',layer:'同义词'});
  const result=await deduplicateKeywordChanges(project,[prior],[fresh],async p=>replyFor(p,prior.term,[fresh.term]));
  assert.equal(result.changes.find(r=>r.id==='a').active,false);
  assert.deepEqual(result.changes.filter(r=>r.id==='b').map(r=>[r.evidence,r.synonymOf,r.superseded]),[['原始出处',prior.term,true]]);
  const current=result.changes.filter(r=>!r.superseded);
  assert.deepEqual((await deduplicateKeywordChanges({...project,keywordSynonymReview:result.key},current,[],()=>assert.fail())).changes,[]);
});

test('工作台确认手动同义词时保留可用代表并记录被合并的手填来源',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workbench-keyword-syn-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const current=await createProject({projectsDir:root,market:'br',category:'MLB5412',name:'吹风机',price:100});
  const canonical=phrase('secador de cabelo',{id:'k1',batch:current.project.batch,active:false});
  const book=await commitProject(current.file,{expectedRevision:current.revision,
    project:{flow:'keywords',supplementConfirmedBatch:current.project.batch},stages:{keywords:{status:'draft'}},append:{关键词:[canonical]}});
  const alias='secador capilar';
  const ask=async prompt=>{
    if (prompt.includes('为用户确认的词组补全')) return {terms:[phrase(alias,{layer:'同义词'})]};
    if (prompt.includes('所有候选关键词的语义同义关系')) return replyFor(prompt,canonical.term,[alias]);
    throw Error('意外模型请求 '+prompt.slice(0,60));
  };
  const saved=await execute({root,file:book.file,action:'confirm',data:{stage:'keywords',terms:[alias]}},null,{ask});
  const rows=saved.sheets.关键词.filter(r=>r.term);
  assert.deepEqual(rows.filter(r=>!r.superseded && r.active).map(r=>r.term),[canonical.term]);
  assert.equal(rows.find(r=>r.term===alias).source,'用户补充');
  assert.equal(rows.find(r=>r.term===alias).synonymOf,canonical.term);
});

test('勾选本批已有词直接生成标题，历史缺少分层及新确认的角度均无需模型复核',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workbench-confirm-title-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=await createProject({projectsDir:root,market:'br',category:'MLB5412',name:'激光水平仪',price:100});
  const batch=project.project.batch;
  const book=await commitProject(project.file,{expectedRevision:project.revision,
    project:{flow:'keywords',supplementConfirmedBatch:batch},stages:{keywords:{status:'draft'}},
    append:{本品资料:[{id:'report',field:'本品资料',value:'Intervalo de autonivelamento: 3°\nDistância máxima de medição: 30 m'}],关键词:[
      {id:'core',term:'nível a laser',zh:'激光水平仪',fit:'可采用',batch},
      {id:'angle',term:'360°',zh:'360° 全向投线',fit:'待核实',layer:'属性',batch},
      {id:'tripod',term:'1.2m Tripé',zh:'1.2 米三脚架',fit:'待核实',layer:'属性',batch},
      {id:'unused',term:'tripé',zh:'三脚架',fit:'可采用',batch}
    ]}});
  const text='Nível a laser com projeção de linhas a 360°, alcance de 30 m e tripé de 1,2 m para alinhar paredes, marcar linhas no teto e acompanhar o traçado na instalação de prateleiras e no assentamento de pisos';
  const zh='激光水平仪可360°全向投线，测量距离30米，配1.2米三脚架，用于对齐墙面、标记天花板和安装搁板及铺地时跟线。';
  let calls=0;
  const ask=async prompt=>{
    calls++;
    const material=JSON.parse(prompt.split('\n').findLast(line=>line.startsWith('{"product":')) || 'null');
    assert.ok(material,'选择已有词时唯一的模型请求应为写标题');
    assert.deepEqual(material.keywords.map(k=>k.term).sort(),['1.2m Tripé','360°','nível a laser']);
    return {text,zh,roles:[{term:'tripé de 1,2 m',zh:'1.2 米三脚架'}],coverage:{product:'Nível a laser',need:'alinhar paredes',parameter:'projeção de linhas a 360°'}};
  };
  const saved=await execute({root,file:book.file,action:'confirm',data:{stage:'keywords',generateTitle:true,
    terms:['nível a laser','360°','1.2m Tripé'],verifiedTerms:['360°','1.2m Tripé']}},null,{ask,cases:async()=>({cases:[],rules:[],methods:[]})});
  assert.equal(calls,1);
  const title=saved.sheets.标题.find(row=>row.id==='current');
  assert.equal(title.text,text);
  assert.equal(saved.sheets.关键词.find(row=>row.id==='unused').active,false);
  assert.doesNotThrow(()=>validateStoredCopy(saved,'title',title));
  assert.doesNotThrow(()=>validateStoredCopy(saved,'title',{...title,
    text:title.text.replace('projeção de linhas','autonivelamento   ').trim(),zh:title.zh.replace('全向投线','自动调平')}));
});
