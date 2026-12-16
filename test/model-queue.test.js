import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { coordinateModels, createScheduler, modelStatus, runModel, throttled } from '../lib/model-queue.js';
import { askWorkbench } from '../lib/workbench-model.js';
import { createImageRunner } from '../skills/image-generation/scripts/providers.js';

test('两家各六路，六张出图占用总名额，跳过暂时无法执行的请求',async ()=>{
  const s = createScheduler();
  const image = await Promise.all(Array.from({length:6},()=>s.acquire('Antigravity',true)));
  const queued = [s.acquire('Antigravity',false),s.acquire('Codex',true)];
  const text = await Promise.all(Array.from({length:6},()=>s.acquire('Codex',false)));
  assert.deepEqual(s.snapshot(),{active:12,limit:12,waiting:2,
    render:{active:6,limit:6},Codex:{active:6,limit:6,max:6},Antigravity:{active:6,limit:6,max:6}});
  text.pop()('ok');
  assert.equal(s.snapshot().waiting,2);
  image.pop()('ok');
  const granted = await Promise.all(queued);
  assert.equal(s.snapshot().waiting,0);
  assert.equal(s.snapshot().active,12);
  for(const done of [...image,...text,...granted]) done('ok');
  assert.equal(s.snapshot().active,0);
});

test('子进程报告限流，独立降并发，成功后每 30 秒最多恢复一路',async ()=>{
  let now = 0;
  const s = createScheduler(undefined,()=>now);
  const child = new EventEmitter();
  child.connected = true;
  child.send = ()=>{};
  coordinateModels(child,s);
  child.emit('message',{reserveModel:'采集',provider:'Codex'});
  await tick();
  assert.equal(s.snapshot().Codex.active,1);
  child.emit('message',{releaseModel:'采集',result:'limited'});
  assert.equal(s.snapshot().Codex.limit,3);
  assert.equal(s.snapshot().Antigravity.limit,6);
  for (const [at,status,limit] of [[29999,'ok',3],[30000,'failed',3],[31000,'ok',4],
    [31001,'ok',4],[61000,'ok',5],[91000,'ok',6],[121000,'ok',6]]) {
    now = at;
    (await s.acquire('Codex',false))(status);
    assert.equal(s.snapshot().Codex.limit,limit);
  }
  assert.ok(throttled(Error('HTTP 429: too many requests')));
  assert.ok(!throttled(Error('ECONNRESET')));
});

test('采集子进程断开时释放已占用名额并清除待执行请求', async ()=>{
  const s = createScheduler({total:1,Codex:3,Antigravity:2,render:2});
  const child = new EventEmitter();
  child.connected = true;
  const started = [];
  child.send = ({modelReady}) => started.push(modelReady);
  coordinateModels(child,s);
  for(const reserveModel of ['甲','乙']) child.emit('message',{reserveModel,provider:'Codex'});
  const next = s.acquire('Antigravity',false);
  await tick();
  assert.deepEqual(started,['甲']);
  assert.equal(s.snapshot().waiting,2);
  child.connected = false;
  child.emit('disconnect');
  (await next)('ok');
  assert.equal(s.snapshot().active,0);
  assert.equal(s.snapshot().waiting,0);
});

test('生图和文字回退按实际提供方计数，失败不泄漏名额',async ()=>{
  const fail = async()=>{ throw Error('network'); };
  const runner = createImageRunner({render:fail},{render:async()=>modelStatus()});
  const image = await runner('render',{prompt:'test'});
  assert.equal(image.render.active,1);
  assert.equal(image.Codex.active,1);
  assert.equal(image.Antigravity.active,0);
  const text = await askWorkbench('test',{}, {hydrogen:fail,codex:async()=>modelStatus()});
  assert.equal(text.Codex.active,1);
  assert.equal(text.active,1);
  assert.equal(text.render.active,0);
  await assert.rejects(runModel('Antigravity',true,fail),/network/);
  assert.equal(modelStatus().active,0);
});
