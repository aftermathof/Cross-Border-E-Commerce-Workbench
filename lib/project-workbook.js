import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { inheritedUserValues } from './listing-specifications.js';

const script = fileURLToPath(new URL('./project_workbook.py', import.meta.url));

export function runWorkbookPython(scriptPath, args = [], payload = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.WORKBENCH_PYTHON || 'python', ['-B', '-X', 'utf8', scriptPath, ...args], {
      windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, stdio: ['pipe', 'pipe', 'pipe']
    });
    const stdout = [], stderr = [];
    child.stdout.on('data', chunk => stdout.push(chunk));
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.on('error', reject);
    child.stdin.on('error', err => { if (err.code !== 'EPIPE') reject(err); });
    child.on('close', code => {
      const raw = Buffer.concat(stdout).toString('utf8');
      let result;
      try { result = JSON.parse(raw); } catch { /* Python startup errors go to stderr. */ }
      if (code !== 0 || result?.error) {
        const error = result?.error || {};
        reject(Object.assign(new Error(error.message || Buffer.concat(stderr).toString('utf8').trim() || '工作簿脚本运行失败。'), error));
      } else if (result === undefined) {
        reject(new Error('工作簿脚本没有返回 JSON。'));
      } else resolve(result);
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

export const readCategoryCatalog = (market, catalogPath) =>
  runWorkbookPython(script, ['catalog'], { market, catalogPath });
export const lookupCategory = (market, query, catalogPath, rootCategory) =>
  runWorkbookPython(script, ['lookup'], { market, query, catalogPath, rootCategory });
export const createProject = options => runWorkbookPython(script, ['create'], options);
export const migrateProject = (file, projectsDir) => runWorkbookPython(script, ['migrate'], { file, projectsDir });
export const trashProject = (file, projectsDir) => runWorkbookPython(script, ['trash'], { file, projectsDir });
const reads = new Map();
const writes = new Map();
const pages = new Map();
async function fileStamp(file) {
  const info = await stat(file,{bigint:true});
  return [info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');
}
export async function readProject(file, options = {}) {
  if (!options.readOnly || !options.responseView) return runWorkbookPython(script, ['read'], {...options,file});
  const stamp = await fileStamp(file);
  const key = JSON.stringify([file,options,stamp]);
  if (pages.has(key)) return pages.get(key);
  if (!reads.has(key)) {
    const request = runWorkbookPython(script, ['read'], {...options,file})
      .then(async book=>{
        if (options.responseView==='page' && !book.externalDirty && await fileStamp(file)===stamp) {
          pages.set(key,book);
          if (pages.size>8) pages.delete(pages.keys().next().value);
        }
        return book;
      })
      .finally(() => { if (reads.get(key) === request) reads.delete(key); });
    reads.set(key,request);
  }
  return reads.get(key);
}

function writeProject(file, action, payload) {
  const previous = writes.get(file) || Promise.resolve();
  const request = previous.catch(() => {}).then(async () => {
    try {
      return await runWorkbookPython(script,[action],{...payload,file});
    } finally {
      reads.clear();
      if (writes.get(file) === request) writes.delete(file);
    }
  });
  writes.set(file,request);
  return request;
}
export const saveReferenceAnalyses = (file, projectKey, entries) =>
  writeProject(file, 'saveReferenceAnalyses', {projectKey,entries});
export async function readStudioImage(file, confirmedFile) {
  const {data} = await runWorkbookPython(script, ['readStudioImage'], {file,confirmedFile});
  return Buffer.from(data, 'base64');
}
export const readStudioImages = (file,names) => runWorkbookPython(script,['readStudioImages'],{file,names});
export const syncLibraryStatuses = (file, expectedRevision, libraryStatuses) =>
  writeProject(file, 'syncLibraryStatuses', {expectedRevision,libraryStatuses});
export const commitProject = (file, changes) => writeProject(file, 'commit', changes);
export async function confirmExternal(file, decision, snapshot) {
  let forkValues;
  if (decision.accept) {
    const book = snapshot || await readProject(file,{readOnly:true});
    if (book.revision === decision.expectedRevision && ['market','categoryId','categoryName','categoryPath','localName','localPath']
      .some(key=>Object.hasOwn(book.pendingChanges || {},key))) forkValues = inheritedUserValues(book);
  }
  return writeProject(file, 'confirm', {...decision,forkValues});
}
