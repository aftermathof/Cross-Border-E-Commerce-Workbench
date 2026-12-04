import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { runCaseAction } from '../lib/case-library.js';
import { readProject } from '../lib/project-workbook.js';
import { runWorkbenchCLI } from '../lib/workbench-cli.js';
import { execute } from '../skills/workflow/run.js';
import { exampleDescription, exampleMapping, exampleTerm, exampleTitle } from './fixtures/listing-material.js';

test('新建页先显示两级类目，末级可直接手填并用完整路径区分重名', {
  skip: process.env.WORKBENCH_EGO_TEST !== '1'
}, async t => {
  const submissions = [];
  const finish = Promise.withResolvers();
  t.after(() => finish.resolve({}));
  const historyRoot = await mkdtemp(join(tmpdir(),'workbench-create-history-'));
  t.after(() => rm(historyRoot,{recursive:true,force:true}));
  const server = createWorkbenchApp({root:historyRoot,run:async request => {
    submissions.push(request);
    return finish.promise;
  }}).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const browser = await launchEgoTestBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const catalogGate = Promise.withResolvers();
  let tableReads = 0;
  const legacyRequests = [];
  await page.route(url => url.pathname === '/category-cache.json', async route => {
    tableReads++;
    await catalogGate.promise;
    await route.continue();
  });
  await page.route(url => url.pathname === '/api/v2/category-options', async route => {
    legacyRequests.push(route.request().url());
    await route.fulfill({status:404, json:{error:'此服务没有类目接口。'}});
  });
  const firstCatalog = page.waitForRequest(request =>
    ['/category-cache.json', '/api/v2/category-options'].includes(new URL(request.url()).pathname));
  await page.goto('http://127.0.0.1:' + server.address().port + '/#new');
  const market = page.getByLabel('目标市场', {exact:true});
  const root = page.getByLabel('首级类目', {exact:true});
  const leaf = page.getByRole('textbox', {name:'末级类目', exact:true});
  const price = page.getByLabel('价格', {exact:true});
  assert.deepEqual(await page.locator('form .field').evaluateAll(fields =>
    fields.slice(0, 4).map(field => field.firstElementChild.textContent)),
    ['首级类目', '末级类目', '目标市场', '价格']);
  const [rootBox, leafBox, marketBox, priceBox] = await Promise.all(
    [root, leaf, market, price].map(field => field.boundingBox()));
  assert.ok(rootBox.x < leafBox.x && marketBox.x < priceBox.x);
  assert.ok(Math.abs(rootBox.y - leafBox.y) <= 1 && Math.abs(marketBox.y - priceBox.y) <= 1);
  assert.ok(leafBox.y + leafBox.height <= marketBox.y);
  assert.equal(await leaf.inputValue(), '');
  assert.equal(await leaf.evaluate(input => input.type === 'text' && !input.list && !input.placeholder), true);
  assert.equal(await page.getByRole('button', {name:/展开末级类目/}).count(), 0);
  try {
    await root.fill('信息技术');
    assert.equal(new URL((await firstCatalog).url()).pathname, '/category-cache.json');
    await leaf.fill('网络电缆');
    await root.fill('电子产品、音频和视频');
    assert.equal(await leaf.inputValue(), '');
    await root.fill('');
  } finally {
    catalogGate.resolve();
  }
  await leaf.focus();
  assert.equal(await page.getByRole('listbox').count(), 0);
  await leaf.fill('网络电缆');
  assert.equal(await page.getByRole('listbox').count(), 0);
  await page.getByRole('button', {name:'展开首级类目', exact:true}).click();
  await page.getByRole('option', {name:/电子产品、音频和视频/}).click();
  assert.equal(await root.inputValue(), 'Eletrônicos, Áudio e Vídeo / Electrónica, Audio y Video');
  assert.equal(await leaf.inputValue(), '网络电缆');
  await market.selectOption('br');
  assert.equal(await root.inputValue(), 'Eletrônicos, Áudio e Vídeo');
  assert.equal(await leaf.inputValue(), '网络电缆');

  await market.selectOption('mx');
  assert.equal(await root.inputValue(), '');
  assert.equal(await leaf.inputValue(), '');
  await page.getByRole('button', {name:'展开首级类目', exact:true}).click();
  await page.getByRole('option', {name:/工具.*Herramientas/}).click();
  assert.equal(await root.inputValue(), 'Herramientas');
  await page.locator('#nav-history').click();
  await page.getByRole('heading', {name:'历史项目', exact:true}).waitFor();
  await page.locator('#nav-new').click();
  await market.selectOption('br');
  await page.getByRole('button', {name:'展开首级类目', exact:true}).click();
  await page.getByRole('option', {name:/电子产品、音频和视频/}).click();
  await leaf.fill('网络电缆');
  await root.fill('Informática');
  assert.equal(await leaf.inputValue(), '');
  await leaf.fill('网络电缆');
  assert.equal(await page.getByRole('listbox').count(), 0);
  await price.fill('99');
  const submit = page.getByRole('button', {name:'开始调研', exact:true});
  await submit.click();
  await page.getByText(/同名.*(?:填写|输入).*完整路径或\s*ID/).waitFor();
  assert.equal(submissions.length, 0);
  const fullPath = '信息技术 › USB电缆和集线器 › 电缆 › 网络电缆';
  await leaf.fill(fullPath);
  const accepted = page.waitForResponse(response => response.request().method() === 'POST' &&
    new URL(response.url()).pathname === '/api/v2/projects');
  await submit.click();
  assert.equal((await accepted).status(), 202);
  assert.equal(submissions.length, 1);
  const {market: site, rootCategory, category} = submissions[0].data;
  assert.equal(site, 'br');
  assert.ok(['信息技术', 'Informática'].includes(rootCategory));
  assert.equal(category, fullPath);
  await page.waitForURL('**/#history');
  await page.getByRole('heading',{name:fullPath+' · 巴西'}).waitFor();
  await page.reload();
  await page.getByRole('heading',{name:fullPath+' · 巴西'}).waitFor();
  await page.locator('#nav-new').click();
  for (const control of [market,root,leaf,price,page.getByLabel('产品资料（选填）')])
    assert.equal(await control.inputValue(),'');
  await market.selectOption('mx');
  await root.fill('工具');
  await leaf.fill('MLM1234');
  await price.fill('80');
  await submit.click();
  await page.waitForURL('**/#history');
  await page.getByRole('heading',{name:'MLM1234 · 墨西哥'}).waitFor();
  assert.equal(await page.locator('.history-card').count(),2);
  assert.deepEqual(submissions.map(r=>r.data.price),['99','80']);
  assert.equal(tableReads, 2);
  assert.deepEqual(legacyRequests, []);
});

