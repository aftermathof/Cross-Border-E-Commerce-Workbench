import test from 'node:test';
import assert from 'node:assert/strict';
import { postUrl, sceneSearchTerms, summarizeSocialSources } from '../skills/social-scenes/scripts/collect.js';

const reddit = 'https://www.reddit.com/r/test/comments/a2b3/comment/c4d5/';
const project = {name:'测试品类',localName:'produto',market:'BR'};
const checkedAt = '2026-12-07T00:00:00Z';

test('只接受对应站点的原帖地址，保留评论定位', () => {
  assert.equal(postUrl('Reddit',reddit+'?context=3'),reddit);
  assert.equal(postUrl('X','https://x.com/account/status/1098?s=2'),'https://x.com/account/status/1098');
  assert.equal(postUrl('TikTok','https://www.tiktok.com/@test/video/123'),'https://www.tiktok.com/@test/video/123');
  for (const [platform,url] of [['Reddit','https://www.reddit.com/r/test'],['X','https://x.com.bad.org/account/status/123'],
    ['X','https://x.com/search?q=laser'],['TikTok','https://www.tiktok.com/@seller'],['TikTok',reddit]])
    assert.equal(postUrl(platform,url),'');
});

test('核对每段引文、市场与平台缺口，并拒绝模型编造链接和翻译原话', async () => {
  const quote = 'Precisei marcar uma linha no teto.';
  const batches = [{platform:'X',searchUrl:'https://x.com/search',checkedPosts:0,posts:[],gaps:['要求登录']},
    {platform:'Reddit',checkedPosts:1,posts:[{url:reddit,text:quote}],gaps:[]}];
  const valid = {index:0,quote,scene:'在天花板上标出一条线。',audience:'发帖人',marketQuote:'R$',url:'https://example.org'};
  const ask = async () => ({scenes:[valid,valid,{...valid,index:5},{...valid,quote:'需要标记天花板。'}]});
  const {scenes,coverage} = await summarizeSocialSources(project,batches,{ask,checkedAt});
  assert.equal(scenes.length,1);
  assert.equal(scenes[0].url,reddit);
  assert.equal(scenes[0].sourceMarket,'未核实');
  assert.equal(scenes[0].checkedAt,checkedAt);
  assert.equal(coverage[0].reason,'要求登录');
  assert.equal(coverage[1].verifiedScenes,1);
  batches[1].posts[0].text += ' Custou R$ 30.';
  assert.equal((await summarizeSocialSources(project,batches,{ask})).scenes[0].sourceMarket,'BR');
});

test('模型或来源失败时保留各自缺口，零正文不调用模型', async () => {
  const ask = async () => {throw Error('测试模型超时');};
  const batch = {platform:'Reddit',checkedPosts:1,posts:[{url:reddit,text:'sample original post'}],gaps:[]};
  const result = await summarizeSocialSources(project,[batch],{ask});
  assert.deepEqual(result.scenes,[]);
  assert.match(result.coverage[0].reason,/模型超时/);
  batch.posts=[];
  const empty = await summarizeSocialSources(project,[batch],{ask:()=>assert.fail()});
  assert.equal(empty.coverage[0].status,'未取得');
});

test('无需预置原帖，按当地品名与平台任务词发现候选，规划失败回到项目当地品类',async () => {
  const ask = async () => ({local:'nome do produto',X:'meu produto',Reddit:'produto uso',TikTok:'https://example.org'});
  const terms = await sceneSearchTerms(project,ask);
  assert.deepEqual(terms.X,['nome do produto','meu produto']);
  assert.deepEqual(terms.Reddit,['nome do produto','produto uso']);
  assert.deepEqual(terms.TikTok,['nome do produto']);
  assert.deepEqual((await sceneSearchTerms(project,async()=>{throw Error();})).X,['produto']);
});

test('某一平台的模型请求失败时保留其他平台已核实的原话',async () => {
  const batches = [
    {platform:'X',checkedPosts:1,posts:[{url:'https://x.com/account/status/123',text:'A sample first post'}],gaps:[]},
    {platform:'Reddit',checkedPosts:1,posts:[{url:reddit,text:'A sample second post'}],gaps:[]}
  ];
  const ask = async prompt=>{
    if (prompt.includes('first post')) throw Error('超时');
    return {scenes:[{index:0,quote:'A sample second post',scene:'测试动作'}]};
  };
  const result = await summarizeSocialSources(project,batches,{ask});
  assert.equal(result.scenes.length,1);
  assert.equal(result.scenes[0].platform,'Reddit');
  assert.match(result.coverage[0].reason,/超时/);
});

test('搜帖用本批有效竞品和产品体验拟词，旧批次、废弃采集和售后句不进入提示',async()=>{
  const sheets={
    采集进度:[{id:'current-mercado',batch:'current',attempt:'retry'}],
    官网竞品:[{batch:'current',标题:'Sutiã esportivo',用途:'Treino'},
      {batch:'old',标题:'Outro produto'}],
    评论原文:[
      {batch:'current',collector:'mercado',attempt:'retry',商品ID:'A',评论原文:'Durante a dança ajusto as alças. A entrega foi rápida.'},
      {batch:'current',商品ID:'B',评论原文:'Uso sob a fantasia.'},
      {batch:'current',collector:'mercado',attempt:'first',评论原文:'tentativa antiga'},
      {batch:'current',superseded:true,评论原文:'registro retirado'},
      {batch:'current',kind:'reviewTheme',text:'interpretação do modelo'}
    ]
  };
  let context, receivedPrompt;
  const ask=async prompt=>{
    receivedPrompt=prompt;
    context=JSON.parse(prompt.split('\n').at(-1));
    return {local:'sutiã',Reddit:'alças soltam quando danço'};
  };
  const terms=await sceneSearchTerms({...project,batch:'current'},ask,sheets);
  assert.doesNotMatch(receivedPrompt,/割草机器人|Ego Lite/u);
  assert.deepEqual(context.competitors,[{title:'Sutiã esportivo',use:'Treino'}]);
  assert.deepEqual(context.buyerQuotes,['Durante a dança ajusto as alças.','Uso sob a fantasia.']);
  assert.deepEqual(terms.Reddit,['sutiã','alças soltam quando danço']);
});
