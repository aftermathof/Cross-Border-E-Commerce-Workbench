import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { askWorkbench } from '../lib/workbench-model.js';
import { traceStream } from '../lib/run-trace.js';
import { launchEgoTestBrowser } from './fixtures/ego-browser.js';
import { createImageRunner } from '../skills/image-generation/scripts/providers.js';
import { contextUsage } from '../public/js/context-usage.js';

test('历史调用按本机基准显示占用，缓存和推理不重复计数，多步累计不当窗口用量',()=>{
  const record = {provider:'Antigravity',model:'gemini-4-hydrogen-medium',input:65942,outputTokens:8853,thinking:7704};
  assert.equal(contextUsage(record).used,74795);
  assert.equal(contextUsage(record).window,1048576);
  assert.equal(contextUsage({...record,turns:3}).used,undefined);
  assert.equal(contextUsage({...record,turns:3,lastStepTokens:34567}).used,34567);
  const codex = {provider:'Codex',model:'gpt-6.3-astra',input:14460,cached:8832,outputTokens:5};
  assert.equal(contextUsage(codex).used,14465);
  assert.equal(contextUsage(codex).window,258400);
  assert.equal(contextUsage({...codex,window:100000,used:100}).used,100);
  assert.equal(contextUsage({...codex,compacted:true}).used,undefined);
});

