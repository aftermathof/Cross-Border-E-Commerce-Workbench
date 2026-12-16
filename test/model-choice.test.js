import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultChoice,workbenchCodexModel } from '../public/js/model-defaults.js';
import { selectedModel, withModel } from '../lib/model-choice.js';
import { askWorkbench } from '../lib/workbench-model.js';
import { createImageRunner } from '../skills/image-generation/scripts/providers.js';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';

test('并发文案和图位分别使用指定模型，恢复默认后保留自动回退',async ()=>{
  const classification = defaultChoice(['example','classify']);
  assert.equal(classification.id,'gpt-6.2-sol');
  assert.equal(classification.effort,'medium');
  assert.equal(workbenchCodexModel,'gpt-6.3-astra');
  const codex = {provider:'Codex',model:'gpt-6.2-astra',effort:'high'};
  const agy = {provider:'Antigravity',model:'gemini-4-carbon-low',effort:'low'};
  const providers = {
    hydrogen:async ()=>selectedModel().model,
    codex:async (_,options)=>[selectedModel().model,options.reasoningEffort]
  };
  const render = async ()=>selectedModel();
  const gate = Promise.withResolvers();
  await Promise.all([
    withModel(codex,async ()=>{
      await gate.promise;
      assert.deepEqual(await askWorkbench('标题',{tier:'fast'},providers),[codex.model,'high']);
      const runner = createImageRunner({render:assert.fail},{render});
      assert.equal(await runner('render',{}),codex);
    }),
    withModel(agy,async ()=>{
      gate.resolve();
      assert.equal(await askWorkbench('五点',{},providers),agy.model);
      const runner = createImageRunner({render},{render:assert.fail});
      assert.equal(await runner('render',{}),agy);
    })
  ]);
  assert.equal(selectedModel(),undefined);
  const runner = createImageRunner({render:async()=>{ throw Error('额度不足'); }},{render:async()=>'备用'});
  assert.equal(await runner('render',{}),'备用');
});

test('默认模型和档位可见，选择按步骤和图位隔离，恢复默认后不发送覆盖参数',{
  skip:process.env.WORKBENCH_EGO_TEST !== '1'
},async t=>{
  const server = createWorkbenchApp().listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await new Promise(resolve=>server.once('listening',resolve));
  const browser = await launchEgoTestBrowser();
  t.after(()=>browser.close());
  const page = await browser.newPage();
  const slots = [1,2].map(index=>({index,category:'产品展示',prompt:'拍摄商品',selectedRefs:[]}));
  const state = {slots,refs:[],revision:'1',finished:false};
  await page.route('**/images/workbook',route=>route.fulfill({json:state}));
  await page.route('**/images/activity',route=>route.fulfill({json:{activity:null}}));
  await page.route('**/models/Codex',route=>route.fulfill({json:[
    {id:'gpt-6.3-astra',name:'GPT-6.3-Astra',defaultEffort:'medium',efforts:['low','medium','high']}
  ]}));
  await page.route('**/models/Antigravity',route=>route.fulfill({json:[
    {id:'gemini-4-hydrogen',name:'Gemini 4 Hydrogen',defaultEffort:'medium',efforts:['low','medium','high']}
  ]}));
  const sent = [];
  await page.route('**/projects/example/images',route=>{
    sent.push(route.request().headers()['x-workbench-model']);
    return route.fulfill({json:state});
  });
  await page.goto('http://127.0.0.1:'+server.address().port+'/#images/example');
  const trigger = page.locator('.image-studio .model-trigger');
  await trigger.click();
  assert.equal(await page.locator('.model-trigger[title], .model-picker [title]').count(),0);
  await page.locator('.model-option[aria-pressed=true]').waitFor();
  assert.equal(await page.locator('.model-summary').innerText(),'默认 · Gemini 4 Hydrogen · 推理强度 高');
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuetext'),'高');
  await page.locator('.model-tabs button').first().click();
  await page.locator('.model-option').click();
  await page.getByRole('slider',{name:'推理强度'}).press('End');
  await page.locator('.model-done').click();
  await page.locator('.image-slots button').nth(1).click();
  assert.equal(await trigger.innerText(),'Gemini 4 Hydrogen · 高');
  await page.locator('.image-slots button').first().click();
  await page.reload();
  assert.match(await trigger.innerText(),/Astra · 高/);
  const generate = page.locator('[data-focus="generate"]');
  async function submit() {
    const response = page.waitForResponse(r=>r.url().endsWith('/example/images'));
    await generate.click();
    await response;
    await page.locator('[data-focus="generate"]:enabled').waitFor();
  }
  await submit();
  await trigger.click();
  await page.locator('.model-reset').click();
  await submit();
  assert.deepEqual(sent,['Codex/gpt-6.3-astra/high',undefined]);

  const book = {id:'example',revision:1,project:{market:'BR',batch:1,flow:'selling',name:'测试产品'},sheets:{},
    stages:{keywords:{status:'confirmed'},title:{status:'confirmed'},selling:{status:'draft'}}};
  await page.route('**/api/v2/projects',route=>route.fulfill({json:[{id:book.id}]}));
  await page.route('**/api/v2/projects/example',route=>route.fulfill({json:book}));
  await page.goto('about:blank');
  await page.goto('http://127.0.0.1:'+server.address().port+'/#project/example');
  const project = page.locator('.project-tools .model-trigger');
  assert.equal(await project.innerText(),'Gemini 4 Hydrogen · 中');
  await project.click();
  await page.locator('.model-option[aria-pressed=true]').waitFor();
  await page.getByRole('slider').press('End');
  await page.locator('.model-done').click();
  assert.equal(await project.innerText(),'Gemini 4 Hydrogen · 高');
  assert.equal(await project.getAttribute('title'),null);
  await page.locator('#steps button').nth(2).click();
  assert.equal(await project.innerText(),'Gemini 4 Hydrogen · 中');
  await page.locator('#steps button').nth(3).click();
  assert.equal(await project.innerText(),'Gemini 4 Hydrogen · 高');
  await project.click();
  await page.locator('.model-reset').click();
  assert.equal(await project.innerText(),'Gemini 4 Hydrogen · 中');
});
