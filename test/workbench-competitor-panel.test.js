import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { createProject, commitProject, readProject } from '../lib/project-workbook.js';
import { runCaseAction } from '../lib/case-library.js';
import { execute } from '../skills/wo-mercado-workbench/scripts/run.js';
import { archiveDisplayMessage, competitorBadge } from '../public/js/review-receipt.js';

test('历史入库状态只展示仍在库的栏目，旧版操作结果保留失败原因',()=>{
  for (const status of ['已从品类库移除','已从库移除','待入库','已出库']) assert.equal(competitorBadge({status},'mercadolibre'),'');
  assert.equal(competitorBadge({archived:false,status:'已入库'},'mercadolibre'),'');
  assert.equal(competitorBadge({status:'库内已有'},'amazon-us'),'已入库');
  assert.equal(competitorBadge({status:'已入库：标题、详细描述'},'mercadolibre'),'已入库：标题、详细描述');
  assert.equal(archiveDisplayMessage('War Shark 已从品类库移除。'),'');
  assert.equal(archiveDisplayMessage('该商品已从品类库移除，请重新选择栏目。',true),'该商品当前未入库，请重新选择栏目。');
});

test('War Shark 旧接口回传移除回执时卡片无标签，详情按实际栏目显示入库和出库', {
  skip:process.env.WORKBENCH_EGO_TEST!=='1'
},async t=>{
  const server=createWorkbenchApp().listen(0,'127.0.0.1');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await new Promise(resolve=>server.once('listening',resolve));
  const browser=await launchEgoTestBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const id='old-inventory';
  const base='http://127.0.0.1:'+server.address().port;
  const row={id:'war-shark',平台:'美客多',标题:'War Shark Nível Laser',页面要点:['Linhas verdes'],详细描述:'Nível a laser.'};
  const entry={id:'mercadolibre:MLB123',row,available:true,archived:false,archivedStages:['title'],status:'已从品类库移除'};
  const project={id,revision:1,project:{batch:'b',market:'BR',flow:'awaitingSupplement'},sheets:{},stages:{}};
  await page.route('**/api/v2/projects',route=>route.fulfill({json:[{id}]}));
  await page.route('**/api/v2/projects/'+id,route=>route.fulfill({json:project}));
  await page.route('**/api/v2/projects/'+id+'/competitors',route=>route.fulfill({json:{entries:[entry],batch:'b',revision:1}}));
  await page.goto(base+'/#project/'+id);
  const card=page.locator('.competitor-card').filter({hasText:'War Shark'});
  await card.waitFor();
  assert.equal(await card.locator('.competitor-library-status').count(),0);
  await card.getByRole('button').click();
  const dialog=page.getByRole('dialog');
  assert.deepEqual(await dialog.locator('[data-archive-stage]').allTextContents(),['入库','入库','入库']);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  Object.assign(entry,{archived:true,archivedStages:['title']});
  await page.getByRole('button',{name:'刷新竞品'}).click();
  await card.getByText('已入库：标题',{exact:true}).waitFor();
  await card.getByRole('button').click();
  assert.deepEqual(await dialog.locator('[data-archive-stage]').allTextContents(),['出库','入库','入库']);
  assert.equal(await page.getByText('已从品类库移除',{exact:false}).count(),0);
});