test('出图调用保留原始附件、子会话和上下文，保存错误与调用状态分开',async t=>{
  const runner = createImageRunner({async render(request) {
    const stdout = new PassThrough();
    traceStream({stdout},request.prompt);
    const events = [
      {event:'init',conversation_id:'parent',init:{context_window:10000}},
      {event:'step_update',step_update:{subagent_info:{subagents:[
        {type_name:'image-generator',conversation_id:'child'}
      ]}}},
      {event:'result',result:{response:'返回成功',context_tokens_used:2000}}
    ];
    stdout.end(events.map(event=>JSON.stringify(event)).join('\n')+'\n');
    assert.deepEqual(request.images,['product.png','reference.png']);
  }});
  const server = createWorkbenchApp({async run() {
    await runner('render',{prompt:'原始执行稿',images:['product.png','reference.png']});
    throw Error('写入失败');
  }}).listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await new Promise(resolve=>server.once('listening',resolve));
  const api='http://127.0.0.1:'+server.address().port+'/api/v2/';
  await fetch(api+'projects',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  const [row] = await (await fetch(api+'runs')).json();
  assert.equal(row.session,'parent');
  assert.deepEqual(row.children,['child']);
  assert.deepEqual(row.images,['product.png','reference.png']);
  assert.equal(row.used/row.window,0.2);
  assert.equal(row.error,undefined);
  assert.equal(row.taskError,'写入失败');
});

test('运行记录按项目隔离，备用模型单列，提示词与输出按需读取',async t=>{
  const gate = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const server = createWorkbenchApp({
    async run({data},{created,progress}) {
      created(data.name);
      progress('生成五点描述');
      return askWorkbench('商品资料',{},{
        async hydrogen() { throw Error('本次调用失败'); },
        async codex(prompt) {
          const stdout = new PassThrough();
          traceStream({stdout},prompt+' '+data.name+' Bearer examplekey');
          const emit = event=>stdout.write(JSON.stringify(event)+'\n');
          emit({type:'thread.started',thread_id:data.name+'-session'});
          if (data.name==='甲') {
            pending.resolve();
            await gate.promise;
          }
          emit({type:'context.compacted'});
          emit({type:'item.completed',item:{type:'agent_message',text:'<b>商品</b>'}});
          emit({type:'turn.completed',usage:{input_tokens:1200,output_tokens:80}});
          stdout.end();
          return {done:true};
        }
      });
    }
  }).listen(0,'127.0.0.1');
  t.after(()=>{gate.resolve(); server.close();});
  await new Promise(resolve=>server.once('listening',resolve));
  const origin = 'http://127.0.0.1:'+server.address().port;
  const api = origin+'/api/v2/';
  const start = name=>fetch(api+'projects',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({name})});
  await start('甲');
  await pending.promise;
  await start('乙');
  const response = await fetch(api+'runs');
  const capacity = JSON.parse(response.headers.get('X-Workbench-Concurrency'));
  assert.equal(capacity.Codex.active,1);
  assert.equal(capacity.Antigravity.active,0);
  const rows = await response.json();
  assert.equal(rows.length,4);
  const running = rows.find(row=>row.session==='甲-session');
  assert.equal(running.ended,undefined);
  assert.equal(running.fallback,true);
  assert.equal(rows.filter(row=>row.error).length,2);
  const [done] = await (await fetch(api+'runs?project='+encodeURIComponent('乙'))).json();
  assert.equal(done.input,1200);
  assert.equal(done.outputTokens,80);
  assert.ok(done.window>0);
  assert.equal(done.used,undefined);
  assert.equal(done.compacted,true);
  assert.equal(done.prompt,undefined);
  const detail = await (await fetch(api+'runs/'+done.id)).json();
  assert.match(detail.prompt,/乙 \*\*\*/);
  assert.equal(detail.output,'<b>商品</b>');
  if (process.env.WORKBENCH_EGO_TEST !== '1') return;
  const browser = await launchEgoTestBrowser();
  t.after(()=>browser.close());
  const page = await browser.newPage();
  await page.goto(origin+'/#history');
  await page.locator('#run-toggle').click();
  await page.locator('#run-list .run-card').first().waitFor();
  await page.locator('.run-spinner').waitFor();
  const summary = page.getByText('全局并发调度',{exact:true});
  await summary.waitFor();
  const meters = page.locator('.capacity-meters strong');
  assert.equal(await meters.first().isVisible(),false);
  await summary.click();
  await meters.first().waitFor();
  assert.deepEqual(await meters.allTextContents(),['1 / 6','0 / 6','0 / 6']);
  assert.match(await page.locator('.run-capacity').innerText(),/等待执行 0 项/);
  assert.match(await page.locator('.run-card[data-state=运行中] .run-timing').innerText(),/已运行/);
  gate.resolve();
  await page.selectOption('#run-scope','乙');
  await page.selectOption('#run-state','已完成');
  await page.waitForFunction(()=>document.querySelector('.capacity-meters strong')?.textContent==='0 / 6');
  assert.equal(await page.locator('.run-card').count(),1);
  const card = page.locator('.run-card');
  assert.match(await card.innerText(),/推理强度/);
  assert.doesNotMatch(await card.innerText(),/乙|备用/);
  await card.click();
  const detailView = page.getByRole('dialog');
  assert.ok(await detailView.isVisible());
  await page.locator('.run-reply summary').click();
  assert.equal(await page.locator('.run-reply pre').textContent(),'<b>商品</b>');
  assert.equal(await page.locator('.run-reply b').count(),0);
  assert.match(await page.locator('.run-context').innerText(),/已报告压缩事件/);
  await page.mouse.click(5,5);
  assert.equal(await detailView.isVisible(),false);
  assert.equal(await page.locator('#run-panel').isVisible(),true);
  await card.click();
  await page.keyboard.press('Escape');
  await detailView.waitFor({state:'hidden'});
  assert.equal(await page.locator('#run-panel').isVisible(),true);
  await page.locator('#heading').click();
  assert.equal(await page.locator('#run-panel').isVisible(),false);
  await page.locator('#run-toggle svg').click();
  await page.locator('#run-title').click();
  await summary.waitFor();
  assert.equal(await meters.first().isVisible(),false);
  assert.equal(await page.locator('#run-panel').isVisible(),true);
  await page.locator('#nav-new').click();
  assert.equal(await page.locator('#run-panel').isVisible(),false);
  assert.equal(new URL(page.url()).hash,'#new');
  await page.route('**/api/v2/runs',route=>route.fulfill({json:[{...done,model:'gpt-6.3-astra',
    label:'正在生成标题',effort:'medium',used:90500,window:258400}]}));
  await page.route('**/api/v2/runs/'+done.id,route=>route.fulfill({json:{prompt:'长提示词'.repeat(3000)}}));
  await page.locator('#run-toggle').click();
  await card.locator('progress').waitFor();
  assert.match(await card.locator('progress + .run-timing').innerText(),/开始[\s\S]*耗时 .*秒/);
  assert.match(await card.innerText(),/90\.5k\/258\.4k \(35%\)/);
  await card.click();
  const bounds = await detailView.boundingBox();
  assert.ok(Math.abs(bounds.x+bounds.width/2-page.viewportSize().width/2)<1);
  assert.ok(Math.abs(bounds.y+bounds.height/2-page.viewportSize().height/2)<1);
  await detailView.getByText('完整提示词').click();
  await detailView.locator('pre').waitFor();
  await page.setViewportSize({width:390,height:700});
  const body = detailView.locator('.run-detail-body');
  const x = detailView.getByRole('button',{name:'关闭运行详情'});
  const top = (await x.boundingBox()).y;
  assert.ok(await body.evaluate(el=>{
    el.scrollTop=el.scrollHeight;
    return el.scrollTop>0 && el.scrollWidth<=el.clientWidth;
  }));
  assert.equal((await x.boundingBox()).y,top);
  await x.click();
  assert.equal(await page.locator('#run-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#run-panel').isVisible(),false);
  await page.locator('#run-toggle').click();
  await page.locator('#run-close').click();
  assert.equal(await page.locator('#run-toggle').getAttribute('aria-expanded'),'false');
});
