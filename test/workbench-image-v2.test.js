import { createProjectWithListing } from './fixtures/listing-material.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  derivePrompt, generateImage, inspectGeneratedImage
} from '../skills/image-generation/scripts/engine.js';
import { buildRenderDirective } from '../skills/image-generation/scripts/antigravity.js';
import {
  MAX_SLOT_REFERENCES, slotBlueprint, defaultSlotCategory, orderReferences, slotReferences,
  filterOwnPhotosForSlot, detectLimitedViewpoints
} from '../public/js/image-categories.js';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { createProject, commitProject } from '../lib/project-workbook.js';

const reviewPass = {sellingPoint:'与选题一致',scene:'符合项目',comparison:'已核对参考图',issues:[]};
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP8zwACAAYIAQFazwZIAAAAAElFTkSuQmCC', 'base64');

test('SKILL.md 保留画质、排版、全套配件、九图顺序及主次参考规则', async () => {
  const skill = await readFile(new URL('../skills/image-generation/SKILL.md', import.meta.url), 'utf8');
  for (const requiredPhrase of [
    '35mm–85mm',
    'Montserrat / Inter / Barlow / DIN',
    '亮绿/翠绿',
    '正红/珊瑚红/橙红',
    '科技蓝/钴蓝',
    '暖橙/琥珀黄',
    '空气中不画虚假实心光柱',
    '圆角卡片或圆形特写窗',
    '主机及全部随售配件完整同框呈现',
    '黑柄折叠刷',
    '禁止把结构特写替换成工况对比或参数展示',
    '有限视角',
    '无需人工确认',
    '轻量四分类（不做打标签）',
    '对比图',
    '产品细节展示',
    '卖点展示',
    '另一个卖点展示',
    '完整的产品和配件介绍',
    '引出支线',
    '场景展示',
    '多小图组合',
    '模特使用体验',
    '完整的参数展示',
    '使用注意事项',
    '最多 2 张',
    '具体参考次图的点',
    'image-prompt-reverse'
  ]) {
    assert.ok(skill.includes(requiredPhrase), 'SKILL.md 缺少关键细节: ' + requiredPhrase);
  }
  assert.equal(MAX_SLOT_REFERENCES, 2);
  assert.deepEqual(slotBlueprint.map(s => s.title), [
    '主图', '对比图', '产品细节展示', '卖点展示', '另一个卖点展示',
    '完整的产品和配件介绍', '场景展示', '模特使用体验', '完整的参数展示'
  ]);
  assert.deepEqual(
    Array.from({ length: 9 }, (_, i) => defaultSlotCategory(i + 1)),
    ['主图', '产品对比', '产品展示', '产品展示', '产品展示', '产品展示', '用户体验', '用户体验', '产品展示']
  );
});

test('orderReferences 库图优先并按原图序稳定排列，slotReferences 按用户顺序解析 1–2 张', () => {
  const refs = [
    { id: 'c2', galleryPosition: 3 },
    { id: 'c1', galleryPosition: 2 },
    { id: 'lib', galleryPosition: 1, archive: { sha256: 'a' } }
  ];
  assert.deepEqual(orderReferences(refs).map(r => r.id), ['lib', 'c1', 'c2']);
  const duplicates = [{id:'new',archive:{sha256:'same'}},{id:'selected',archive:{sha256:'same'}}];
  assert.deepEqual(orderReferences(duplicates,new Set(['selected'])).map(r=>r.id),['selected']);

  const pool = [
    { id: 'a', category: '产品展示' },
    { id: 'b', category: '产品展示' },
    { id: 'c', category: '产品展示' }
  ];
  assert.deepEqual(slotReferences({ selectedRefs: ['b', 'a'] }, pool).map(r => r.id), ['b', 'a']);
  assert.deepEqual(slotReferences({ selectedRefs: ['a', 'b', 'c'] }, pool).map(r => r.id), ['a', 'b']);
  assert.deepEqual(slotReferences({ selectedRefs: [] }, pool), []);
  assert.deepEqual(slotReferences({}, pool), []);
});

test('inspectGeneratedImage 对只展示独立 Logo / 单个配件的图不再核对机位与外观保真', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-qa-logo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const own = join(dir, 'logo.png');
  const gen = join(dir, 'gen.png');
  await Promise.all([writeFile(own, pixel), writeFile(gen, pixel)]);
  let seen = '';
  const run = async (op, req) => {
    assert.equal(op, 'analyze');
    seen = req.prompt;
    return { focus:'detail',subject:'铭牌',parts:['印字'],mapping:'标识特写',poseAndScaleChanged: false, productFidelity: false, noContamination: true, compositionClean: true, issues: [], retryHint: '' };
  };
  const logoQa = await inspectGeneratedImage({ ownImageFile: own, generatedImageFile: gen, index: 3, category: '产品展示', prompt: 'Logo 特写', ownPhotoRoles: ['brand_logo'] }, run);
  assert.equal(logoQa.passed, true, 'Logo 图不因机位/保真不通过而判失败');
  assert.match(seen, /独立 Logo 或单个配件/);

  const unitQa = await inspectGeneratedImage({ ownImageFile: own, generatedImageFile: gen, index: 2, category: '产品对比', prompt: '整机', ownPhotoRoles: ['main_front'] }, run);
  assert.equal(unitQa.passed, false, '整机图仍按机位与外观保真判定');
});

