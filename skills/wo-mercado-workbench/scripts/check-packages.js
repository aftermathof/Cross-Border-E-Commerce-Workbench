import { readFile, readdir, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = fileURLToPath(new URL('../../', import.meta.url));
const folders = (await readdir(skills,{withFileTypes:true})).filter(entry=>entry.isDirectory());
const entryOnly = new Set(['eli5','social-scenes','image-generation','image-prompt-reverse']);
let failures=0;

async function checkLinks(path) {
  const content = (await readFile(path,'utf8')).replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm,'');
  for (const match of content.matchAll(/\[[^\]\n]+\]\(([^)\n]+)\)/gu)) {
    const target=match[1].split('#')[0];
    if (target && !/^(?:https?:\/\/|mailto:)/iu.test(target))
      await access(resolve(dirname(path),target));
  }
}

for (const {name} of folders) {
  const dir=join(skills,name);
  try {
    const entry=await readFile(join(dir,'SKILL.md'),'utf8');
    if (!entry.startsWith('---') || !/^name:\s*\S+/m.test(entry) || !/^description:\s*\S+/m.test(entry)) throw Error('缺少 Skill 名称或用途');
    await checkLinks(join(dir,'SKILL.md'));
    if (!entryOnly.has(name)) {
      await checkLinks(join(dir,'README.md'));
      for (const section of ['references','templates']) {
        const resources=await readdir(join(dir,section),{withFileTypes:true});
        if (!resources.length) throw Error(section+' 为空');
        for (const file of resources)
          if (file.isFile() && file.name.endsWith('.md')) await checkLinks(join(dir,section,file.name));
      }
    }
  } catch (error) {
    console.error(name, error.message);
    failures++;
  }
}
for (const filename of ['AGENTS.md','README.md']) {
  try { await checkLinks(join(skills,'..',filename)); }
  catch (error) { console.error(filename,error.message); failures++; }
}
if (failures) process.exitCode=1;
else console.log(folders.length+' 个 Skill 的入口、模板、参考资料和本地链接检查通过。');
