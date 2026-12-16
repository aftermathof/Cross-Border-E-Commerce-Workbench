import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { traceReply, traceStream } from './run-trace.js';
import { throttled } from './model-queue.js';
import { selectedModel } from './model-choice.js';

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

// Image analysis runs with --ignore-user-config. Both entry points select the same model.
import { workbenchCodexModel } from '../public/js/model-defaults.js';
export { workbenchCodexModel };

export function codexSelection(effort = 'medium') {
  const choice = selectedModel();
  return choice?.provider === 'Codex' ? choice : {provider:'Codex',model:workbenchCodexModel,effort};
}

// Windows can briefly keep the CLI's working directory open after process exit.
export async function removeModelTemp(dir) {
  try {
    await rm(dir, {recursive:true, force:true, maxRetries:6, retryDelay:250});
  } catch (error) {
    console.warn('模型临时目录清理失败', dir, error.code);
  }
}

export async function askCodex(prompt, { schema, timeoutMs = 300_000, reasoningEffort = 'high' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-model-'));
  const output = join(dir, 'result.json');
  try {
    const args = ['exec', '--json', '--model', codexSelection().model, '--ephemeral', '--skip-git-repo-check', '-s', 'read-only',
      '--disable', 'shell_tool', '-c', 'model_reasoning_effort=' + JSON.stringify(reasoningEffort), '-o', output];
    if (schema) args.push('--output-schema', schema);
    await new Promise((resolve, reject) => {
      const child = execFile('codex', [...args, '-'], {
        cwd: dir, windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8'
      }, (error,stdout,stderr) => {
        if (!error) return resolve();
        if (error.killed && error.signal === 'SIGTERM') {
          return reject(Object.assign(new Error(`Codex 请求超时，已等待 ${timeoutMs / 1000} 秒。`), {
            code: 'CODEX_TIMEOUT', status: 504
          }));
        }
        const reason = error.code === 'ENOENT' ? '未找到本机 Codex' : '进程退出，代码 ' + error.code;
        const failure = new Error('Codex ' + reason);
        // Classify CLI diagnostics without exposing stderr or a model's answer in logs.
        if (throttled({message:stderr})) failure.rateLimited = true;
        for (const line of (stdout || '').split(/\r?\n/u)) {
          if (!line.startsWith('{')) continue;
          try {
            const event = JSON.parse(line);
            if (['turn.failed','error'].includes(event.type) && throttled(event.error || event))
              failure.rateLimited = true;
          } catch { /* Ignore partial CLI events. */ }
        }
        reject(failure);
      });
      // A closed stdin only means Codex exited before reading the prompt; the exit callback
      // above reports the real reason, so never let the raw "write EOF" reach the user.
      child.stdin.on('error', error => {
        if (!['EPIPE', 'EOF'].includes(error.code)) reject(error);
      });
      traceStream(child,prompt);
      child.stdin.end(prompt);
    });
    const content = (await readFile(output, 'utf8')).trim();
    traceReply(content);
    try { return JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/gu, '')); }
    catch { throw new Error('Codex 返回的最终结果不是有效 JSON'); }
  } finally { await removeModelTemp(dir); }
}
