import { execFile } from 'node:child_process';
import { traceStream } from '../../../lib/run-trace.js';
import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { imageSourceFiles } from './media.js';
import { codexSelection } from '../../../lib/codex-model.js';

function cleanMessage(value) {
  return String(value || '').replace(/Bearer\s+\S+|sk-[A-Za-z0-9_-]{12,}/giu, '***').slice(0, 500);
}

function codexGenerateHeader({images = [], productCount, designRefCount = 0, limitedViewpoints = false, packedOwn = false, secondaryRefFocus = ''}) {
  const count = Number.isInteger(productCount) ? productCount : Math.max(0, images.length - designRefCount);
  const lines = [
    'Call the native image_generation tool exactly once. Report tool errors.'
  ];
  if (count > 0) {
    lines.push(
      `Images 1..${count} are PRODUCT IDENTITY REFERENCES only. Preserve the product's exact industrial design, colors, materials, buttons, and proportions, but NEVER copy-paste or lock onto the uploaded photo's flat angle or scale—re-photograph it freshly in the new 3D camera space specified below.`
    );
    if (packedOwn) lines.push('Image 1 is a contact sheet of the selected product photos. Use its visible angles and accessories as evidence. Do not copy its grid.');
    if (limitedViewpoints || (count === 1 && !packedOwn)) {
      lines.push(
        'Limited-view 3D inference (direct pass-through): infer unseen or oblique product surfaces faithfully from visible design language, thickness, materials, and symmetry without inventing contradictory parts.'
      );
    }
  }
  if (designRefCount > 0) {
    const primary = count + 1;
    const focus = typeof secondaryRefFocus === 'string' ? secondaryRefFocus.trim() : '';
    const secondary = designRefCount > 1
      ? focus
        ? ` Image ${primary + 1} is a SECONDARY DESIGN REFERENCE — borrow ONLY (${focus}).`
        : ` Image ${primary + 1} is a SECONDARY DESIGN REFERENCE for subtle detail/typography accents only.`
      : '';
    lines.push(
      `Image ${primary} is the CAREFULLY SELECTED PRIMARY DESIGN & LAYOUT REFERENCE. Borrow composition, lighting, and typography where consistent with the execution prompt.${secondary} Follow the execution prompt for people, clothing, location, props, action, result, camera, and exact localized copy. Use product photos for product identity.`
    );
  }
  return lines.join('\n');
}

// The exec client saves native images under its new thread id, even with a read-only sandbox.
// Images are attached by the client before inference. The model needs no file or shell access.
export async function runCodex({cwd, prompt, images = [], schema, generate = false, productCount, designRefCount = 0, limitedViewpoints = false, packedOwn = false, secondaryRefFocus = ''}) {
  const files = await imageSourceFiles(cwd,images);
  const {model,effort} = codexSelection();
  const args = ['exec', '--model', model, '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
    '-s', 'read-only', '--disable', 'shell_tool', '--disable', 'apps', '--disable', 'plugins',
    '--disable', 'hooks', '--disable', 'multi_agent', '--disable', 'view_image',
    '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0', '-c', 'model_reasoning_effort='+JSON.stringify(effort),
    generate ? '--enable' : '--disable', 'image_generation', '--json'];
  if (schema) args.push('--output-schema', schema);
  for (const image of files) args.push('--image', image);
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
    const input = generate
      ? codexGenerateHeader({images, productCount, designRefCount, limitedViewpoints, packedOwn, secondaryRefFocus}) + '\n' + prompt
      : prompt;
    traceStream(child,input);
    child.stdin.end(input);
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
