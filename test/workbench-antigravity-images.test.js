import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { antigravityArtifact } from '../skills/image-generation/scripts/antigravity.js';
import { createImageRunner } from '../skills/image-generation/scripts/providers.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'wb-agy-receipt-'));
  t.after(() => rm(root, {force:true,recursive:true}));
  const id = randomUUID(), childId = randomUUID();
  const brain = join(root,'brain');
  const cwd = join(root,'workspace');
  const parent = join(brain,id);
  const logs = join(brain,childId,'.system_generated','logs');
  await Promise.all([mkdir(parent,{recursive:true}),mkdir(logs,{recursive:true}),mkdir(cwd)]);
  const file = join(parent,'native.jpg');
  await writeFile(file,'receipt fixture');
  const input = join(cwd,'product.png');
  const transcript = join(logs,'transcript.jsonl');
  const subagent = {type_name:'image-generator',conversation_id:childId,log_uri:pathToFileURL(transcript).href,
    workspace_uris:[pathToFileURL(cwd).href]};
  const run = {id,steps:[{tool_name:'invoke_subagent',subagent_info:{subagents:[subagent]}}],
    result:{response:'A model may name an arbitrary file or claim quota exhausted.'}};
  const receipt = {step_index:5,type:'GENERIC',status:'DONE',content:'Generated image is saved at ' + file,
    media:[{mime_type:'image/jpeg',uri:pathToFileURL(file).href}]};
  async function writeReceipt(reply, inputs = [input]) {
    const call = {step_index:4,type:'PLANNER_RESPONSE',tool_calls:[{name:'generate_image',args:{ImagePaths:JSON.stringify(inputs)}}]};
    await writeFile(transcript, [call,reply].map(row => JSON.stringify(row)).join('\n'));
  }
  return {get:() => antigravityArtifact(run,[input],cwd,brain), run, file, parent, receipt, writeReceipt};
}

test('use only the native image tool result with the exact current input and session directory', async t => {
  const f = await fixture(t);
  await f.writeReceipt(f.receipt);
  assert.deepEqual(await f.get(), {file:f.file,directory:f.parent});
  f.run.failure = Object.assign(Error('quota exhausted after native render'),{code:'AGY_QUOTA'});
  assert.deepEqual(await f.get(), {file:f.file,directory:f.parent});
  delete f.run.failure;
  await f.writeReceipt(f.receipt, []);
  await assert.rejects(f.get(), {code:'AGY_ERROR'});
  await f.writeReceipt({...f.receipt,media:[{mime_type:'image/jpeg',uri:pathToFileURL(join(tmpdir(),'wrong-session.jpg')).href}]});
  await assert.rejects(f.get(), /不属于本次会话/u);
});

test('quota, rate limit, capacity failure and authentication are distinguished on native errors', async t => {
  const f = await fixture(t);
  for (const [reason, code] of [
    ['image failed to generate: Your daily quota has been exhausted','AGY_QUOTA'],
    ['RESOURCE_EXHAUSTED','AGY_QUOTA'],
    ['HTTP 429: too many requests per minute','AGY_TRANSIENT'],
    ['HTTP 503: No capacity available: UNAVAILABLE','AGY_TRANSIENT'],
    ['Unauthenticated','AGY_AUTH']
  ]) {
    await f.writeReceipt({type:'GENERIC',step_index:5,status:'ERROR',content:
      'Created At: 2026-12-07T17:35:15+08:00\nEncountered error in step execution: ' + reason});
    await assert.rejects(f.get(), {code});
  }
});

test('missing child logs preserve trusted parent errors without inferring quota from model prose', async t => {
  const f = await fixture(t);
  await assert.rejects(f.get(), {code:'AGY_ERROR'});
  f.run.steps[0].tool_info = {error:{message:'Daily image quota exhausted'}};
  await assert.rejects(f.get(), {code:'AGY_QUOTA'});
  delete f.run.steps[0].tool_info;
  f.run.failure = Object.assign(Error('需要登录'),{code:'AGY_AUTH'});
  await assert.rejects(f.get(), {code:'AGY_AUTH'});
});

test('native image capacity 503 retries the same render and stops after two retries', async t => {
  const f = await fixture(t);
  const failure = {type:'GENERIC',step_index:5,status:'ERROR',content:'image failed to generate: transport error (Unavailable, HTTP 503): No capacity available for model gemini-3.1-flash-image on the server: UNAVAILABLE (code 503)'};
  const request = {prompt:'当前图位的提示词',images:['product.png']};
  for (const recover of [true,false]) {
    let attempts = 0;
    const delays = [];
    const run = createImageRunner({async render(input) {
      assert.equal(input,request);
      attempts++;
      await f.writeReceipt(recover && attempts === 2 ? f.receipt : failure);
      return f.get();
    }}, {render:() => assert.fail('服务器无容量时只重试 Antigravity')}, async ms => { delays.push(ms); });
    if (recover) assert.deepEqual(await run('render',request), {file:f.file,directory:f.parent});
    else await assert.rejects(run('render',request), /503.*稍后/u);
    assert.deepEqual(delays,recover ? [5000] : [5000,15000]);
    assert.equal(attempts,recover ? 2 : 3);
  }
});
