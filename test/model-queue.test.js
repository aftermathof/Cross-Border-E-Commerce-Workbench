import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { coordinateModels, runModel } from '../lib/model-queue.js';

test('采集与网页共用四个模型名额，出图最多两张，失败和断开后释放', async () => {
  const child = new EventEmitter();
  child.connected = true;
  const started = [];
  child.send = ({modelReady}) => started.push(modelReady);
  coordinateModels(child);
  child.emit('message',{reserveModel:'采集'});
  const gate = Promise.withResolvers();
  const jobs = ['图1','图2','图3','文案','分析'].map(name=>runModel(async ()=>{
    started.push(name);
    await gate.promise;
    if (name==='图1') throw Error('模拟失败');
  },name.startsWith('图')));
  const finished = Promise.allSettled(jobs);
  await tick();
  assert.deepEqual(started,['采集','图1','图2','文案']);
  child.connected = false;
  child.emit('disconnect');
  await tick();
  assert.equal(started.at(-1),'分析');
  gate.resolve();
  assert.equal((await finished).filter(result=>result.status==='rejected').length,1);
  assert.equal(started.at(-1),'图3');
});