test('filterOwnPhotosForSlot 副图排除独立 Logo，第 1 张主图和第 6 张产品与配件介绍自动保留全套清单图', () => {
  const photos = ['front.png', 'kit.png', 'logo.png'];
  const meta = {
    'front.png': { role: 'main_front' },
    'kit.png': { role: 'kit_overview' },
    'logo.png': { role: 'brand_logo' }
  };
  assert.equal(detectLimitedViewpoints(photos, meta), true);
  const cover = filterOwnPhotosForSlot(photos, meta, { index: 1 });
  assert.deepEqual(cover.selected, ['front.png', 'kit.png', 'logo.png']);

  const detailSlot = filterOwnPhotosForSlot(photos, meta, { index: 3, topic: '机身做工细节' });
  assert.deepEqual(detailSlot.selected, ['front.png']);
  assert.equal(detailSlot.limitedViewpoints, true);

  const kitSlot = filterOwnPhotosForSlot(photos, meta, { index: 6 });
  assert.deepEqual(kitSlot.selected, ['front.png', 'kit.png'], '第 6 张（完整产品与配件介绍）应自动纳入全套清单图并排除独立 Logo');
});

test('主图的实拍以 Logo 开头时，质检仍对照所有选图检查整套商品', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-qa-kit-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const ownPhotos = ['logo.png','box.png'].map(name => join(dir,name));
  await Promise.all(ownPhotos.map(file => writeFile(file,pixel)));
  let qa;
  await generateImage({
    index:1,category:'主图',project:{name:'成套工具',market:'BR'},directory:dir,ownPhotos,
    ownPhotoMeta:{'logo.png':{role:'brand_logo'},'box.png':{role:'kit_overview'}},
    prompt:'主机和全套配件同框。',enableQa:true,onQa(report) { qa = report; }
  }, async (op,{images,prompt,cwd})=>{
    if (op === 'render') {
      const out = join(cwd,'candidate.png');
      await writeFile(out,pixel);
      return {directory:cwd,file:out};
    }
    const reference = await readFile(images[0]);
    assert.ok(reference.readUInt32BE(16) > 2, '质检须读取合并实拍，而非首张 Logo');
    assert.doesNotMatch(prompt, /是否只呈现本品 Logo|本图只展示独立 Logo/);
    return {poseAndScaleChanged:true,productFidelity:true,noContamination:true,compositionClean:true,issues:[],retryHint:''};
  });
  assert.equal(qa?.passed,true);
});

test('直传所选参考时缺失主图不可把次图递补为主图', async t => {
  const directory = await mkdtemp(join(tmpdir(),'wb-design-roles-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await assert.rejects(generateImage({
    index:7,category:'产品对比',project:{name:'工具',market:'BR'},directory,prompt:'按指定主次图分栏展示。',
    references:[{id:'lost'},{id:'secondary',bytes:pixel}]
  }, ()=>assert.fail('缺少主参考时不能提交渲染')),/参考图 1 缺少可读取的原图/);
});

test('buildRenderDirective 区分商品实拍、设计参考和执行稿', () => {
  const single = buildRenderDirective({ productCount: 1, designRefCount: 1, limitedViewpoints: true });
  assert.match(single, /NEVER copy-paste, trace, or lock onto the camera angle/);
  assert.match(single, /LIMITED-VIEW 3D INFERENCE \(auto pass-through\)/);
  assert.match(single, /Image 2 is the CAREFULLY SELECTED PRIMARY DESIGN & LAYOUT REFERENCE/);
  assert.doesNotMatch(single, /SECONDARY DESIGN REFERENCE/);

  const dual = buildRenderDirective({
    productCount: 1,
    designRefCount: 2,
    limitedViewpoints: true,
    secondaryRefFocus: 'borrow only the bottom callout inset boxes'
  });
  assert.match(dual, /Image 2 is the CAREFULLY SELECTED PRIMARY DESIGN & LAYOUT REFERENCE/);
  assert.match(dual, /Image 3 is a SECONDARY DESIGN REFERENCE — borrow ONLY the user-specified aspect \(borrow only the bottom callout inset boxes\)/);
});

