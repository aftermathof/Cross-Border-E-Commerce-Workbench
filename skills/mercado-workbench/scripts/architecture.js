// Rebuild the documentation diagram without opening the application or reading project data.
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { readdir } from 'node:fs/promises';
import { defaultLimits as caps } from '../../../lib/model-queue.js';
import { classificationDefault, workbenchCodexModel } from '../../../public/js/model-defaults.js';

const root = new URL('../../../', import.meta.url);
const target = fileURLToPath(new URL('mercadolibre-workbench-architecture.png',root));
const skills = (await readdir(new URL('skills/',root),{withFileTypes:true})).filter(d=>d.isDirectory());
const steps = [
  ['产品信息','市场 · 类目 · 价格'],
  ['调研与关键词','竞品 · 场景 · 评论'],
  ['生成标题','双语标题 · 词组释义'],
  ['候选卖点','归集原文 · 核验证据'],
  ['五点描述','5–7 条双语要点'],
  ['详细描述','编辑中文 · 按段直译']
];
const entries = [
  ['plus','新建项目建档','巴西 pt-BR / 墨西哥 es-MX'],
  ['file','本品资料导入','粘贴文本 · DOCX / PDF'],
  ['refresh','历史项目续跑','搜索筛选 · 断点恢复'],
  ['table','读入 Excel 修改','项目文案 · 品类库版本'],
  ['picture','生图工作台入口','参考图分类 · 本品实拍']
];
const checks = [
  ['补充资料 · 确认关键词','供应商回复 · 竞品入库'],
  ['确认标题 · 勾选卖点','仅改标题时保留已有卖点、五点和详情'],
  ['确认五点 · 核对译文','改动中文后重新生成译文']
];
const panels = [
  ['terminal','采集与取证',[
    ['紫鸟 CLI','美客多 BR / MX · 榜单、核价与评论'],
    ['Ego Lite','蓝鲸、Amazon 美国站及社媒原帖'],
    ['案例复用','先查同市场、同末级类目的商品'],
    ['证据留存','按批保存原文、来源和采集断点']
  ]],
  ['check','文案与生图规则',[
    ['当地正文','标题 170–200 字符，五点每条 80–120 字符'],
    ['详情直译','按市场翻译当前中文，仅检查段落完整性'],
    ['图位安排','前 9 张按参考图，第 10 张起自由创作，删除后连续编号'],
    ['逐图交付','确认提示词 → 生成预览 → 确认图片 → 入库或下载 ZIP']
  ]]
];
const icons = {
  plus:'M4 10h12M10 4v12', file:'M3 1h9l5 5v13H3zM12 1v6h5',
  refresh:'M17 9a7 7 0 1 0-1 6M17 3v6h-6',
  table:'M1 7h18M8 7v12', picture:'M2 16l5-5 4 4 3-3 5 5M7 6a2 2 0 1 0 0 .1',
  user:'M10 9a4 4 0 1 0-.1 0M3 18c0-8 14-8 14 0',
  terminal:'M5 6l4 4-4 4M11 14h4',check:'M5 10l4 4 6-8',
  book:'M3 1h14v18H3zM6 6h8M6 10h8M6 14h4',
  db:'M2 5a8 3 0 1 0 16 0 8 3 0 1 0-16 0v11a8 3 0 0 0 16 0V5M2 10a8 3 0 0 0 16 0',
  bars:'M1 18h18M3 18V9h3v9M9 18V2h3v16M15 18V6h3v12',
  grid:'M1 1h7v7H1zM12 1h7v7h-7zM1 12h7v7H1zM12 12h7v7h-7z'
};
const icon = (name,x,y,size=16)=>`<g transform="translate(${x} ${y-size/2}) scale(${size/20})" fill="none" stroke="#356d5c" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
  ${['plus','table','picture','terminal','check'].includes(name)?'<rect x="1" y="1" width="18" height="18" rx="3"/>':''}<path d="${icons[name]}"/></g>`;
