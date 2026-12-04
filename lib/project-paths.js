import { lstat, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

const validId = id => typeof id === 'string' && /^\d{8}_.+/u.test(id) &&
  !/[\\/:*?"<>|\x00-\x1f]/u.test(id) && !/[ .]$/u.test(id);
const missing = error => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
  throw error;
};

export async function projectFile(root, id) {
  if (!validId(id)) throw Object.assign(Error('项目名无效。'), {status:400});
  const base = await realpath(root);
  const flat = join(base, id + '.xlsx'), folder = join(base, id);
  const flatStat = await lstat(flat).catch(missing);
  const oldFolder = await lstat(folder).catch(missing);
  const legacy = join(folder, id + '.xlsx');
  const oldStat = oldFolder?.isDirectory() ? await lstat(legacy).catch(missing) : undefined;
  if (flatStat && oldStat) throw Object.assign(Error('新版和旧版路径中存在同名项目，请核对两份工作簿。'), {status:409});
  const file = flatStat ? flat : legacy;
  if (!(flatStat || oldStat)?.isFile() || await realpath(file) !== file)
    throw Object.assign(Error('找不到项目工作簿。'), {status:404});
  return file;
}

export async function projectIds(root) {
  const entries = await readdir(root, {withFileTypes:true}).catch(missing) || [];
  const ids = new Set();
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.xlsx')) {
      const id = entry.name.slice(0, -5);
      if (validId(id)) ids.add(id);
    } else if (entry.isDirectory() && validId(entry.name)) {
      const file = join(root, entry.name, entry.name + '.xlsx');
      if ((await lstat(file).catch(missing))?.isFile()) ids.add(entry.name);
    }
  }
  return [...ids].sort();
}