test('generateImage 剥离 SKILL.md 全文、隔离副图 Logo、透传次图参考点与自动 Vision QA 复拍 1 次', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-render-qa-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const front = join(dir, 'front.png');
  const logo = join(dir, 'logo.png');
  await Promise.all([writeFile(front, pixel), writeFile(logo, pixel)]);

  const refs = [
    { id: 'd1', bytes: pixel },
    { id: 'd2', bytes: pixel }
  ];
  let renders = 0;
  let qas = 0;
  let capturedQa = null;

  const name = await generateImage({
    index: 4,
    category: '产品展示',
    project: { name: '16线激光水平仪', market: 'BR' },
    directory: dir,
    ownPhotos: [front, logo],
    ownPhotoMeta: { 'front.png': { role: 'main_front' }, 'logo.png': { role: 'brand_logo' } },
    references: refs,
    secondaryRefFocus: '只借鉴次图的右侧圆形局部特写小窗',
    designRefMode: 'all_selected',
    topic: '贴砖对缝',
    prompt: '35mm 镜头从右后侧 30° 实拍激光水平仪在墙砖施工中投射绿光水平与竖直线，机身高度约 1.5 块砖高。',
    enableQa: true,
    onQa(report) { capturedQa = report; }
  }, async (op, req) => {
    if (op === 'render') {
      renders++;
      assert.doesNotMatch(req.prompt, /黑柄折叠刷/, 'render 不再透传 SKILL.md 全文');
      assert.doesNotMatch(req.prompt, /生图全局要求/, 'render 不再透传 SKILL.md 全文');
      if(renders===2){
        assert.match(req.prompt,/Edit image 1 in place/);
        assert.match(req.prompt,/35° 右后侧/);
        assert.equal(basename(req.images[0]),'qa-candidate-0.png');
        const out=join(req.cwd,'second.png');
        await writeFile(out,pixel);
        return {file:out,directory:req.cwd};
      }
      assert.match(req.prompt, /有限视角自动三维推断（直接通过，无需人工确认）/);
      assert.match(req.prompt, /人物、服装、场景、动作、结果及.*文案以执行提示词和本品实拍为准/);
      assert.match(req.prompt, /只借鉴次图的右侧圆形局部特写小窗/);
      assert.equal(req.secondaryRefFocus, '只借鉴次图的右侧圆形局部特写小窗');
      assert.equal(req.productCount, 1, '副图应过滤掉 brand_logo');
      assert.equal(req.designRefCount, 2, '2 张设计参考均原图直传');
      assert.equal(req.images.length, 3);
      assert.equal(req.limitedViewpoints, true);
      const out = join(req.cwd, `gen-${renders}.png`);
      await writeFile(out, pixel);
      return { file: out, directory: req.cwd };
    }
    assert.equal(op, 'analyze');
    if(req.agent==='director'){
      assert.match(req.prompt,/35° 右后侧/);
      return {prompt:'改用 35° 右后侧中远景重拍机身'};
    }
    qas++;
    assert.equal(req.images.length, 4);
    assert.match(req.prompt,/只借鉴次图的右侧圆形局部特写小窗/);
    if (qas === 1) {
      return {
        poseAndScaleChanged: false,
        productFidelity: true,
        noContamination: true,
        compositionClean: true,
        issues: ['产品角度接近原实拍平移'],
        retryHint: '请改用 35° 右后侧中远景重拍机身'
      };
    }
    return {
      poseAndScaleChanged: true,
      productFidelity: true,
      noContamination: true,
      compositionClean: true,
      issues: [],
      retryHint: ''
    };
  });

  assert.match(name, /^image-4-/);
  assert.equal(renders, 2, 'QA 未通过应自动复拍 1 次');
  assert.equal(qas, 2);
  assert.equal(capturedQa.passed, true);
  assert.equal(capturedQa.retried, true);
});

