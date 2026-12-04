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
import { execute } from '../skills/workflow/run.js';

test('旧项目库内快照按实际案例或别名显示状态，Excel 末列跟随出库和恢复', async t => {
  const root = await mkdtemp(join(tmpdir(),'workbench-reused-case-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const project = await createProject({projectsDir:root,name:'独立调研',market:'BR',category:'MLB5412',price:100});
  const formerId = 'own:' + 'f'.repeat(32);
  const row = {id:'from-case',来源:'品类案例库',案例ID:formerId,平台:'美客多',站点:'BR',商品ID:'MLB123',
    标题:'Secador da biblioteca',链接:'https://produto.mercadolivre.com.br/MLB-123',详细描述:'原历史快照'};
  const book = await commitProject(project.file,{expectedRevision:project.revision,append:{官网竞品:[row]}});
  const items = [{id:'mercadolibre:MLB321',kind:'own',aliases:[formerId],platform:'mercadolibre',productId:'MLB321'}];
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
    'import sys','from openpyxl import load_workbook','from openpyxl.utils import get_column_letter',
    'w=load_workbook(sys.argv[1]); s=w["竞品选取"]',
    'last=[c for c in s[1] if not s.column_dimensions[get_column_letter(c.column)].hidden][-1]',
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
    await card.getByRole('button',{name:'出库 · ' + row.标题}).waitFor();
    assert.equal(await card.getByRole('button',{name:/^(更新入库|入库) ·/}).count(),0);
    await card.locator('.competitor-open').click();
    await page.getByRole('dialog').getByText(row.详细描述,{exact:true}).waitFor();
    await page.keyboard.press('Escape');
  }
  const removed = items.pop();
  assert.equal((await list()).status,'已从品类库移除');
  assert.equal(excelStatus(),'已从品类库移除');
  if (page) {
    await page.getByRole('button',{name:'刷新竞品'}).click();
    await page.getByText('已从品类库移除',{exact:true}).waitFor();
    assert.equal(await page.locator('.competitor-archive-actions button').count(),0);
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
    主图及轮播图:['https://m.media-amazon.com/images/I/demo.jpg'],页面要点:['Ponto um','Ponto dois'],详细描述:'Primeiro parágrafo.\nSegundo parágrafo.',
    中文译文:{标题:{source:'Secador '+id,text:'吹风机 '+id},页面要点:{source:['Ponto um','Ponto dois'],text:['要点一','要点二']}}
  }));
  const ranking = 'https://www.mercadolivre.com.br/mais-vendidos/MLB5412#origin=pdp';
  Object.assign(pages[1],{链接:'https://www.mercadolivre.com.br/secador/p/MLB9999?pdp_filters=item_id%3AMLB2222',
    榜单证据位置:ranking,价格证据位置:ranking,榜单类目ID:'MLB5412',排名:7});
  await commitProject(created.file,{expectedRevision:created.revision,append:{官网竞品:pages}});
  const cases = (action,input) => runCaseAction(action,input,{casesDir:join(root,'cases')});
  const inventory = () => cases('list',{market:'br',categoryId:'MLB5412'});
  const app = createWorkbenchApp({root,cases,run:request => execute(request,null,{cases})});
  const server = app.listen(0,'127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening',resolve));
  const browser = await launchEgoTestBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1100,height:780}});
  await page.route('https://m.media-amazon.com/**', route => route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"/>'}));
  await page.goto('http://127.0.0.1:' + server.address().port + '/#project/' + encodeURIComponent(created.id));
  const rival = page.locator('.competitor-card').filter({hasText:'Secador 2222'});
  const open = rival.locator('.competitor-open');
  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByText('要点一',{exact:true}).waitFor();
  await dialog.getByText('Segundo parágrafo.',{exact:false}).waitFor();
  const close = dialog.getByRole('button',{name:'关闭',exact:true});
  const before = await close.boundingBox();
  await dialog.locator('.competitor-dialog-body').evaluate(el => el.scrollTop = el.scrollHeight);
  assert.equal((await close.boundingBox()).y,before.y);
  await dialog.locator('.competitor-photo').first().click();
  await page.getByRole('button',{name:'关闭大图'}).waitFor();
  await page.mouse.click(2,2);
  await page.getByRole('button',{name:'关闭大图'}).waitFor({state:'hidden'});
  assert.equal(await close.isVisible(),true);
  await page.mouse.click(2,2);
  await dialog.waitFor({state:'hidden'});
  assert.equal(await open.evaluate(el => document.activeElement === el),true);
  const archive = rival.getByRole('button',{name:'入库 · Secador 2222',exact:true});
  await archive.click();
  const archivePrompt = page.getByRole('dialog',{name:'确认入库'});
  await archivePrompt.getByText('Secador 2222',{exact:true}).waitFor();
  const promptBox = await archivePrompt.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(Math.abs(promptBox.x + promptBox.width / 2 - viewport.width / 2) < 2);
  assert.ok(Math.abs(promptBox.y + promptBox.height / 2 - viewport.height / 2) < 2);
  assert.equal(await archivePrompt.getByRole('button',{name:'取消'}).evaluate(el => document.activeElement === el),true);
  await page.keyboard.press('Escape');
  await archivePrompt.waitFor({state:'hidden'});
  assert.equal(await archive.evaluate(el => document.activeElement === el),true);
  assert.equal((await inventory()).cases.length,0);
  await archive.click();
  await archivePrompt.getByRole('button',{name:'确认入库'}).click();
  await rival.getByRole('button',{name:'出库 · Secador 2222'}).waitFor();
  assert.deepEqual((await inventory()).cases.map(item=>item.id),['mercadolibre:MLB2222']);
  await commitProject(created.file,{expectedRevision:(await readProject(created.file)).revision,
    append:{官网竞品:[{...pages[1],折后价:82,详细描述:'Descrição atualizada.'}]}});
  await page.reload();
  await rival.getByRole('button',{name:'出库 · Secador 2222'}).waitFor();
  const update = rival.getByRole('button',{name:'更新入库 · Secador 2222'});
  assert.equal(await update.count(),1);
  await update.click();
  const updatePrompt = page.getByRole('dialog',{name:'确认更新入库'});
  assert.equal(await updatePrompt.getByRole('link').getAttribute('href'),pages[1].链接);
  assert.match(await updatePrompt.innerText(),/82 BRL/);
  await updatePrompt.getByText('查看将写入的原文').click();
  await updatePrompt.getByText('Descrição atualizada.',{exact:true}).waitFor();
  await updatePrompt.getByRole('button',{name:'取消'}).click();
  assert.equal((await inventory()).cases[0].price,85);
  await update.click();
  await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/competitors') && response.request().method()==='GET'),
    updatePrompt.getByRole('button',{name:'确认更新入库'}).click()
  ]);
  const [latest] = (await inventory()).cases;
  assert.equal(latest.priceUrl,ranking);
  assert.deepEqual(latest.priceRanking,{url:ranking,categoryId:'MLB5412',rank:7});
  assert.equal(latest.price,82);
  assert.equal(latest.description,'Descrição atualizada.');
  assert.equal(latest.id,'mercadolibre:MLB2222');
  const remove = rival.getByRole('button',{name:'出库 · Secador 2222'});
  const removePrompt = page.getByRole('dialog',{name:'确认出库'});
  await remove.click();
  await removePrompt.getByRole('button',{name:'取消'}).click();
  assert.equal((await inventory()).cases.length,1);
  await remove.click();
  await removePrompt.getByRole('button',{name:'确认出库'}).click();
  await archive.waitFor();
  assert.equal((await inventory()).cases.length,0);
  await page.reload();
  await archive.waitFor();
  await page.getByRole('button',{name:'入库 · Secador 1111'}).waitFor();
  await archive.click();
  await archivePrompt.getByRole('button',{name:'确认入库'}).click();
  await rival.getByRole('button',{name:'出库 · Secador 2222'}).waitFor();
  assert.deepEqual((await inventory()).cases.map(item=>item.id),['mercadolibre:MLB2222']);
});