test(
  'Ego Lite 工作台从产品信息到第七步本品入库，重新改稿时关闭入库入口',
  {
    skip: process.env.WORKBENCH_EGO_TEST !== '1'
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'workbench-v2-ui-'));
    const requests = [];
    const libraryReads = [];
    const cases = (action,data) => {
      libraryReads.push(action);
      return runCaseAction(action,data,{casesDir:join(root,'cases')});
    };
    const sampleId = 'mercadolibre:MLB12345678';
    const sampleName = 'Secador de cabelo profissional rosa-claro, 1.800 W, 127 V, com 4 velocidades, 3 níveis de temperatura, botão independente de ar frio, filtro removível e 1 bocal incluso para secar o cabelo em casa';
    const selectedUse = material => (material.references || []).filter(ref => ref.caseId === sampleId).map(ref => ref.id);
    const features = [
      ['冷风键', '切换为冷风整理头发', 'Mude para o ar frio para finalizar o penteado.'],
      ['风速可调', '按需要选择风量', 'Escolha a velocidade do ar durante a secagem.'],
      ['挂环', '用完可悬挂收纳', 'Use a alça para pendurar o secador de cabelo após o uso.'],
      ['集风嘴', '将风导向当前发束', 'Direcione o ar para a mecha com o bico concentrador.'],
      ['可拆后网', '便于清理进风口', 'Retire a grade traseira para limpar a entrada de ar.'],
      ['轻量机身', '长时间手持更轻松', 'Corpo leve para segurar com conforto ao secar os fios.'],
      ['加长电源线', '插座较远也能灵活使用', 'Cabo longo para movimentar o secador com liberdade.']
    ];
    const materialFrom = prompt => JSON.parse(prompt.split('\n').findLast(line => line.startsWith('{"product":')));
    let titleCalls = 0;
    let pointsCalls = 0;
    let descCalls = 0;
    let descriptionInput;
    const firstTitle = Promise.withResolvers();
    const firstSelling = Promise.withResolvers();
    const sellingRepair = Promise.withResolvers();
    const firstPoints = Promise.withResolvers();
    const firstDescription = Promise.withResolvers();
    const services = {
      collect: async ({ source }) => ({
        rows: source === 'mercado'
          ? { 官网竞品: [{ id: 'br1', 商品ID: 'MLB5550001', 平台: '美客多', 标题: 'Secador de cabelo', 详细描述: 'Descrição do concorrente para uso diário.' }] }
          : {},
        done: true
      }),
      ask: async (prompt) => {
        if (prompt.includes('逐条完整翻译')) return {translations:[{id:1,text:'吹风机'},{id:2,text:'日用吹风机详情'}]};
        if (prompt.includes('提供本地语言'))
          return { query: 'secador de cabelo', englishQuery: 'hair dryer' };
        if (prompt.includes('归纳竞品差异'))
          return { missing:[{productKey:'P1',dimension:'电压',field:'电压',reason:'确认适用电源'}],
            analysis:[{productKey:'P1',dimension:'电压',competitorValue:'未披露',impact:'电源兼容性',finding:'现有证据不足'}] };
        if (prompt.includes('根据用户刚确认的本品资料')) {
          const id=JSON.parse(prompt.slice(prompt.indexOf('[{"id":')).split('\n来源规则')[0])[0].id;
          return {updates:[{id,ownValue:'220 V',impact:'适用 220 V 电源',finding:'竞品电压未披露'}]};
        }
        if (prompt.includes('依据市场证据拆解'))
          return { terms: [exampleTerm('secador',{sourceKeys:['K1']})] };
        if (prompt.includes('为用户确认的词组补全分层和标题适用依据')) {
          const input = JSON.parse(prompt.split('\n').findLast(line => line.startsWith('{"market"')));
          return {terms:input.terms.map(term => exampleTerm(term))};
        }
        if (prompt.includes('标题 195–200')) {
          if (titleCalls === 0) await firstTitle.promise;
          const material = materialFrom(prompt);
          assert.ok(material.keywords.some(row => row.term === 'secador de cabelo'));
          if (titleCalls === 1) {
            assert.ok(!material.keywords.some(row => row.term === 'secador'));
            const supplied = material.facts.find(row=>row.field==='电压');
            assert.equal(supplied.value,'220 V，已核对铭牌');
            assert.equal(supplied.evidence,undefined);
          }
          if (titleCalls === 4) assert.ok(material.keywords.some(row => row.term === 'secador leve'));
          if (material.feedback === '只调整标题措辞') {
            titleCalls++;
            return {...exampleTitle};
          }
          if (material.previous) {
            assert.equal(material.previous.text, exampleTitle.text);
            assert.equal(material.feedback, '  把日常使用改为日常护理\n保留原有参数。  ');
            titleCalls++;
            return {...exampleTitle, text:exampleTitle.text.replace('no dia a dia', 'na rotina'),
              zh:exampleTitle.zh.replace('日常整理发型', '日常护理时整理发型')};
          }
          titleCalls++;
          return {...exampleTitle,used:selectedUse(material)};
        }
        if (prompt.includes('补全候选卖点缺失字段')) {
          await sellingRepair.promise;
          return {repairs:[{number:features.length+1,fields:{reason:'缺少独立证据'}}]};
        }
        if (prompt.includes('提取本批卖点候选')) {
          await firstSelling.promise;
          const material = materialFrom(prompt);
          return {candidates: [...features.map(([feature, benefit]) => {
            const fact = material.facts.find(row => row.value.includes(feature));
            assert.ok(fact, '候选需要表单中的本品事实 ' + feature);
            return {...exampleMapping(feature, feature), themeKey:feature, point:benefit, feature, benefit, priority:2,
              factIds:[fact.id], factQuotes:[{factId:fact.id,quote:feature}], reason:'本品资料已确认此功能'};
          }), {
            ...exampleMapping('测试备选',''), themeKey:'测试备选', point:'本品是否带有挂环？', feature:'挂环',
            benefit:'备选方向', factIds:[]
          }]};
        }
        if (prompt.includes('JSON {points:[{text,zh,type:')) {
          const material = materialFrom(prompt);
          if (++pointsCalls === 1) await firstPoints.promise;
          assert.equal(material.sellingCandidates.length, 6);
          assert.equal(material.keywords.length, 0);
          return {
            used:selectedUse(material),
            points: material.sellingCandidates.map(row => {
              const feature = row.matchConfirmedFacts ? features[5] : features.find(([name]) => name === row.feature);
              return {
                text: (material.feedback ? 'Ajustado: ' : '') + feature[2],
                zh: (material.feedback ? '优化后：' : '') + (row.benefit || row.point),
                type: '卖点', candidateId: row.id,
                factIds: row.matchConfirmedFacts ? [material.facts.find(fact => fact.value.includes(feature[0])).id] : row.factIds
              };
            })
          };
        }
        if (prompt.includes('生成完整详细描述')) {
          const material = materialFrom(prompt);
          descriptionInput = material.points;
          if (++descCalls === 1) await firstDescription.promise;
          assert.equal(material.sellingCandidates.length, 6);
          assert.equal(material.competitorDescriptions.length, 1);
          assert.equal(material.competitorDescriptions[0].excerpt, 'Descrição do concorrente para uso diário.');
          return material.feedback
            ? { text: 'Secador de cabelo otimizado para uso diário. ' + exampleDescription.text, zh: '优化后的日常吹风机详细描述。' + exampleDescription.zh }
            : {...exampleDescription,used:selectedUse(material)};
        }
        throw Error('未识别的测试步骤');
      },
      cases
    };
    const server = createWorkbenchApp({
      root, cases,
      run: async (request, controls) => {
        requests.push(request);
        if (['confirm','write'].includes(request.action)) return runWorkbenchCLI(request, controls, services);
        if (request.action !== 'create') return execute(request, null, {...services,onProgress:controls.progress});
        const dir = await mkdtemp(join(root, 'creating-'));
        controls.attach(dir);
        try { return await execute(request, dir, services); }
        finally { controls.attach(null); await rm(dir,{recursive:true,force:true}); }
      }
    }).listen(0, '127.0.0.1');
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    });
    await new Promise((resolve) => server.once('listening', resolve));
    const browser = await launchEgoTestBrowser();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async text => { window.copiedDescription = text; } }
      });
    });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const button = (name) => page.getByRole('button', { name, exact: true });
    const heading = (name) => page.getByRole('heading', { name, exact: true });
    await page.goto('http://127.0.0.1:' + server.address().port);
    const sidebar = page.locator('#app-sidebar');
    const main = page.locator('#main');
    const separator = page.getByRole('separator', { name: '调整侧栏宽度' });
    const defaultSidebar = await sidebar.boundingBox();
    assert.equal(defaultSidebar.width, 222);
    const edge = defaultSidebar.x + defaultSidebar.width - 1;
    await page.mouse.move(edge, defaultSidebar.y + 200);
    await page.mouse.down();
    await page.mouse.move(edge + 60, defaultSidebar.y + 200, { steps: 5 });
    await page.mouse.up();
    assert.equal((await sidebar.boundingBox()).width, 282);
    assert.equal((await main.boundingBox()).x, 282);
    await separator.press('ArrowLeft');
    assert.equal((await sidebar.boundingBox()).width, 272);
    await separator.dblclick({ position: { x: 4, y: 200 } });
    assert.equal((await sidebar.boundingBox()).width, 222);
    await page.locator('#tb-toggle-sidebar').click();
    await separator.waitFor({ state: 'hidden' });
    await page.locator('#tb-toggle-sidebar').click();
    await separator.waitFor();
    assert.equal(await page.locator('form [placeholder]').count(), 0);
    await page.getByLabel('价格', {exact:true}).fill('189.00');
    await page.getByLabel('产品资料（选填）').fill('1600 W；' + features.map(([feature]) => feature).join('、'));
    const market = page.getByRole('combobox', { name: '目标市场', exact: true });
    assert.equal(await market.inputValue(), '');
    assert.deepEqual(await market.getByRole('option').allTextContents(), ['巴西', '墨西哥']);
    await button('开始调研').click();
    assert.equal(await market.evaluate(field => field.validity.valueMissing && field.form.noValidate), true);
    await page.getByText('请选择目标市场。',{exact:true}).waitFor();
    assert.equal(await market.getAttribute('aria-invalid'), 'true');
    assert.equal(requests.length, 0);
    await market.selectOption('br');
    await page.getByText('请选择目标市场。',{exact:true}).waitFor({state:'hidden'});
    await page.getByLabel('首级类目', {exact:true}).fill('美容和个人护理');
    await page.getByLabel('末级类目', {exact:true}).fill('MLB5412');
    const priceField = page.getByLabel('价格', {exact:true});
    await priceField.fill('0');
    await button('开始调研').click();
    await page.getByText('请输入大于零且最多两位小数的价格。',{exact:true}).waitFor();
    assert.equal(requests.length, 0);
    await priceField.fill('189.00');
    await button('开始调研').click();
    await page.waitForURL('**/#history');
    await page.locator('.history-card a').first().click();
    await heading('关键词 · 待确认').waitFor();
    assert.equal(requests.some(r=>r.action==='supply'),false);
    const supplement = page.getByRole('textbox',{name:/电压.*确认适用电源/});
    await supplement.fill('220 V');
    const source = page.locator('.supplement-question details');
    assert.equal(await source.locator('summary').innerText(),'参考竞品（1）');
    assert.doesNotMatch(await supplement.getAttribute('aria-label') || await page.locator('.supplement-question label').innerText(),/Secador de cabelo/);
    assert.equal(await button('选择案例并生成标题').count(), 0);
    await button('保存补充资料并更新关键词').click();
    await page.waitForFunction(()=>document.querySelector('.supplement-question textarea')?.value==='220 V' && !document.querySelector('.supplement-question button')?.disabled && !document.querySelector('.supplement-question textarea').disabled);
    const terms = page.getByLabel('另外添加关键词');
    await terms.waitFor();
    const progress = page.locator('details').filter({has:page.locator('summary', {hasText:'采集进度'})}).first();
    assert.equal(await progress.evaluate(node=>node.open),false);
    await progress.locator('summary').first().click();
    await progress.getByText('竞品参数与买家反馈对比 · 已完成',{exact:true}).waitFor();
    await progress.getByText('关键词提取 · 已完成',{exact:true}).waitFor();
    assert.equal(await progress.getByText(/^关键词确认/).count(),0);
    assert.doesNotMatch(await progress.innerText(), /查看蓝鲸跳过原因|缺项或无法核实跳过/);
    assert.doesNotMatch(await progress.innerText(),/\d+\s*批/);
    assert.equal(await page.getByText('本品入库',{exact:true}).count(),0);
    const chip = page.locator('.title-keywords button').first();
    assert.equal(await chip.getAttribute('aria-pressed'),'true');
    await chip.click();
    assert.equal(await chip.getAttribute('aria-pressed'),'false');
    await chip.click();
    assert.equal(await terms.inputValue(),'');
    assert.equal(await terms.evaluate(e=>e.spellcheck),false);
    await terms.fill('secador de cabelo');
    await terms.press('Enter');
    assert.equal(await terms.locator('..').evaluate(label => getComputedStyle(label).borderTopStyle), 'solid');
    for (const [id,title] of [['MLB12345677','Secador Mondial'],['MLB12345678',sampleName]]) {
      await cases('archiveCompetitor',{kind:'competitor',platform:'mercadolibre',market:'br',
        categoryName:'吹风机',localName:'Secador de cabelo',categoryId:'MLB5412',productId:id,
        title,url:'https://produto.mercadolivre.com.br/'+id.replace('MLB','MLB-')+'-secador',sourceEvidence:'选材验收',
        bullets:['Penteado diário.'],description:'Uso em casa.',price:500,priceType:'current',priceCurrency:'BRL',priceSource:'规格价 R$ 500'});
    }
    async function checkControls(labels, outside = false) {
      const confirm = button(labels.at(-1));
      const footer = confirm.locator('..');
      const panel = outside ? footer.locator('xpath=preceding-sibling::*[1]') : confirm.locator('xpath=ancestor::section[1]');
      const controls = await panel.locator(':scope > .field > span, :scope > .case-choice > summary, :scope > .confirmation-actions > button').allTextContents();
      assert.deepEqual(controls,outside ? labels.slice(0,-1) : labels);
      if (outside) {
        const desktop = page.viewportSize();
        for (const viewport of [desktop,{width:375,height:812}]) {
          await page.setViewportSize(viewport);
          const layout = await confirm.evaluate(button => {
            const panel = button.parentElement.previousElementSibling;
            const key = button.getBoundingClientRect();
            const upper = panel.querySelector('.right-actions > button').getBoundingClientRect();
            return {gap: key.top - panel.getBoundingClientRect().bottom, rightOffset: key.right - upper.right};
          });
          assert.ok(layout.gap >= 0, `确认按钮在 ${viewport.width}px 宽度下与文案框重叠 ${-layout.gap}px`);
          assert.ok(Math.abs(layout.rightOffset) < 1, `按钮右边缘在 ${viewport.width}px 宽度下相差 ${layout.rightOffset}px`);
        }
        await page.setViewportSize(desktop);
        assert.equal(await footer.evaluate(el => el === el.parentElement.lastElementChild),true);
      } else {
        assert.equal(await panel.evaluate(el => el.lastElementChild.matches('.confirmation-actions') &&
          el === el.parentElement.lastElementChild),true);
      }
      const afterInput = panel.locator(':scope > .field + .case-choice');
      assert.equal(await afterInput.evaluate(el => getComputedStyle(el).borderTopStyle),'none');
    }
    const chooseReference = async name => {
      const summary = page.locator('summary').filter({hasText:'调整'+name+'参考案例'});
      const picker = summary.locator('..');
      assert.equal(await picker.evaluate(el => el.tagName === 'DETAILS' && !el.open),true);
      const beforeJobs = requests.length, beforeReads = libraryReads.length;
      await summary.focus();
      await summary.press('Enter');
      const option=page.getByRole('checkbox',{name:sampleName,exact:true});
      await option.waitFor();
      assert.equal(await option.isChecked(),false);
      const short = picker.getByRole('checkbox',{name:'Secador Mondial',exact:true});
      const [shortBox,longBox] = await Promise.all([short.boundingBox(),option.boundingBox()]);
      assert.deepEqual([shortBox.x,shortBox.width,shortBox.height],[longBox.x,longBox.width,longBox.height]);
      const label = picker.getByText(sampleName,{exact:true});
      const lines = await label.evaluate(span => {
        const range = document.createRange();
        range.selectNodeContents(span);
        return [...range.getClientRects()].map(r=>r.left);
      });
      assert.ok(lines.length > 1 && lines.every(left => Math.abs(left-lines[0]) < 1));
      await option.check();
      await summary.click();
      await option.waitFor({state:'hidden'});
      await summary.click();
      assert.equal(await option.isChecked(),true);
      assert.equal(requests.length,beforeJobs);
      assert.deepEqual(libraryReads.slice(beforeReads),['list']);
    };
    async function reopenDuringJob(label, reload) {
      const before = requests.length;
      const progress = page.locator('#status').filter({hasText:label});
      await progress.waitFor();
      if (reload) {
        await button('← 返回上一步').click();
        await button('刷新页面').click();
      }
      else {
        await page.locator('#nav-history').click();
        await page.locator('.history-card a').first().click();
      }
      await progress.waitFor();
      await heading('项目资料').waitFor({timeout:5000});
      assert.equal(await page.locator('#steps').isVisible(),true);
      assert.equal(await button('读入 Excel 修改').isDisabled(),true);
      const back = button('← 返回上一步');
      if (reload) {
        assert.match(await page.locator('#steps [aria-current="step"]').innerText(), /产品信息/);
        assert.equal(await back.count(),0);
      } else assert.equal(await back.isEnabled(),true);
      assert.equal(requests.length,before);
    }
    async function checkGenerationProgress(savedStage, nextStage, gate) {
      const label = '正在生成' + nextStage;
      try {
        await page.locator('#status').filter({hasText:new RegExp('^' + label + '$')}).waitFor();
        await reopenDuringJob(label, nextStage === '标题');
        const jobs = await (await page.request.get(new URL('/api/v2/projects', page.url()).href)).json();
        const active = jobs.find(project => project.job);
        assert.equal(active.progress, label);
        const job = await (await page.request.get(new URL('/api/v2/jobs/' + active.job, page.url()).href)).json();
        const labels = job.timeline.map(event => event.label);
        const saving = labels.indexOf('正在保存' + savedStage);
        const preparing = labels.indexOf('正在准备' + nextStage + '的资料和参考案例');
        assert.ok(saving >= 0 && saving < preparing && preparing < labels.indexOf(label), labels.join(' → '));
      } finally { gate.resolve(); }
    }
    await checkControls(['另外添加关键词', '调整标题参考案例', '确认关键词并生成标题']);
    await chooseReference('标题');
    await button('确认关键词并生成标题').click();
    await checkGenerationProgress('关键词', '标题', firstTitle);
    await page.locator('#status').filter({hasText:/^$/}).waitFor({state:'attached'});
    assert.match(await page.locator('#steps [aria-current="step"]').innerText(), /产品信息/);
    await button('下一步 →').click();
    await button('下一步 →').click();
    await heading('标题 · 待确认').waitFor();
    assert.equal(titleCalls, 1);
    assert.deepEqual(requests.find(request => request.action === 'confirm').data.selectedIds, [sampleId]);
    await button('← 返回上一步').click();
    await heading('关键词 · 已确认').waitFor();
    assert.equal(await supplement.inputValue(),'220 V');
    await supplement.fill('220 V，已核对铭牌');
    await button('下一步 →').click();
    await button('← 返回上一步').click();
    assert.equal(await supplement.inputValue(),'220 V，已核对铭牌');
    await page.locator('.title-keywords button').filter({hasText:/^secador，/}).click();
    await button('确认关键词并重新生成标题').click();
    await button('优化标题').waitFor();
    assert.equal(titleCalls, 2);
    await button('← 返回上一步').click();
    assert.equal(await supplement.inputValue(),'220 V，已核对铭牌');
    assert.equal(await terms.inputValue(), '');
    assert.equal(await page.locator('.title-keywords button').filter({hasText:/^secador de cabelo，/}).getAttribute('aria-pressed'),'true');
    const navigationRequests = requests.length;
    await button('下一步 →').click();
    assert.equal(requests.length, navigationRequests);
    assert.equal(titleCalls, 2);
    const feedback = page.getByLabel('继续优化', { exact: true });
    await checkControls(['继续优化', '调整标题参考案例', '优化标题', '确认标题'],true);
    const before = requests.length;
    await feedback.fill('  把日常使用改为日常护理\n保留原有参数。  ');
    await button('优化标题').click();
    await page.locator('.title-review > pre').filter({hasText:'日常护理时整理发型'}).waitFor();
    await heading('标题 · 待确认').waitFor();
    assert.equal(titleCalls, 3);
    assert.deepEqual(requests.slice(before).map(request => request.action), ['write']);
    assert.equal(await button('选择案例并生成五点描述').count(), 0);
    await button('确认标题').click();
    try { await reopenDuringJob('正在提取候选卖点', false); }
    finally { firstSelling.resolve(); }
    try { await page.locator('#status').filter({hasText:'正在补全候选卖点缺失字段'}).waitFor(); }
    finally { sellingRepair.resolve(); }
    await heading('候选卖点 · 待确认').waitFor();
    const sellingChips = page.locator('.selling-candidates button');
    assert.equal(await sellingChips.count(), 8);
    for (let i = 0; i < 7; i++) assert.equal(await sellingChips.nth(i).getAttribute('aria-pressed'), 'true');
    const pending = sellingChips.filter({hasText:'本品是否带有挂环？'});
    assert.equal(await page.getByText(/待核实候选/).count(), 0);
    assert.equal(await pending.getAttribute('aria-pressed'), 'false');
    await pending.click();
    assert.equal(await pending.getAttribute('aria-pressed'), 'true');
    await pending.click();
    await sellingChips.nth(5).click();
    await sellingChips.nth(6).click();
    const extraSelling = page.getByLabel('另外添加卖点');
    await extraSelling.fill('回车补充后取消');
    await extraSelling.press('Enter');
    const extraChip = sellingChips.filter({hasText:'回车补充后取消'});
    assert.equal(await extraChip.getAttribute('aria-pressed'), 'true');
    await extraChip.click();
    await extraSelling.fill('突出集风嘴使用');
    await checkControls(['另外添加卖点', '调整五点描述参考案例', '确认候选卖点并生成五点描述']);
    await chooseReference('五点描述');
    await button('确认候选卖点并生成五点描述').click();
    await checkGenerationProgress('候选卖点', '五点描述', firstPoints);
    assert.deepEqual(requests.find(request => request.action==='confirm' && request.data.stage==='selling').data.additionalPoints,['突出集风嘴使用']);
    await heading('五点描述 · 待确认').waitFor();
    const pointRows = page.locator('.description-points > li');
    assert.equal(await pointRows.count(), 6);
    const first = pointRows.first();
    const original = first.locator('.result-text');
    const originalText = await original.textContent();
    assert.equal(await original.getAttribute('lang'), 'pt-BR');
    assert.equal(await first.locator('.meter').innerText(), [...originalText.normalize('NFC')].length + ' / 120');
    const copyPoint = first.getByRole('button', {name:'复制第 1 条五点描述'});
    assert.equal(await copyPoint.textContent(), '复制');
    const statusBeforeCopy = await page.locator('#status').textContent();
    await copyPoint.click();
    assert.equal(await copyPoint.textContent(), '已复制');
    assert.equal(await page.locator('#status').textContent(), statusBeforeCopy);
    assert.equal(await pointRows.nth(1).locator('[data-copy]').textContent(), '复制');
    assert.equal(await page.evaluate(() => window.copiedDescription), originalText);
    await copyPoint.filter({hasText:/^复制$/}).waitFor();
    assert.equal(pointsCalls, 1);
    assert.equal(await button('选择案例并生成五点描述').count(), 0);
    await page.getByLabel('继续优化').first().fill('突出冷风定型');
    await button('优化五点描述').click();
    await page.locator('.description-points p').filter({ hasText: '优化后：切换为冷风整理头发' }).waitFor();
    assert.equal(pointsCalls, 2);
    await checkControls(['继续优化', '调整五点描述参考案例', '优化五点描述', '调整详细描述参考案例', '确认五点描述并生成详细描述']);
    await chooseReference('详细描述');
    await button('确认五点描述并生成详细描述').click();
    await checkGenerationProgress('五点描述', '详细描述', firstDescription);
    await heading('详细描述 · 待确认').waitFor();
    assert.equal(await button('下一步 →').count(), 0);
    assert.equal(await heading('本品入库').count(), 0);
    assert.equal(descCalls, 1);
    const written = await readProject(requests.find(request=>request.file).file);
    const cited = written.sheets.案例引用.filter(row=>row.caseId===sampleId && row.pointId);
    assert.deepEqual([...new Set(cited.map(row=>row.stage))].sort(),['description','points','title']);
    for (const stage of ['selling','points'])
      assert.deepEqual(requests.find(r=>r.action==='confirm' && r.data.stage===stage).data.selectedIds,[sampleId]);
    assert.equal(await button('选择案例并生成详细描述').count(), 0);
    await checkControls(['继续优化', '调整详细描述参考案例', '优化详细描述', '确认详细描述'],true);
    await page.getByLabel('继续优化').first().fill('补充日常护理开头');
    await button('优化详细描述').click();
    await page.locator('.copy-review > pre').filter({ hasText: '优化后的日常吹风机详细描述。' }).waitFor();
    assert.equal(descCalls, 2);
    await button('确认详细描述').click();
    await heading('本品入库').waitFor();
    assert.equal(await page.locator('#steps li').count(), 7);
    assert.match(await page.locator('#steps [aria-current="step"]').innerText(), /本品入库/);
    await button('← 返回上一步').click();
    await heading('详细描述 · 已确认').waitFor();
    await button('刷新页面').click();
    await heading('详细描述 · 已确认').waitFor();
    assert.equal(await heading('本品入库').count(), 0);
    await button('下一步 →').click();
    await heading('本品入库').waitFor();
    const file = requests.find(request=>request.file).file;
    const beforeTitleEdit = await readProject(file);
    for (let i=0; i<4; i++) await button('← 返回上一步').click();
    await page.getByLabel('继续优化').first().fill('只调整标题措辞');
    await button('优化标题').click();
    await heading('标题 · 待确认').waitFor();
    await button('确认标题').click();
    await heading('标题 · 已确认').waitFor();
    const afterTitleEdit = await readProject(file);
    assert.notEqual(beforeTitleEdit.sheets.标题[0].text,afterTitleEdit.sheets.标题[0].text);
    assert.equal(afterTitleEdit.project.sellingContext,beforeTitleEdit.project.sellingContext);
    for (const [stage,sheet] of [['selling','卖点提取'],['points','五点'],['description','详细描述']]) {
      assert.deepEqual(afterTitleEdit.sheets[sheet],beforeTitleEdit.sheets[sheet]);
      assert.deepEqual(afterTitleEdit.stages[stage],beforeTitleEdit.stages[stage]);
    }
    for (let i=0; i<4; i++) await button('下一步 →').click();
    await heading('本品入库').waitFor();
    assert.equal(await page.locator('section').filter({has:heading('本品入库')}).locator('dd').nth(2).innerText(),exampleTitle.text);
    const listing = page.locator('section').filter({has:heading('本品入库')}).locator('dd');
    async function importCopy(sheet, text, zh) {
      execFileSync(process.env.WORKBENCH_PYTHON || 'python', ['-X','utf8','-c', `import sys
from openpyxl import load_workbook
w = load_workbook(sys.argv[1])
r = next(r for r in w['生成链接内容'] if r[2].value == sys.argv[2] and '最新版' in r[1].value)
r[3].value, r[4].value = sys.argv[3:5]
w.save(sys.argv[1])`, file, sheet, text, zh]);
      await button('读入 Excel 修改').click();
    }
    const excelTitle = exampleTitle.text.replace('no dia a dia','na rotina');
    await importCopy('标题', excelTitle, exampleTitle.zh);
    await heading('标题 · 待复核').waitFor();
    await button('确认标题').click();
    await heading('标题 · 已确认').waitFor();
    const imported = await readProject(file);
    for (const stage of ['selling','points','description'])
      assert.deepEqual(imported.stages[stage],afterTitleEdit.stages[stage]);
    assert.deepEqual(imported.sheets.卖点提取,afterTitleEdit.sheets.卖点提取);
    for (let i=0; i<4; i++) await button('下一步 →').click();
    await heading('本品入库').waitFor();
    assert.equal(await listing.nth(2).innerText(),excelTitle);

    const points = imported.sheets.五点.find(row=>row.id==='current');
    const excelPoints = points.text.replace('Ajustado: ', '');
    assert.notEqual(excelPoints,points.text);
    await importCopy('五点', excelPoints, points.zh.replace('优化后：',''));
    await heading('五点描述 · 待复核').waitFor();
    await button('确认五点描述并重新生成详细描述').click();
    await heading('详细描述 · 待确认').waitFor();
    assert.equal(descCalls,3);
    assert.equal(descriptionInput.text,excelPoints);
    await button('确认详细描述').click();
    await heading('本品入库').waitFor();
    assert.deepEqual(await listing.nth(3).locator('li').allTextContents(),excelPoints.split('\n'));
    assert.equal(await listing.nth(4).textContent(),exampleDescription.text);

    const excelDescription = 'Antes de começar, leia as instruções. ' + exampleDescription.text;
    await importCopy('详细描述', excelDescription, '开始前请阅读说明。' + exampleDescription.zh);
    await heading('详细描述 · 待复核').waitFor();
    await button('确认详细描述').click();
    await heading('本品入库').waitFor();
    assert.equal(await listing.nth(4).textContent(),excelDescription);
    assert.equal(descCalls,3);
    await button('← 返回上一步').click();
    for (let i = 0; i < 4; i++) await button('← 返回上一步').click();
    await terms.fill('secador leve');
    await button('确认关键词并重新生成标题').click();
    await heading('标题 · 待确认').waitFor();
    assert.equal(titleCalls, 5);
    await button('下一步 →').click();
    await heading('候选卖点 · 待复核').waitFor();
    await button('下一步 →').click();
    const savedPoints = page.getByRole('heading',{name:/^五点描述 · (已确认|待复核)$/});
    await savedPoints.waitFor();
    assert.ok(await savedPoints.locator('xpath=ancestor::section[1]').innerText().then(value => value.includes(features[0][2])));
    await button('下一步 →').click();
    assert.equal(await button('下一步 →').count(), 0);
    assert.equal(await heading('本品入库').count(), 0);
    assert.deepEqual(errors, []);
  }
);
