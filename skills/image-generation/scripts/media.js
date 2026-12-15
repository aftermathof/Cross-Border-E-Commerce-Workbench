import { execFile } from 'node:child_process';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_DOWNLOAD = 8 * 1024 * 1024;
const MAX_LOCAL = 32 * 1024 * 1024;
const MAX_DECODED_PNG = 150 * 1024 * 1024;
const pythonScript = fileURLToPath(new URL('./raster.py', import.meta.url));
const windowsScript = fileURLToPath(new URL('../../excel-generation/scripts/fetch-cdn-image.ps1', import.meta.url));

export async function imageSourceFiles(cwd, images) {
  if (!images.length) return [];
  try {
    const root = await realpath(cwd);
    return await Promise.all(images.map(async image => {
      const file = resolve(cwd,image);
      if (dirname(file)!==root || !(await lstat(file)).isFile() || await realpath(file)!==file)
        throw Error('参考图必须是本次临时目录中的图片文件。');
      return file;
    }));
  } catch (cause) {
    throw Object.assign(Error('参考图文件不可用，请重新选择或上传。',{cause}),{code:'IMAGE_INPUT_INVALID',status:422});
  }
}

function runBytes(command, args, input, maxBuffer, timeout) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {windowsHide:true, encoding:'buffer', maxBuffer, timeout}, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      if (error.code === 'ENOENT') return reject(Error(`找不到 ${basename(command)}，请检查安装路径。`));
      if (error.killed) return reject(Error('操作超时。'));
      const detail = stderr.toString('utf8').trim().split(/\r?\n/u).filter(Boolean).slice(0, 2).join(' ').slice(0, 380);
      reject(Error(detail || `进程退出码 ${error.code}`));
    });
    child.stdin.on('error', () => {}); // An early subprocess exit is reported by execFile.
    child.stdin.end(input);
  });
}

function mercadoUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('参考图链接无效。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !/(^|\.)mlstatic\.com$/iu.test(url.hostname)) {
    throw Error('参考图须来自美客多静态图库的 HTTPS 链接。');
  }
  return url;
}

function httpError(status) {
  return Object.assign(Error(`图库返回 HTTP ${status}。`), {retryable:[408,500,502,503,504].includes(status)});
}

async function windowsDownload(url) {
  try {
    return await runBytes('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      windowsScript, '-ImageUrl', url.href, '-MercadoOnly'], undefined, MAX_DOWNLOAD + 1024, 20000);
  } catch (error) {
    const status = /^CDN_HTTP_(\d+)$/u.exec(error.message);
    if (status) throw httpError(Number(status[1]));
    if (error.message === 'CDN_LIMIT') throw Error('参考图超过 8 MB。');
    if (error.message === 'CDN_ORIGIN') throw Error('图库跳转到不支持的来源。');
    if (error.message === 'CDN_REDIRECT') throw Error('图库跳转无效或次数过多。');
    if (error.message === 'CDN_TIMEOUT' || error.message === '操作超时。') throw Error('再次连接图库时超时。');
    throw Error('再次下载原图时连接中断。', {cause:error});
  }
}

async function nativeDownload(url) {
  const signal = AbortSignal.timeout(12000);
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(url, {signal, redirect:'manual', headers:{accept:'image/*','user-agent':'Mozilla/5.0'}});
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel();
      const target = response.headers.get('location');
      if (!target) throw Error('图库跳转缺少目标链接。');
      url = mercadoUrl(new URL(target, url));
      continue;
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_DOWNLOAD) {
      await response.body?.cancel();
      if (!response.ok) throw httpError(response.status);
      if (!response.body) throw Error('图库返回空图片。');
      throw Error('参考图超过 8 MB。');
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > MAX_DOWNLOAD) throw Error('参考图超过 8 MB。');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }
  throw Error('图库跳转次数过多。');
}