test('derivePrompt 借鉴主图设计，次图按指定设计点融入（上限 2 张并缓存）', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-reverse-director-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const front = join(dir, 'front.png');
  await writeFile(front, pixel);

  // Case 1: Single design reference
  let singleCalls = 0;
  const singleRef = { id: 'solo', bytes: pixel };
  const soloDraft = await derivePrompt({
    index: 3,
    category: '产品展示',
    topic: '机身细节',
    evidence: '防滑磨砂机身与防水按键',
    project: { name: '激光水平仪', market: 'BR' },
    directory: dir,
    ownPhotos: [front],
    ownPhotoMeta: { 'front.png': { role: 'main_front' } },
    references: [singleRef],
    secondaryRefFocus: '单张时应被忽略'
  }, async (op, req) => {
    assert.equal(op, 'analyze');
    if(req.agent==='prompt-reviewer') return {...reviewPass,focus:'detail',subject:'机身',parts:['磨砂表面','按键'],mapping:'主参考微距窗对应按键'};
    singleCalls++;
    if (singleCalls === 1) {
      assert.deepEqual(req.images.map(f => basename(f)), ['reference-1.png']);
      assert.match(req.prompt, /image-prompt-reverse/);
      assert.match(req.prompt, /可观察的设计做法/);
      return { observations: [{ number: 1, evidence: '精选单图逆向：微距斜拍展示磨砂机身与按键细节。' }] };
    }
    assert.match(req.prompt, /第 1 张为主设计参考/);
    assert.doesNotMatch(req.prompt, /单张时应被忽略/);
    assert.match(req.prompt, /精选单图逆向/);
    return { prompt: '高度模仿精选单图的微距商业实拍中文提示词。' };
  });
  assert.equal(singleCalls, 3);
  assert.match(soloDraft.prompt, /高度模仿/);

  // Case 2: Dual references (3 passed, strictly capped at 2) + secondaryRefFocus + caching
  let dualCalls = 0;
  const saved = [];
  const refs = [
    { id: 'r1', bytes: pixel },
    { id: 'r2', bytes: pixel },
    { id: 'r3', bytes: pixel }
  ];
  const draft = await derivePrompt({
    index: 6,
    category: '产品展示',
    topic: '全套产品与配件细节',
    evidence: '主机+双电池+充电器+遥控器+三脚架',
    project: { name: '激光水平仪', market: 'BR' },
    directory: dir,
    ownPhotos: [front],
    ownPhotoMeta: { 'front.png': { role: 'main_front' } },
    references: refs,
    secondaryRefFocus: '借鉴第 2 张的配件名称引出支线和圆形细节放大窗',
    saveDesigns: rows => {
      saved.push(...rows);
      for (const { ref, evidence } of rows) ref.designEvidence = evidence;
    }
  }, async (op, req) => {
    assert.equal(op, 'analyze');
    if(req.agent==='prompt-reviewer') return reviewPass;
    dualCalls++;
    if (dualCalls === 1) {
      assert.deepEqual(req.images.map(f => basename(f)), ['reference-1.png', 'reference-2.png'], '严格上限 2 张参考图');
      assert.match(req.prompt, /image-prompt-reverse/);
      assert.match(req.prompt, /通用图片分析框架/);
      assert.match(req.prompt, /每个子窗单独编号/);
      assert.match(req.prompt, /字高占整图高度/);
      return {
        observations: [
          { number: 1, evidence: '主参考完整逆向提示词：俯拍全套配件分组陈列与主机居中构图。' },
          { number: 2, evidence: '次参考完整逆向提示词：细引出支线配圆点与右下角双圆形细节放大窗。' }
        ]
      };
    }
    assert.deepEqual(req.images.map(f => basename(f)), ['own-product-1.png']);
    assert.match(req.prompt, /第 1 张为主设计参考/);
    assert.match(req.prompt, /借鉴第 2 张的配件名称引出支线和圆形细节放大窗/);
    assert.match(req.prompt, /主参考完整逆向提示词/);
    assert.match(req.prompt, /所有已确认随附件/);
    assert.match(req.prompt, /半透明光平面/);
    assert.match(req.prompt, /次参考完整逆向提示词/);
    return { prompt: '第 6 张完整产品与配件介绍中文提示词，逐件标注配件文字并配细节放大引出支线。' };
  });

  assert.equal(dualCalls, 3);
  assert.equal(saved.length, 2, '至多 2 张参考图的完整逆向结果应缓存保存');
  assert.match(draft.prompt, /配件/);

  // Cached reuse skips reverse call
  let cachedCalls = 0;
  await derivePrompt({
    index: 6,
    category: '产品展示',
    topic: '全套产品与配件细节',
    evidence: '主机+双电池',
    project: { name: '激光水平仪', market: 'BR' },
    directory: dir,
    ownPhotos: [front],
    ownPhotoMeta: { 'front.png': { role: 'main_front' } },
    references: refs.slice(0, 2),
    secondaryRefFocus: '复用缓存次图参考点'
  }, async (op, req) => {
    assert.equal(op, 'analyze');
    if(req.agent==='prompt-reviewer') return reviewPass;
    cachedCalls++;
    assert.deepEqual(req.images.map(f => basename(f)), ['own-product-1.png']);
    assert.match(req.prompt, /主参考完整逆向提示词/);
    assert.match(req.prompt, /所有已确认随附件/);
    assert.match(req.prompt, /半透明光平面/);
    assert.match(req.prompt, /复用缓存次图参考点/);
    return { prompt: '复用缓存逆向提示词生成的完整中文提示词。' };
  });
  assert.equal(cachedCalls, 2, '已缓存完整逆向提示词应直接复用');
});

