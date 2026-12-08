import { spawn } from 'node:child_process';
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
export const readProject = (file, options = {}) => runWorkbookPython(script, ['read'], { ...options, file });
export const saveReferenceAnalyses = (file, projectKey, entries) =>
  runWorkbookPython(script, ['saveReferenceAnalyses'], {file,projectKey,entries});
export async function readStudioImage(file, confirmedFile) {
  const {data} = await runWorkbookPython(script, ['readStudioImage'], {file,confirmedFile});
  return Buffer.from(data, 'base64');
}
export const syncLibraryStatuses = (file, expectedRevision, libraryStatuses) =>
  runWorkbookPython(script, ['syncLibraryStatuses'], {file,expectedRevision,libraryStatuses});
export const commitProject = (file, changes) => runWorkbookPython(script, ['commit'], { ...changes, file });
export async function confirmExternal(file, decision, snapshot) {
  let forkValues;
  if (decision.accept) {
    const book = snapshot || await readProject(file,{readOnly:true});
    if (book.revision === decision.expectedRevision && ['market','categoryId','categoryName','categoryPath','localName','localPath']
      .some(key=>Object.hasOwn(book.pendingChanges || {},key))) forkValues = inheritedUserValues(book);
  }
  return runWorkbookPython(script, ['confirm'], {...decision,file,forkValues});
}
