import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { askWorkbench, hydrogenModel, isQuotaError, hydrogenFailure } from '../lib/workbench-model.js';

test('Hydrogen High 和 Codex 备用收到同一份 ELI5 与栏目指令，记录实际完成的 CLI', async () => {
  assert.equal(hydrogenModel, 'gemini-4-hydrogen-high');
  const requests = [], sources = [];
  const options = {onProvider:provider=>sources.push(provider)};
  const providers = {
    hydrogen:async prompt=>{
      requests.push(prompt);
      throw Object.assign(Error('quota exhausted'),{code:'AGY_QUOTA'});
    },
    codex:async prompt=>{requests.push(prompt); return {ok:true};}
  };
  assert.deepEqual(await askWorkbench('返回标题 JSON',options,providers),{ok:true});
  assert.equal(requests.length,2);
  assert.equal(requests[0],requests[1]);
  const skill = await readFile(new URL('../skills/eli5/SKILL.md',import.meta.url),'utf8');
  assert.ok(requests[0].includes('<skill name="eli5">\n'+skill+'\n</skill>'));
  assert.match(requests[0],/返回标题 JSON/u);
  assert.deepEqual(sources,['Codex CLI']);
  providers.hydrogen = async () => ({ok:'primary'});
  assert.deepEqual(await askWorkbench('当前栏目',options,providers),{ok:'primary'});
  assert.equal(sources.at(-1),'Antigravity CLI');
});

test('额度不足才更换 CLI，登录、截断和其他错误保留原原因', async () => {
  for (const message of ['RESOURCE_EXHAUSTED','Resource has been exhausted (e.g. check quota)','model quota exceeded','You have reached your usage limit','额度已用完'])
    assert.ok(isQuotaError(message),message);
  for (const message of ['invalid login','network timeout','invalid JSON','quota lookup failed',
    'quota reset lookup failed','reached the limit of concurrent requests','RESOURCE_EXHAUSTED: rate limit exceeded'])
    assert.equal(isQuotaError(message),false,message);
  const providers = {hydrogen:async()=>{throw Error('invalid JSON');},codex:()=>assert.fail('未耗尽额度时触发了 Codex')};
  await assert.rejects(askWorkbench('当前栏目',{},providers),/invalid JSON/);
});
test('授权等待超时、上游超时和本地生成时限分别提示', () => {
  for (const reason of ['Authentication timed out', 'auth timed out', 'timed out waiting for authentication']) {
    const error = hydrogenFailure({},reason,300000);
    assert.equal(error.code,'AGY_AUTH');
    assert.doesNotMatch(error.message,/300/);
  }
  assert.match(hydrogenFailure({},'context deadline exceeded',300000).message,/上游请求超时/);
  assert.match(hydrogenFailure({killed:true},'',300000).message,/300 秒/);
});
