import { execFile } from 'node:child_process';
import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

function cleanMessage(value) {
  return String(value || '').replace(/Bearer\s+\S+|sk-[A-Za-z0-9_-]{12,}/giu, '***').slice(0, 500);
}

// The exec client saves native images under its new thread id, even with a read-only sandbox.
// Images are attached by the client before inference. The model needs no file or shell access.
export async function runCodex({cwd, prompt, images = [], schema, generate = false}) {
  const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
    '-s', 'read-only', '--disable', 'shell_tool', '--disable', 'apps', '--disable', 'plugins',
    '--disable', 'hooks', '--disable', 'multi_agent', '--disable', 'view_image',
    '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0', '-c', 'model_reasoning_effort="medium"',
    generate ? '--enable' : '--disable', 'image_generation', '--json'];
  if (schema) args.push('--output-schema', schema);
  for (const image of images) args.push('--image', image);
  args.push('-');
  const timeout = generate ? 900000 : 420000;

  return new Promise((resolve, reject) => {
    const child = execFile('codex', args, {cwd, timeout, windowsHide:true, encoding:'utf8', maxBuffer:8 * 1024 * 1024},
      (error, stdout, stderr) => {
        let threadId, message, finished = false, failure;
        for (const line of stdout.split(/\r?\n/u)) {
          if (!line.trim()) continue;
          let event;
          try { event = JSON.parse(line); } catch { continue; }
          if (event.type === 'thread.started') threadId = event.thread_id;
          if (event.type === 'item.completed' && event.item?.type === 'agent_message') message = event.item.text;
          if (event.type === 'turn.completed') finished = true;
          if (event.type === 'turn.failed' || event.type === 'error') failure = event.error?.message || event.message;
        }
        if (error || !finished) {
          if (error?.code === 'ENOENT') return reject(Error('未找到本机 Codex CLI，请安装并使用 codex login 登录。'));
          if (error?.killed) return reject(Object.assign(Error(`Codex 超时，已等待 ${timeout / 60000} 分钟。`), {code:'CODEX_TIMEOUT'}));
          const detail = failure || stderr.trim().split(/\r?\n/u).filter(line => !/\bWARN\b/u.test(line)).at(-1);
          const reason = cleanMessage(detail || error?.code || '会话未正常结束');
          const problem = Error('Codex 调用失败。' + reason);
          if (/ECONNRESET|ETIMEDOUT|socket hang up|connection reset|stream disconnected|temporarily unavailable/i.test(reason))
            problem.code = 'CODEX_TRANSIENT';
          return reject(problem);
        }
        if (schema) {
          try { return resolve(JSON.parse(message)); }
          catch { return reject(Object.assign(Error('视觉模型未返回有效的 JSON 结果。'), {code:'IMAGE_ANALYSIS_FORMAT'})); }
        }
        resolve({threadId, message});
      });
    child.stdin.on('error', () => {});
    child.stdin.end(generate
      ? 'Call the native image_generation tool exactly once and use any attached product photo as its visual reference. Report tool errors.\n' + prompt
      : prompt);
  });
}

export async function generatedFile({threadId, message}) {
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(threadId)) throw Error('Codex 未返回本次生图会话标识。');
  const generatedRoot = join(resolve(process.env.CODEX_HOME || join(homedir(), '.codex')), 'generated_images');
  const threadRoot = join(generatedRoot, threadId);
  // Never take a path from model prose or search other sessions when no image was produced.
  let files = [];
  try {
    if (dirname(await realpath(threadRoot)) !== await realpath(generatedRoot)) throw Error('Codex 生成物目录异常。');
    files = (await readdir(threadRoot, {withFileTypes:true})).filter(entry => entry.isFile() && /\.png$/iu.test(entry.name));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!files.length) throw Error('Codex 未在本次会话中生成图片。' + cleanMessage(message));
  if (files.length !== 1) throw Error(`本次会话生成了 ${files.length} 张图片，无法确定对应成图。`);
  return {file:join(threadRoot, files[0].name), directory:threadRoot};
}