export async function downloadReferenceBytes(value, secondAttempt = process.platform === 'win32' ? windowsDownload : nativeDownload) {
  const url = mercadoUrl(value);
  try {
    return await nativeDownload(url);
  } catch (error) {
    if (!error.retryable && !(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
  }
  try {
    return await secondAttempt(url);
  } catch (error) {
    if (error.name === 'TimeoutError') throw Error('再次连接图库时超时。', {cause:error});
    if (error instanceof TypeError) throw Error('再次下载原图时连接中断。', {cause:error});
    throw error;
  }
}

function raster(data, mode) {
  return runBytes(process.env.WORKBENCH_PYTHON || 'python', ['-B', '-X', 'utf8', pythonScript, mode],
    data, mode === 'archive-png' ? MAX_DECODED_PNG : MAX_LOCAL, 30000);
}

async function decode(data, limit = MAX_LOCAL) {
  if (!data.length || data.length > limit) throw Error(`图片为空或超过 ${limit / 1024 / 1024} MB。`);
  return JSON.parse(await raster(data, 'probe'));
}

async function fetchReference(value) {
  const data = await downloadReferenceBytes(value);
  if (data.length > MAX_DOWNLOAD) throw Error('参考图超过 8 MB。');
  return {data, metadata: await decode(data)};
}

export async function readReferenceImage(url) {
  return (await fetchReference(url)).data;
}

export async function normalizePhoto(data) {
  const {format} = await decode(data);
  if (format === 'PNG' || format === 'JPEG') return {data, extension:format === 'PNG' ? 'png' : 'jpg'};
  return {data:await raster(data, 'archive-png'), extension:'png'};
}

async function attachment({data, metadata}, temp, name) {
  const format = metadata.format;
  const keepOriginal = ['PNG', 'JPEG'].includes(format) && data.length <= 16 * 1024 * 1024;
  const file = join(temp, name + (format === 'JPEG' && keepOriginal ? '.jpg' : '.png'));
  const bytes = keepOriginal ? data : await raster(data, 'png');
  await writeFile(file, bytes, {flag:'wx'});
  return file;
}

export async function referenceAttachment(url, temp, name, bytes) {
  if (bytes) return attachment({data:bytes,metadata:await decode(bytes,MAX_DECODED_PNG)},temp,name);
  return attachment(await fetchReference(url), temp, name);
}

export async function localRaster(file, directory, limit = MAX_LOCAL) {
  const root = await realpath(directory);
  if (dirname(resolve(file)) !== root) throw Error('图片文件必须直接位于当前图片目录。');
  const stats = await lstat(file);
  if (!stats.isFile() || stats.size > limit || (await realpath(file)) !== resolve(file)) {
    throw Error(`图片文件不可用或超过 ${limit / 1024 / 1024} MB。`);
  }
  const data = await readFile(file);
  return {data, metadata:await decode(data, limit)};
}

export async function ownAttachment(file, directory, temp, name = 'own-product') {
  if (!file) return undefined;
  return attachment(await localRaster(file, directory, MAX_DECODED_PNG), temp, name);
}

export async function productAttachments({ownPhotos, ownPhoto, directory}, temp) {
  const files = ownPhotos ?? (ownPhoto ? [ownPhoto] : []);
  const images = [];
  for (const [i, file] of files.entries())
    images.push(await ownAttachment(file, directory, temp, 'own-product-' + (i + 1)));
  return images;
}


export async function planeBoard(modes,temp,scene=false) {
  const data = await runBytes(process.env.WORKBENCH_PYTHON || 'python',
    ['-B','-X','utf8',pythonScript,scene?'scene-board':'plane-board'],Buffer.from(JSON.stringify(modes)),MAX_DECODED_PNG,30000);
  const file = join(temp,scene?'scene-guide.png':'plane-guide.png');
  await writeFile(file,data,{flag:'wx'});
  return file;
}

export async function composeContactSheet(files, temp, name) {
  const payload = Buffer.from(JSON.stringify({paths: files}), 'utf8');
  const data = await runBytes(process.env.WORKBENCH_PYTHON || 'python', ['-B', '-X', 'utf8', pythonScript, 'contact-sheet'],
    payload, MAX_DECODED_PNG, 30000);
  const file = join(temp, name + '.png');
  await writeFile(file, data, {flag:'wx'});
  return file;
}

export async function readGeneratedPng({file, directory}) {
  const {data, metadata} = await localRaster(file, directory);
  if (metadata.format === 'PNG') return data;
  if (metadata.format === 'JPEG') return raster(data, 'archive-png');
  throw Error('原生生图引擎返回了不支持的图片格式。');
}