test('后端 API 去掉打标与分镜，强制每类参考图上限 2 张、支持主次顺序对调与次图参考点透传', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wb-new-api-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const book = await createProjectWithListing({ projectsDir: root, name: '激光水平仪', market: 'br', category: 'MLB5412', price: 299 });
  const listing = {
    id: 'c1', 平台: '美客多', 商品ID: 'MLB1234567890', 标题: 'Laser',
    链接: 'https://produto.mercadolivre.com.br/MLB-1234567890-laser',
    主图及轮播图: [
      'https://http2.mlstatic.com/1.png',
      'https://http2.mlstatic.com/2.png',
      'https://http2.mlstatic.com/3.png',
      'https://http2.mlstatic.com/4.png'
    ]
  };
  await commitProject(book.file, { expectedRevision: book.revision, append: { '官网竞品': [listing] } });

  const capturedDerive = [];
  const mockEngine = {
    async classifyReferences({ references }) {
      return references.map(ref => ({ id: ref.id, category: '产品展示' }));
    },
    async planTopic({ index, references }) {
      return { topic: '卖点维度' + index, evidence: '磨砂壳体与防水按键', conflictIndex: 0, reason: String(references.length) };
    },
    async derivePrompt({ references, secondaryRefFocus }) {
      capturedDerive.push({ refIds: references.map(r => r.id), secondaryRefFocus });
      return { prompt: '中文正向镜头提示词：高度模仿精选参考图。' };
    },
    async inspectGeneratedImage() {
      return { poseAndScaleChanged: true, productFidelity: true, noContamination: true, compositionClean: true, issues: [], retryHint: '' };
    }
  };

  const server = createWorkbenchApp({ root, cases: async () => ({ cases: [] }), imageEngine: mockEngine }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v2/projects/' + encodeURIComponent(book.id) + '/images';

  let view = await (await fetch(url)).json();
  assert.equal(view.slots.length, 9);
  assert.equal(view.storyboard, undefined, '不再返回分镜规划对象');
  assert.deepEqual(view.slots.map(s => s.title), [
    '主图', '对比图', '产品细节展示', '卖点展示', '另一个卖点展示',
    '完整的产品和配件介绍', '场景展示', '模特使用体验', '完整的参数展示'
  ]);
  const post = async body => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision: view.revision, ...body }) });
    const data = await res.json();
    if (res.ok) view = data;
    return { status: res.status, data };
  };

  // 1. Removed operations: storyboard and global reference selection are gone
  assert.equal((await post({ action: 'planStoryboard' })).status, 422);
  assert.equal((await post({ action: 'setReferences', choices: [] })).status, 422);

  // 2. Classification only — no tags, no global selection field at all
  const r1 = await post({ action: 'classify' });
  assert.equal(r1.status, 200, r1.data.error);
  assert.equal(view.refs.filter(r => r.tags).length, 0, '不应产生任何打标字段');
  assert.equal(view.refs.filter(r => r.selected !== undefined).length, 0, '不再有全局勾选状态');
  assert.ok(view.refs.every(r => r.classified), '非主图参考图均已分类');

  // 3. A slot picks its own 1–2 references from its category; a 3rd is rejected
  const displayable = view.refs.filter(r => r.galleryPosition !== 1 && r.category === '产品展示');
  assert.equal(displayable.length, 3);
  const slot3 = view.slots[2];
  assert.ok(slot3.candidates.length >= 3, '图位应返回同类候选参考图');

  const pick = async (index, ids) => post({ action:'setSlotRefs', index, refIds:ids });
  assert.equal((await pick(3, [displayable[1].id])).status, 200);
  assert.equal((await pick(3, [displayable[1].id, displayable[0].id])).status, 200);
  assert.deepEqual(view.slots[2].selectedRefs, [displayable[1].id, displayable[0].id]);
  const overCap = await pick(3, displayable.map(r => r.id));
  assert.equal(overCap.status, 422);
  assert.match(overCap.data.error, /最多选择 2 张/);

  // 4. Prompt uses this slot's own ordered pair and forwards the secondary focus point
  const p1 = await post({ action: 'prompt', index: 3, secondaryRefFocus: '借鉴第 2 张图的局部放大窗' });
  assert.equal(p1.status, 200, p1.data.error);
  assert.deepEqual(capturedDerive.at(-1), {
    refIds: [displayable[1].id, displayable[0].id],
    secondaryRefFocus: '借鉴第 2 张图的局部放大窗'
  });
  assert.equal(view.slots[2].secondaryRefFocus, '借鉴第 2 张图的局部放大窗');

  // 5. Re-ordering the same slot swaps primary/secondary
  assert.equal((await pick(3, [displayable[0].id, displayable[1].id])).status, 200);
  const p2 = await post({ action: 'prompt', index: 3, secondaryRefFocus: '借鉴次图配色' });
  assert.equal(p2.status, 200, p2.data.error);
  assert.deepEqual(capturedDerive.at(-1), {
    refIds: [displayable[0].id, displayable[1].id],
    secondaryRefFocus: '借鉴次图配色'
  });

  // 6. Dropping to 1 reference clears the secondary focus point
  assert.equal((await pick(3, [displayable[0].id])).status, 200);
  assert.equal(view.slots[2].secondaryRefFocus, '');
  const p3 = await post({ action: 'prompt', index: 3, secondaryRefFocus: '单张时不应传入' });
  assert.equal(p3.status, 200, p3.data.error);
  assert.deepEqual(capturedDerive.at(-1), {
    refIds: [displayable[0].id],
    secondaryRefFocus: ''
  });

  // 7. A slot may reference any category: the type is only a default
  const cover = view.refs.find(r => r.galleryPosition === 1);
  assert.equal((await pick(3, [cover.id])).status, 200);

  // 8. Uploading many product photos has NO count limit
  const form = new FormData();
  form.set('revision', view.revision);
  for (let i = 0; i < 5; i++) form.append('photo', new Blob([pixel], { type: 'image/png' }), `angle-${i + 1}.png`);
  const uploadRes = await fetch(url + '/product-photo', { method: 'POST', body: form });
  assert.equal(uploadRes.status, 200);
  view = await uploadRes.json();
  assert.equal(view.ownPhotos.length, 5, '上传产品图片不限张数');

  // 9. Re-classifying a reference keeps it on the slots that already chose it
  const before = view.slots[2].selectedRefs.slice();
  assert.equal((await post({ action:'setReferenceCategory', refId: displayable[0].id, category:'用户体验' })).status, 200);
  assert.deepEqual(view.slots[2].selectedRefs, before, '改类不影响已选参考图');

  // 10. Frontend still keeps the new flow and drops every legacy panel
  const uiCode = await readFile(new URL('../public/js/image-workbench.js', import.meta.url), 'utf8');
  assert.doesNotMatch(uiCode, /planStoryboard|updateStoryboard|一键规划/, '前端不应包含整套分镜规划');
  assert.doesNotMatch(uiCode, /image-tag-filters|按目的筛选|按板块分割筛选/, '前端不应包含打标签筛选');
  assert.doesNotMatch(uiCode, /第 \d+ 张成品图.*本图采用|本图采用 \$\{/, '前端不应再有全局勾选提示');
  assert.match(uiCode, /具体参考次图的点/, '前端应包含具体参考次图的点输入框');
  assert.match(uiCode, /设为主/, '前端应支持选 2 张时对调主次参考');
  assert.match(uiCode, /生成提示词/, '前端按钮应为「生成提示词」');
});