const box = (x,y,w,h,r=11,fill='white',dash='')=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="#7ac8ae" stroke-width="1.15" stroke-dasharray="${dash||'none'}"/>`;
const label = (x,y,t,size=14,limit=0,center=false,color='#17362e',weight=700)=>
  `<text x="${x}" y="${y}" text-anchor="${center?'middle':'start'}" font-weight="${weight}" font-size="${size}" fill="${color}" data-limit="${limit}">${t}</text>`;
const sub=(x,y,t,limit)=>label(x,y,t,12,limit,true,'#375f53',400);
const pill=(x,y,w,t)=>box(x,y,w,34,17)+label(x+w/2,y+22,t,13,w-14,true);
const arrow=(d,dashed=false)=>`<path d="${d}" fill="none" stroke="#386f5d" stroke-width="1.55" stroke-dasharray="${dashed?'6 4':'none'}" marker-end="url(#tip)"/>`;
const panel='#ebf6f2';
const html=`<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:white}svg{display:block;font-family:"Times New Roman","LXGW WenKai GB Screen","Microsoft YaHei",sans-serif}
</style><main><svg width="1440" height="700" xmlns="http://www.w3.org/2000/svg">
<defs><marker id="tip" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L6 3 0 6 1 3Z" fill="#386f5d"/></marker></defs>
${box(244,16,1144,64,16,panel)}
${icon('book',264,48,19)}${label(290,54,'工作台规范与编排',17)}
${pill(449,31,132,skills.length+' 个业务 Skill')}${pill(593,31,175,'AGENTS.md · 业务约定')}
${pill(780,31,176,'品类.xlsx · 类目缓存')}${pill(968,31,271,'默认 Antigravity → Codex · '+workbenchCodexModel)}
${label(1258,53,'全链路统一约束',14)}
${box(20,116,200,454,16,panel)}${label(38,147,'入口与触发',17)}
${entries.map(([id,t,s],i)=>{
 const y=164+79*i;
 return box(34,y,172,68)+icon(id,46,y+24)+label(70,y+29,t)+sub(120,y+52,s,160);
}).join('')}
<path d="M260 116H504Q520 116 520 132V148H1152Q1168 148 1168 164V554Q1168 570 1152 570H260Q244 570 244 554V132Q244 116 260 116Z" fill="${panel}" stroke="#7ac8ae" stroke-width="1.3"/>
${label(262,138,'Workbench  ·  Express  ·  127.0.0.1:3001',14)}
${arrow('M706 80V144')}${arrow('M220 204H256')}
${steps.map(([name,s],i)=>{
 const x=261+i*151;
 return `<rect x="${x}" y="174" width="135" height="60" rx="12" fill="#2c6251"/>`+
 label(x+67.5,199,(i+1)+'. '+name,15,126,true,'white')+
 label(x+67.5,220,s,11.8,125,true,'#e1f5ec',400)+(i<5?arrow('M'+(x+135)+' 204h13'):'');
}).join('')}
${checks.map(([name,s],i)=>{
 const x=261+302*i;
 return box(x,250,286,64,10,'white','5 4')+icon('user',x+135,264,15)+
 label(x+143,288,name,14,268,true)+sub(x+143,305,s,270);
}).join('')}
${panels.map(([id,name,lines],i)=>{
 const x=i?706:261,w=i?445:427;
 return box(x,330,w,160)+icon(id,x+18,355,18)+label(x+44,361,name,16)+
 lines.map(([k,t],j)=>`<circle cx="${x+23}" cy="${388+j*27}" r="2.6" fill="#2c6251"/>`+
 label(x+35,393+j*27,k,13)+label(x+109,393+j*27,t,12.6,w-119,false,'#31594d',400)).join('');
}).join('')}
${box(261,504,890,50,10)}
${icon('grid',280,529,18)}${label(306,535,'模型调度',16)}
${label(396,534,'按步骤或图位选模　·　默认 '+caps.total+' 路，Codex '+caps.Codex+' / AGY '+caps.Antigravity+'，出图 ≤ '+caps.render+'　·　分类与单图复核　'+classificationDefault.model+' / '+classificationDefault.effort,13,736,false,'#31594d')}
${box(1192,116,196,314,16,panel)}${label(1210,147,'交付与归档',17)}
${arrow('M1151 204H1202')}
${box(1206,164,168,65)}${icon('book',1218,187)}${label(1240,192,'三栏确认完成')}${sub(1290,213,'标题 · 五点 · 详细描述',158)}
${arrow('M1290 229V244')}${arrow('M1206 214H1199V377H1204')}
${box(1206,248,168,84)}${icon('db',1218,269)}${label(1240,274,'7. 本品入库')}${sub(1290,296,'按栏入库、出库或更新',156)}${sub(1290,316,'先存回执 · 后台复盘可重试',158)}
${box(1206,346,168,66)}${icon('picture',1218,368)}${label(1240,373,'生图工作台')}${sub(1290,396,'独立创作 · 无需先入库',156)}
${box(1192,448,196,122,16,panel)}${icon('grid',1211,470)}${label(1236,476,'运行记录与提醒',15)}
${['并发调度与账号额度默认折叠','模型 · 上下文 · 耗时 · 返回','最近 100 次调用，重启清空','后台完成可发桌面提醒'].map((s,i)=>sub(1290,499+i*19,s,182)).join('')}
${arrow('M1290 570V594H938',true)}${arrow('M475 594H232V213H256',true)}
${label(706,599,'断点续跑 · 缺项定向补采 · Excel 手改回流',14,455,true,'#2c6251')}
${box(244,618,1004,65,16,panel)}${icon('bars',264,650,18)}${label(290,656,'数据资产与持久化',17)}
${pill(443,633,244,'项目工作簿 · 每件商品 10 张业务表')}${pill(699,633,286,'品类库 · 商品原文、图片与迭代方法论')}${pill(997,633,233,'文案与图片按版本保存 · 保留快照')}
${label(1326,645,'同市场、同末级类目',13,136,true,'#2c6251')}${label(1326,665,'复用案例与方法',13,136,true,'#2c6251')}
${arrow('M1396 650H1416V48H1396',true)}
</svg></main>`;

const browser = await chromium.launch(process.env.WORKBENCH_EGO_EXECUTABLE
  ? {executablePath:process.env.WORKBENCH_EGO_EXECUTABLE}
  : process.platform === 'win32' ? {channel:'msedge'} : {});
try {
  const page = await browser.newPage({viewport:{width:1440,height:700},deviceScaleFactor:2});
  await page.setContent(html);
  const overflow = await page.evaluate(async()=>{
    await document.fonts.ready;
    return [...document.querySelectorAll('text')].filter(el=>+el.dataset.limit && el.getComputedTextLength()>+el.dataset.limit).map(el=>el.textContent);
  });
  if(overflow.length) throw Error('文字超出布局：'+overflow.join(' / '));
  await page.locator('main').screenshot({path:target});
  console.log(target);
} finally {
  await browser.close();
}