test('旧项目库内快照按实际案例或别名显示状态，Excel 末列跟随出库和恢复', async t => {
  const root = await mkdtemp(join(tmpdir(),'workbench-reused-case-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = await createProject({projectsDir:root,name:'独立调研',market:'BR',category:'MLB5412',price:100});
  const formerId = 'own:' + 'f'.repeat(32);
  const row = {id:'from-case',来源:'品类案例库',案例ID:formerId,平台:'美客多',站点:'BR',商品ID:'MLB123',
    标题:'Secador da biblioteca',链接:'https://produto.mercadolivre.com.br/MLB-123',详细描述:'原历史快照'};
  const book = await commitProject(project.file,{expectedRevision:project.revision,append:{官网竞品:[row]}});
  const items = [{id:'mercadolibre:MLB321',kind:'own',aliases:[formerId],platform:'mercadolibre',productId:'MLB321',
    title:'历史标题',bullets:['历史要点'],description:'历史详情'}];
  let unavailable = false;
  const cases = async action => {
    assert.equal(action,'list');
    if (unavailable) throw Error('测试占用');
    return {cases:items};
  };
  const app = createWorkbenchApp({root,cases,openLocal:async file => assert.equal(file,book.file)});
  const server = app.listen(0,'127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening',resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const url = base + '/api/v2/projects/' + encodeURIComponent(book.id);
  const list = async () => {
    const result = await (await fetch(url + '/competitors')).json();
    assert.equal(result.revision,book.revision);
    assert.equal(result.workbookError,undefined);
    return result.entries[0];
  };
  const excelStatus = () => execFileSync(process.env.WORKBENCH_PYTHON || 'python',['-X','utf8','-c',[
    'import sys','from openpyxl import load_workbook',
    'w=load_workbook(sys.argv[1]); s=w["竞品选取"]',
    'last=s[1][-1]',
    'assert last.value=="入库状态"; print(s.cell(2,last.column).value); w.close()'
  ].join('\n'),book.file],{encoding:'utf8'}).trim();
  const entry = await list();
  assert.deepEqual([entry.id,entry.reused,entry.archived,entry.status],[items[0].id,true,true,'已入库']);
  assert.equal(excelStatus(),'已入库');
  const before = await readFile(book.file);
  await list();
  assert.deepEqual(await readFile(book.file),before);
  let page;
  if (process.env.WORKBENCH_EGO_TEST === '1') {
    const browser = await launchEgoTestBrowser();
    t.after(() => browser.close());
    page = await browser.newPage();
    await page.goto(base + '/#project/' + encodeURIComponent(book.id));
    const card = page.locator('.competitor-card').filter({hasText:row.标题});
    await card.getByText('已入库',{exact:true}).waitFor();
    assert.equal(await card.getByRole('button').count(),1);
    await card.locator('.competitor-open').click();
    await page.getByRole('dialog').getByText(row.详细描述,{exact:true}).waitFor();
    assert.equal(await page.getByRole('dialog').getByRole('button',{name:'出库',exact:true}).count(),3);
    await page.keyboard.press('Escape');
  }
  const removed = items.pop();
  assert.equal((await list()).status,'');
  assert.equal(excelStatus(),'待入库');
  if (page) {
    await page.getByRole('button',{name:'刷新竞品'}).click();
    await page.locator('.competitor-library-status').waitFor({state:'detached'});
    assert.equal(await page.getByText('已从品类库移除',{exact:true}).count(),0);
    assert.equal(await page.locator('.competitor-card [data-archive-stage]').count(),0);
  }
  unavailable = true;
  assert.equal((await list()).status,'入库状态待核实');
  assert.equal(excelStatus(),'入库状态待核实');
  unavailable = false;
  items.push(removed);
  assert.equal((await fetch(url + '/open-file',{method:'POST'})).status,200);
  assert.equal(excelStatus(),'已入库');
  assert.deepEqual((await readProject(book.file)).sheets.官网竞品,[row]);
});

test('第二步竞品双语详情、键盘返焦和单条入库后刷新', {skip:process.env.WORKBENCH_EGO_TEST !== '1'}, async t => {
  const root = await mkdtemp(join(tmpdir(),'workbench-competitor-panel-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const created = await createProject({projectsDir:root,name:'测试吹风机',market:'BR',category:'MLB5412',price:100});
  const pages = ['1111','2222'].map(id => ({
    id,平台:'美客多',站点:'BR',商品ID:'MLB'+id,标题:'Secador '+id,链接:'https://produto.mercadolivre.com.br/MLB-'+id,
    折后价:85,币种:'BRL',价格核对状态:'已核实',价格依据:'来源页面标价',batch:created.project.batch,
    主图及轮播图:['https://m.media-amazon.com/images/I/demo.jpg','https://m.media-amazon.com/images/W/prefix/images/I/demo._AC_US100_.jpg',
      'https://m.media-amazon.com/images/I/small.jpg'],页面要点:['Ponto um','Ponto dois'],详细描述:'Primeiro parágrafo.\nSegundo parágrafo.',
    中文译文:{标题:{source:'Secador '+id,text:'吹风机 '+id},页面要点:{source:['Ponto um','Ponto dois'],text:['要点一','要点二']}}
  }));
  const ranking = 'https://www.mercadolivre.com.br/mais-vendidos/MLB5412#origin=pdp';
  Object.assign(pages[1],{价格:79,链接:'https://www.mercadolivre.com.br/secador/p/MLB9999?pdp_filters=item_id%3AMLB2222',
    榜单证据位置:ranking,价格证据位置:ranking,榜单类目ID:'MLB5412',排名:7});
  pages.push({id:'us',平台:'Amazon',站点:'US',ASIN:'B012345678',标题:'Reference dryer',链接:'https://www.amazon.com/dp/B012345678',
    batch:created.project.batch,页面要点:['Cold air']});
  await commitProject(created.file,{expectedRevision:created.revision,append:{官网竞品:pages}});
  const cases = (action,input) => runCaseAction(action,input,{casesDir:join(root,'cases')});
  const inventory = () => cases('list',{market:'br',categoryId:'MLB5412'});
  const openedSources = [];
  const app = createWorkbenchApp({root,cases,run:request => execute(request,null,{cases}),
    openBuyerPage:async market => {
      let landed;
      return {goto:async url => { landed=url; openedSources.push({market,url}); }, url:()=>landed};
    }});
  const server = app.listen(0,'127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening',resolve));
  const browser = await launchEgoTestBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1100,height:780}});
  await page.route('https://m.media-amazon.com/**', route => route.fulfill({contentType:'image/svg+xml',
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="'+(route.request().url().endsWith('small.jpg') ? 50 : 400)+'" height="100"/>'}));
  await page.goto('http://127.0.0.1:' + server.address().port + '/#project/' + encodeURIComponent(created.id));
  const rival = page.locator('.competitor-card').filter({hasText:'Secador 2222'});
  const open = rival.locator('.competitor-open');
  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByText('79 BRL',{exact:true}).waitFor();
  await dialog.getByText('要点一',{exact:true}).waitFor();
  await dialog.getByText('Segundo parágrafo.',{exact:false}).waitFor();
  await dialog.getByRole('button',{name:'打开商品来源'}).click();
  await dialog.getByText('已在紫鸟打开商品来源。').waitFor();
  assert.deepEqual(openedSources,[{market:'br',url:pages[1].链接}]);
  const close = dialog.getByRole('button',{name:'关闭',exact:true});
  const before = await close.boundingBox();
  await dialog.locator('.competitor-dialog-body').evaluate(el => el.scrollTop = el.scrollHeight);
  assert.equal((await close.boundingBox()).y,before.y);
  const photos = page.locator('.competitor-gallery .competitor-photo');
  assert.equal(await photos.count(),2);
  const viewer = page.locator('.competitor-photo-viewer');
  await photos.first().click();
  await viewer.locator('img').evaluate(img => img.decode());
  const large = await viewer.boundingBox();
  await viewer.getByRole('button',{name:'关闭大图'}).click();
  await photos.last().click();
  await viewer.locator('img').evaluate(img => img.decode());
  assert.deepEqual(await viewer.boundingBox(),large);
  assert.ok(large.width > 500);
  assert.equal(await viewer.locator('img').evaluate(img => getComputedStyle(img).objectFit),'contain');
  await page.mouse.click(2,2);
  await page.getByRole('button',{name:'关闭大图'}).waitFor({state:'hidden'});
  assert.equal(await close.isVisible(),true);
  await page.mouse.click(2,2);
  await dialog.waitFor({state:'hidden'});
  assert.equal(await open.evaluate(el => document.activeElement === el),true);
  assert.equal(await rival.getByRole('button').count(),1);
  await open.click();
  const panel = page.locator('.competitor-dialog');
  const stage = key => panel.locator('[data-archive-stage="'+key+'"]');
  assert.deepEqual(await panel.locator('[data-archive-stage]').allTextContents(),['入库','入库','入库']);
  const change = async (key,action) => {
    const button = stage(key);
    assert.equal(await button.textContent(),action);
    await button.click();
    const confirm = page.getByRole('dialog',{name:'确认'+action});
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/competitors') && response.request().method()==='GET'),
      confirm.getByRole('button',{name:'确认'+action,exact:true}).click()
    ]);
    await panel.locator('[data-archive-stage="'+key+'"]:enabled').filter({hasText:action === '入库' ? '出库' : '入库'}).waitFor();
    assert.equal(await panel.isVisible(),true);
  };
  await stage('description').click();
  const prompt = page.getByRole('dialog',{name:'确认入库'});
  await prompt.getByText('Secador 2222',{exact:true}).waitFor();
  const promptBox = await prompt.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(Math.abs(promptBox.x + promptBox.width / 2 - viewport.width / 2) < 2);
  assert.ok(Math.abs(promptBox.y + promptBox.height / 2 - viewport.height / 2) < 2);
  assert.equal(await prompt.getByRole('button',{name:'取消'}).evaluate(el => document.activeElement === el),true);
  await page.keyboard.press('Escape');
  await prompt.waitFor({state:'hidden'});
  assert.equal((await inventory()).cases.length,0);
  await change('description','入库');
  await change('title','入库');
  await change('description','出库');
  const [partial] = (await inventory()).cases;
  assert.deepEqual(partial.archivedStages,['title']);
  assert.equal(partial.description,undefined);
  assert.equal(partial.title,'Secador 2222');
  assert.equal(partial.priceUrl,ranking);
  assert.equal(partial.price,79);
  await page.reload();
  await open.click();
  assert.deepEqual(await panel.locator('[data-archive-stage]').allTextContents(),['出库','入库','入库']);
  await change('title','出库');
  assert.equal((await inventory()).cases.length,0);
  assert.equal(await page.getByText('已从品类库移除',{exact:true}).count(),0);
  await change('bullets','入库');
  const [restored] = (await inventory()).cases;
  assert.deepEqual(restored.archivedStages,['bullets']);
  assert.deepEqual(restored.bullets,pages[1].页面要点);
  assert.equal(restored.id,'mercadolibre:MLB2222');
  await close.click();
  await open.and(page.locator(':focus')).waitFor();
  await page.locator('.competitor-open').filter({hasText:'Reference dryer'}).click();
  assert.equal(await dialog.getByRole('link',{name:'打开商品来源'}).getAttribute('href'), pages[2].链接);
  await panel.getByText('价格待核实',{exact:true}).waitFor();
  assert.deepEqual(await panel.locator('[data-archive-stage]').evaluateAll(buttons =>
    buttons.map(button => button.dataset.archiveStage)),['title','bullets']);
});