test('手动删除项目 xlsx 生图表中的图位行后，读取项目自动对账同步清除对应确认稿与预览', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wb-studio-sheet-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { execFileSync } = await import('node:child_process');
  const { readProject } = await import('../lib/project-workbook.js');
  const book = await createProject({ projectsDir: root, name: '水平仪', market: 'br', category: 'MLB5412', price: 120 });
  const slots = Array.from({ length: 9 }, (_, i) => ({ index: i + 1, category: defaultSlotCategory(i + 1), refs: [], prompt: '' }));
  Object.assign(slots[0], { prompt: '主图词', confirmedPrompt: '主图词', confirmedFile: 'c1.png', previewFile: 'c1.png', topic: '整机' });
  Object.assign(slots[1], { prompt: '图2词', previewFile: 'p2.png', topic: '贴砖对比' });
  await commitProject(book.file, {
    expectedRevision: book.revision,
    imageStudio: { finished: false, slots, ownPhotos: ['own1.png'], ownPhoto: 'own1.png' },
    studioImageData: {
      'c1.png': pixel.toString('base64'),
      'p2.png': pixel.toString('base64'),
      'own1.png': pixel.toString('base64')
    }
  });
  execFileSync(process.env.WORKBENCH_PYTHON || 'python', ['-B', '-X', 'utf8', '-c', [
    'import sys; from openpyxl import load_workbook',
    'wb = load_workbook(sys.argv[1]); ws = wb["生图"]',
    'ws.delete_rows(2, 2); wb.save(sys.argv[1]); wb.close()'
  ].join('\n'), book.file]);

  const synced = await readProject(book.file, { readOnly: true });
  assert.equal(synced.externalDirty, false);
  assert.equal(synced.imageStudio.slots[0].confirmedFile, undefined);
  assert.equal(synced.imageStudio.slots[0].previewFile, '');
  assert.equal(synced.imageStudio.slots[0].prompt, '');
  assert.equal(synced.imageStudio.slots[1].previewFile, '');
  assert.equal(synced.imageStudio.slots[1].prompt, '');
  assert.deepEqual(synced.imageStudio.ownPhotos, ['own1.png']);
});

