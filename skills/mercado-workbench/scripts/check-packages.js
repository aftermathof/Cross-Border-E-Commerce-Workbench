import { readFile, readdir, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = fileURLToPath(new URL('../../', import.meta.url));
const folders = (await readdir(skills,{withFileTypes:true})).filter(entry=>entry.isDirectory());
const entryOnly = new Set(['eli5','social-scenes','image-generation','image-prompt-reverse']);
let failures=0;
let documents=0, links=0;
const headings=new Map();

async function checkLinks(path) {
  documents++;
  const content = (await readFile(path,'utf8')).replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm,'');
  for (const match of content.matchAll(/\[[^\]\n]+\]\(([^)\n]+)\)/gu)) {
    if (/^(?:https?:\/\/|mailto:)/iu.test(match[1])) continue;
    links++;
    const [target,anchor]=match[1].split('#').map(decodeURIComponent);
    const file=target ? resolve(dirname(path),target) : path;
    await access(file);
    if (!anchor || !file.endsWith('.md')) continue;
    if (!headings.has(file)) {
      const source=(await readFile(file,'utf8')).replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm,'');
      const ids=Array.from(source.matchAll(/^#{1,6}[ \t]+(.+)$/gm), m=>
        m[1].trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu,'').replaceAll(' ','-'));
      headings.set(file,new Set(ids));
    }
    if (!headings.get(file).has(anchor)) throw Error(path+' 缺少目标章节 '+match[1]);
  }
}

for (const {name} of folders) {
  const dir=join(skills,name);
  try {
    const entry=await readFile(join(dir,'SKILL.md'),'utf8');
    if (!entry.startsWith('---') || !/^name:\s*\S+/m.test(entry) || !/^description:\s*\S+/m.test(entry)) throw Error('缺少 Skill 名称或用途');
    if (!entryOnly.has(name)) {
      for (const section of ['references','templates']) {
        const resources=await readdir(join(dir,section),{withFileTypes:true});
        if (!resources.length) throw Error(section+' 为空');
      }
    }
    for (const filename of await readdir(dir,{recursive:true}))
      if (filename.endsWith('.md')) await checkLinks(join(dir,filename));
  } catch (error) {
    console.error(name, error.message);
    failures++;
  }
}
for (const filename of ['../AGENTS.md','../README.md','../业务约定.md','维护.md']) {
  try { await checkLinks(join(skills,filename)); }
  catch (error) { console.error(filename,error.message); failures++; }
}
if (failures) process.exitCode=1;
else console.log(folders.length+' 个 Skill、'+documents+' 份文档、'+links+' 个本地链接及章节引用检查通过。');
