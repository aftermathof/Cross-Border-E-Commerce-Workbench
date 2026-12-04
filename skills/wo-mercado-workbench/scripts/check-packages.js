import { readFile, readdir, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = fileURLToPath(new URL('../../', import.meta.url));
const folders = (await readdir(skills,{withFileTypes:true})).filter(entry=>entry.isDirectory());
let failures=0;
for (const {name} of folders) {
  const dir=join(skills,name);
  try {
    const entry=await readFile(join(dir,'SKILL.md'),'utf8');
    if (!entry.startsWith('---') || !/^name:\s*\S+/m.test(entry) || !/^description:\s*\S+/m.test(entry)) throw Error('缺少 Skill 名称或用途');
    for (const section of ['references','templates']) {
      if (!(await readdir(join(dir,section))).length) throw Error(section+' 为空');
    }
    for (const filename of ['README.md','SKILL.md']) {
      const path=join(dir,filename);
      const content=await readFile(path,'utf8');
      for (const match of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu)) {
        const target=match[1].split('#')[0];
        if (target && !/^\w+:/.test(target)) await access(resolve(dirname(path),target));
      }
    }
  } catch (error) {
    console.error(name, error.message);
    failures++;
  }
}
if (failures) process.exitCode=1;
else console.log(folders.length+' 个 Skill 的入口、模板、参考资料和本地链接检查通过。');