test('生图表行仍在但状态停留在提示词草稿时，刷新不会清掉已生成的预览图', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wb-studio-preview-keep-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { execFileSync } = await import('node:child_process');
  const { readProject } = await import('../lib/project-workbook.js');
  const book = await createProject({ projectsDir: root, name: '预览别丢', market: 'br', category: 'MLB5412', price: 120 });
  const slots = Array.from({ length: 9 }, (_, i) => ({ index: i + 1, category: defaultSlotCategory(i + 1), refs: [], prompt: '' }));
  Object.assign(slots[0], { prompt: '主图词', previewFile: 'p1.png', topic: '整机' });
  await commitProject(book.file, {
    expectedRevision: book.revision,
    imageStudio: { finished: false, slots },
    studioImageData: { 'p1.png': pixel.toString('base64') }
  });

  // WPS/Excel keeps the row but rewrites its status: the slot must not be treated as deleted.
  execFileSync(process.env.WORKBENCH_PYTHON || 'python', ['-B', '-X', 'utf8', '-c', [
    'import sys; from openpyxl import load_workbook',
    'wb = load_workbook(sys.argv[1]); ws = wb["生图"]',
    'ws.cell(2, 5).value = "提示词草稿"; wb.save(sys.argv[1]); wb.close()'
  ].join('\n'), book.file]);

  const reloaded = await readProject(book.file, { readOnly: true });
  assert.equal(reloaded.imageStudio.slots[0].previewFile, 'p1.png', '预览图不能因为表格状态被改写就消失');
  assert.equal(reloaded.imageStudio.slots[0].prompt, '主图词');
});

test('旧项目的全局勾选与新项目无关：迁移只保留分类，且参考图不再带任何勾选状态', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wb-legacy-migrate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const book = await createProject({ projectsDir: root, name: '旧项目迁移', market: 'br', category: 'MLB5412', price: 120 });
  const urls = Array.from({ length: 5 }, (_, i) => `https://http2.mlstatic.com/pic-${i + 1}.png`);
  const listing = {
    id: 'c1', 平台: '美客多', 商品ID: 'MLB1234567890', 标题: 'Item',
    链接: 'https://produto.mercadolivre.com.br/MLB-1234567890-item',
    主图及轮播图: urls
  };
  await commitProject(book.file, { expectedRevision: book.revision, append: { '官网竞品': [listing] } });
  const server = createWorkbenchApp({ root, cases: async () => ({ cases: [] }) }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v2/projects/' + encodeURIComponent(book.id) + '/images';
  const initial = await (await fetch(url)).json();
  const displayRefs = initial.refs.slice(1);
  const legacyChoices = Object.fromEntries(displayRefs.map(r => [r.id, { category: '产品展示', selected: true }]));
  const latest = await (await import('../lib/project-workbook.js')).readProject(book.file, { readOnly: true });
  await commitProject(book.file, {
    expectedRevision: latest.revision,
    imageStudio: { finished: false, slots: initial.slots.map(s => ({ index: s.index, category: s.category, refs: [], prompt: '' })), referenceChoices: legacyChoices }
  });

  const loaded = await (await fetch(url)).json();
  // Legacy global selection becomes classification only; nothing is auto-selected for any slot.
  assert.ok(loaded.refs.filter(r => r.category === '产品展示').length >= 4, '旧勾选记录中的分类被保留');
  assert.equal(loaded.refs.filter(r => r.selected !== undefined).length, 0, '不再暴露全局勾选状态');
  assert.ok(loaded.slots.every(slot => slot.selectedRefs.length === 0), '旧全局勾选不会自动落到任何图位');

  // Each slot still has to choose its own pair explicitly.
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'setSlotRefs', revision: loaded.revision, index: 3, refIds: [displayRefs[0].id] })
  });
  const saved = await response.json();
  assert.equal(response.status, 200, saved.error);
  assert.deepEqual(saved.slots[2].selectedRefs, [displayRefs[0].id]);
  // Legacy container is never written back.
  const persisted = await (await import('../lib/project-workbook.js')).readProject(book.file, { readOnly: true });
  assert.equal(persisted.imageStudio.referenceChoices, undefined, '不再写全局勾选');
  assert.equal(persisted.imageStudio.storyboard, undefined, '不再写分镜');
});

test('分类规则强化：产品对比必须有分割多小图，产品展示只讲商品本身，且提示词按此判断', async () => {
  const { classificationGuideText } = await import('../skills/image-generation/scripts/visual-topics.js');
  const guide = await classificationGuideText();
  assert.match(guide, /分割的多小图/, '产品对比必须强调分割多小图');
  assert.match(guide, /整幅单一画面.*不算产品对比/s, '整幅单一画面不得判为对比');
  assert.match(guide, /所有物品与配件的整体摆放陈列/, '产品展示需覆盖整体配件陈列');
  assert.match(guide, /细节放大特写/, '产品展示需覆盖细节放大');
  assert.match(guide, /人物或可辨认的人体局部/, '用户体验需覆盖人物出镜');
  assert.match(guide, /第 1 张固定为主图/, '主图不参与模型判断');

  const { categoryGuide } = await import('../public/js/image-categories.js');
  assert.match(categoryGuide['产品对比'], /分割的多小图|分割/);
  assert.match(categoryGuide['产品展示'], /整体摆放|细节放大/);
  assert.match(categoryGuide['用户体验'], /人物|人体局部/);
  assert.match(categoryGuide['主图'], /第 1 张/);
});

