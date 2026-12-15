import test from 'node:test';
import assert from 'node:assert/strict';
import { askWorkbench, hydrogenModel, isQuotaError, hydrogenFailure, resolveModelTier, modelEffortArgs } from '../lib/workbench-model.js';

const modelRejection = 'invalid model selection (--model "gemini-4-hydrogen-high" --effort "high"): --effort is not supported for model "gemini-4-hydrogen-high"';

test('模型名已带推理档时不额外传 --effort，避免 CLI 拒绝整个调用', () => {
  assert.deepEqual(modelEffortArgs('gemini-4-hydrogen-high', 'high'), []);
  assert.deepEqual(modelEffortArgs('gemini-4-hydrogen-medium', 'medium'), []);
  assert.deepEqual(modelEffortArgs('opencode-go/deepseek-v4-pro', 'max'), ['--effort', 'max']);
});

test('Antigravity 拒绝所选模型时归类为 AGY_MODEL，额度与模型问题都交给 Codex 接管', async () => {
  assert.equal(hydrogenFailure(null, modelRejection, 300000).code, 'AGY_MODEL');
  assert.equal(hydrogenFailure(null, 'quota exhausted', 300000).code, 'AGY_QUOTA');
  const sources = [];
  await askWorkbench('当前栏目', { onProvider: p => sources.push(p) }, {
    hydrogen: async () => { throw Object.assign(Error(modelRejection), { code: 'AGY_MODEL' }); },
    codex: async () => ({ ok: true })
  });
  assert.deepEqual(sources, ['Codex CLI']);
});

test('任务按 fast / balanced / deep 分层路由推理档位，默认 balanced，Codex 同步沿用对应档位', async () => {
  assert.equal(resolveModelTier().effort, 'medium');
  assert.equal(resolveModelTier({tier:'fast'}).model, 'gemini-4-hydrogen-low');
  assert.equal(resolveModelTier({tier:'deep'}).model, hydrogenModel);
  let codexOptions;
  await askWorkbench('翻译原文', {tier:'fast'}, {
    hydrogen: async () => { throw Object.assign(Error('quota'), {code:'AGY_QUOTA'}); },
    codex: async (_prompt, opts) => { codexOptions = opts; return {ok:true}; }
  });
  assert.equal(codexOptions.reasoningEffort, 'low');
});

test('Hydrogen High 和 Codex 备用收到同一份精简栏目指令，按需启用买家表达原则，不再注入英文 ELI5 模板', async () => {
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
  assert.doesNotMatch(requests[0],/<skill name="eli5">|five-year-old|No exclamation marks/iu);
  assert.doesNotMatch(requests[0],/输出面向买家的文案时/u);
  assert.match(requests[0],/返回标题 JSON/u);
  assert.deepEqual(sources,['Codex CLI']);
  providers.hydrogen = async prompt => { requests.push(prompt); return {ok:'primary'}; };
  assert.deepEqual(await askWorkbench('当前栏目',{...options,buyerCopy:true},providers),{ok:'primary'});
  assert.match(requests.at(-1),/输出面向买家的文案时/u);
  assert.equal(sources.at(-1),'Antigravity CLI');
});

test('诊断仍能区分额度耗尽与网络、登录、格式和限流错误', () => {
  for (const message of ['RESOURCE_EXHAUSTED','Resource has been exhausted (e.g. check quota)','model quota exceeded','You have reached your usage limit','额度已用完'])
    assert.ok(isQuotaError(message),message);
  for (const message of ['invalid login','network timeout','invalid JSON','quota lookup failed',
    'quota reset lookup failed','reached the limit of concurrent requests','RESOURCE_EXHAUSTED: rate limit exceeded'])
    assert.equal(isQuotaError(message),false,message);
});

test('Antigravity 调用失败后原样交给 Codex，双失败时返回 Codex 的原因', async () => {
  const failures = [
    hydrogenFailure(null,'There was a network issue connecting to the server, please try again.',480000),
    hydrogenFailure(null,'Authentication timed out',480000),
    hydrogenFailure(null,'context deadline exceeded',480000),
    hydrogenFailure(null,'too many requests',480000),
    hydrogenFailure({code:'ENOENT'},'',480000),
    Error('invalid JSON')
  ];
  for (const failure of failures) {
    const events = [];
    let primaryPrompt;
    const result = await askWorkbench('生成详细描述', {
      timeoutMs:480000, schema:'description-schema.json', buyerCopy:true,
      onFallback:()=>events.push('fallback'),onProvider:name=>events.push(name)
    }, {
      hydrogen(prompt) { primaryPrompt = prompt; events.push('primary'); throw failure; },
      codex(prompt, options) {
        events.push('backup');
        assert.equal(prompt,primaryPrompt);
        assert.equal(options.schema,'description-schema.json');
        assert.equal(options.timeoutMs,480000);
        return {text:'Descrição'};
      }
    });
    assert.deepEqual(result,{text:'Descrição'});
    assert.deepEqual(events,['primary','fallback','backup','Codex CLI']);
  }
  const codexFailure = Error('Codex 未完成登录验证。');
  await assert.rejects(askWorkbench('生成详细描述',{},{
    hydrogen() { throw failures[0]; },
    codex() { throw codexFailure; }
  }), error => error === codexFailure);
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

test('账号没有可用生图模型属于能力不可用，按模型不可用切到 Codex 而不是报「调用失败」', () => {
  for (const reason of [
    'image failed to generate: no image generation models available',
    'Encountered error in step execution: no image generation models available',
    'no available image generation model',
    'image generation is not available for this account'
  ]) {
    const error = hydrogenFailure({},reason,900000);
    assert.equal(error.code,'AGY_MODEL',reason);
    assert.doesNotMatch(error.message,/Antigravity 调用失败/);
  }
  // Transport errors still keep their diagnostic classification.
  assert.equal(hydrogenFailure({},'socket hang up on upload',900000).code,'AGY_ERROR');
});