test('每张参考图只属于一个图位：新选用会从其他图位自动移除，候选池互斥', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wb-ref-exclusive-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const book = await createProject({ projectsDir: root, name: '互斥', market: 'br', category: 'MLB5412', price: 120 });
  const urls = ['https://http2.mlstatic.com/a.png','https://http2.mlstatic.com/b.png','https://http2.mlstatic.com/c.png'];
  const listing = { id:'c1', 平台:'美客多', 商品ID:'MLB1234567890', 标题:'Item',
    链接:'https://produto.mercadolivre.com.br/MLB-1234567890-item', 主图及轮播图: urls };
  const saved = await commitProject(book.file, { expectedRevision: book.revision, append: { '官网竞品': [listing] } });
  const imageEngine = { async classifyReferences({references}) { return references.map(r => ({ id:r.id, category:'产品展示' })); } };
  const server = createWorkbenchApp({ root, cases: async () => ({ cases: [] }), imageEngine }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v2/projects/' + encodeURIComponent(book.id) + '/images';
  let view = await (await fetch(url)).json();
  const post = async body => {
    const res = await fetch(url, { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ revision: view.revision, ...body }) });
    const data = await res.json();
    if (res.ok) view = data;
    return { status: res.status, data };
  };
  await post({ action:'classify' });
  const refs = view.refs.filter(r => r.category === '产品展示');
  assert.ok(refs.length >= 2);

  // Slot 3 claims the first reference.
  assert.equal((await post({ action:'setSlotRefs', index:3, refIds:[refs[0].id] })).status, 200);
  assert.deepEqual(view.slots[2].selectedRefs, [refs[0].id]);

  // Slot 4 claiming the same reference removes it from slot 3.
  assert.equal((await post({ action:'setSlotRefs', index:4, refIds:[refs[0].id] })).status, 200);
  assert.deepEqual(view.slots[3].selectedRefs, [refs[0].id]);
  assert.deepEqual(view.slots[2].selectedRefs, [], '同一张参考图不能同时属于两个图位');

  // The candidate list marks references already taken by another slot.
  const slot3 = view.slots[2];
  const taken = slot3.candidates.find(c => c.id === refs[0].id);
  assert.equal(taken.claimedElsewhere, true);

  // Any category may be referenced: the slot type is only the default.
  const cover = view.refs.find(r => r.galleryPosition === 1);
  assert.equal((await post({ action:'setSlotRefs', index:3, refIds:[cover.id] })).status, 200);
});

test('generateImage 当多张本品实拍+2 张设计参考总数超过 3 张时自动拼合本品参考板，保证 2 张设计参考原图直传且 ImagePaths <= 3', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-pack-render-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ownFiles = ['p1.png', 'p2.png', 'p3.png', 'p4.png'].map(name => join(dir, name));
  await Promise.all(ownFiles.map(file => writeFile(file, pixel)));
  const refs = [
    { id: 'r1', bytes: pixel },
    { id: 'r2', bytes: pixel },
    { id: 'r3', bytes: pixel }
  ];

  // 4 own photos + 2 design refs (3rd capped) -> packed into 3 files: 1 own board + primary #1 + secondary #2
  await generateImage({
    index: 1,
    category: '主图',
    project: { name: '激光水平仪', market: 'BR' },
    directory: dir,
    ownPhotos: ownFiles,
    references: refs,
    secondaryRefFocus: '只借鉴次图配件摆放间距',
    designRefMode: 'all_selected',
    prompt: '货架主图完整展示主机及全套配件。'
  }, async (op, req) => {
    if(req.agent==='image-reviewer') return {poseAndScaleChanged:true,productFidelity:true,noContamination:true,compositionClean:true,issues:[],retryHint:''};
    assert.equal(op, 'render');
    assert.equal(req.images.length, 3, 'ImagePaths 严格 <= 3');
    assert.equal(req.productCount, 1);
    assert.equal(req.designRefCount, 2);
    assert.equal(req.packedOwn, true);
    assert.equal(req.secondaryRefFocus, '只借鉴次图配件摆放间距');
    assert.deepEqual(req.images.map(f => basename(f)), ['own-reference-board.png', 'design-ref-1.png', 'design-ref-2.png']);
    const out = join(req.cwd, 'out.png');
    await writeFile(out, pixel);
    return { file: out, directory: req.cwd };
  });
});
