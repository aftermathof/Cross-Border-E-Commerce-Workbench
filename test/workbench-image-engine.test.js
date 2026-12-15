import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { generatedFile } from '../skills/image-generation/scripts/codex.js';
import { createImageRunner } from '../skills/image-generation/scripts/providers.js';
import { generateImage, promptText, readReferenceImage, normalizePhoto } from '../skills/image-generation/scripts/engine.js';
import { downloadReferenceBytes, localRaster, readGeneratedPng } from '../skills/image-generation/scripts/media.js';

test('弱模型把整段 JSON 塞进 prompt 字段时仍能取出可用提示词', () => {
  assert.equal(promptText('正常的中文提示词'), '正常的中文提示词');
  assert.equal(promptText('```json\n{"prompt":"白底主图，产品居中"}\n```'), '白底主图，产品居中');
  assert.equal(promptText('{"prompt":"{\\"prompt\\":\\"双层嵌套提示词\\"}"}'), '双层嵌套提示词');
  assert.equal(promptText(''), '');
});

test('each image action starts with Antigravity; a quota fallback carries the same inputs through the current action', async () => {
  const request = {prompt:'edited prompt', images:['own-product.png']};
  const log = [];
  const quota = Object.assign(new Error('quota exhausted'), {code:'AGY_QUOTA'});
  const primary = {
    analyze() { log.push('primary analysis'); throw quota; },
    render(input) { assert.equal(input, request); log.push('primary image'); return 'first image'; }
  };
  const backup = {
    analyze(input) { assert.equal(input,request); log.push('backup analysis'); return 'draft'; },
    render(input) { assert.equal(input,request); log.push('backup image'); return 'second image'; }
  };
  const run = createImageRunner(primary, backup);
  assert.equal(await run('analyze',request), 'draft');
  assert.equal(await run('render',request), 'second image');
  assert.equal(await createImageRunner(primary, backup)('render',request), 'first image');
  primary.render = () => { log.push('primary image'); throw quota; };
  assert.equal(await createImageRunner(primary, backup)('render',request), 'second image');
  assert.deepEqual(log, ['primary analysis','backup analysis','backup image','primary image','primary image','backup image']);
});

test('图像模型调用失败时原样交给 Codex，本地输入错误直接报告', async () => {
  const request = {prompt:'本图提示词',images:['product.png']};
  for (const code of ['AGY_AUTH','AGY_TIMEOUT','AGY_TRANSIENT','AGY_ERROR', undefined]) {
    const error = Object.assign(new Error('image failed'), {code});
    const run = createImageRunner({render() { throw error; }}, {render(input) {
      assert.equal(input,request);
      return 'codex-image.png';
    }});
    assert.equal(await run('render',request),'codex-image.png');
  }
  const invalid = await mkdtemp(join(tmpdir(),'wb-invalid-image-input-'));
  try {
    const run = createImageRunner(undefined,{render() { assert.fail('不应提交无效图片'); }});
    await assert.rejects(run('render',{cwd:invalid,...request}),{code:'IMAGE_INPUT_INVALID'});
  } finally { await rm(invalid,{force:true,recursive:true}); }
  const codexFailure = Error('Codex 未生成图片。');
  const unavailable = createImageRunner({render() { throw Error('Antigravity 调用失败。'); }},
    {render() { throw codexFailure; }});
  await assert.rejects(unavailable('render',request), error => error === codexFailure);
});

test('账号不支持生图模型（无可用生图模型）时出图直接切到 Codex，而不是报「调用失败」', async () => {
  const disabled = Object.assign(new Error('Antigravity 当前账号不支持所选模型（gemini-4-hydrogen-high）。image failed to generate: no image generation models available'), {code:'AGY_MODEL'});
  let renders = 0;
  const request = {prompt:'高度模仿主参考图生成一张方图', images:['design-ref-1.png']};
  const name = await createImageRunner(
    {render() { renders++; throw disabled; }},
    {async render(input) { assert.equal(input, request); return 'codex-image.png'; }}
  )('render', request);
  assert.equal(name, 'codex-image.png');
  assert.equal(renders, 1);
});

test('Antigravity 拒绝所选模型时立即切换到 Codex，不重试也不阻塞当前动作', async () => {
  const request = {prompt:'edited prompt', images:['own-product.png']};
  const log = [];
  const model = Object.assign(new Error('Antigravity 调用失败。invalid model selection (--model "gemini-4-hydrogen-high" --effort "high"): --effort is not supported for model "gemini-4-hydrogen-high"'), {code:'AGY_MODEL'});
  const primary = {
    analyze() { log.push('primary analysis'); throw model; },
    render() { log.push('primary image'); throw model; }
  };
  const backup = {
    analyze(input) { assert.equal(input, request); log.push('backup analysis'); return 'draft'; },
    render(input) { assert.equal(input, request); log.push('backup image'); return 'image'; }
  };
  const run = createImageRunner(primary, backup);
  assert.equal(await run('analyze', request), 'draft');
  // One rejection for the whole action: the render attempt goes straight to Codex.
  assert.equal(await run('render', request), 'image');
  assert.deepEqual(log, ['primary analysis', 'backup analysis', 'backup image']);
});

test('only the current native image session can supply a generated file', async () => {
  const oldHome = process.env.CODEX_HOME;
  const home = await mkdtemp(join(tmpdir(), 'wb-session-test-'));
  process.env.CODEX_HOME = home;
  try {
    const other = randomUUID(), threadId = randomUUID();
    const root = join(home, 'generated_images');
    const otherDir = join(root, other);
    await mkdir(otherDir, {recursive:true});
    const unrelated = join(otherDir, 'other.png');
    await writeFile(unrelated, 'unrelated');
    await assert.rejects(generatedFile({threadId, message:unrelated}), /未在本次会话中生成/u);
    await assert.rejects(generatedFile({threadId:'../' + other}), /标识/u);
    const own = join(root, threadId);
    await mkdir(own);
    const actual = join(own, 'fresh.png');
    await writeFile(actual, 'fresh');
    assert.deepEqual(await generatedFile({threadId, message:unrelated}), {file:actual, directory:own});
  } finally {
    if (oldHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = oldHome;
    await rm(home, {recursive:true, force:true});
  }
});

test('image bytes are decoded, preserved for JPEG and PNG, and normalized without resizing for storage', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'wb-image-codec-test-'));
  try {
    execFileSync(process.env.WORKBENCH_PYTHON || 'python', ['-B','-c',[
      'from PIL import Image',
      'im = Image.new("RGB",(2501,2),"red")',
      'for ext in ("png","jpg","webp"): im.save("input."+ext)',
      'im.save("animated.gif",save_all=True,append_images=[Image.new("RGB",im.size,"blue")])'
    ].join('\n')], {cwd:temp, windowsHide:true});
    for (const extension of ['png','jpg']) {
      const data = await readFile(join(temp, 'input.' + extension));
      assert.deepEqual(await normalizePhoto(data), {data, extension});
    }
    const normalized = await normalizePhoto(await readFile(join(temp, 'input.webp')));
    assert.equal(normalized.extension, 'png');
    assert.equal(normalized.data.readUInt32BE(16), 2501);
    assert.equal(normalized.data.readUInt32BE(20), 2);
    const fromJpeg = await readGeneratedPng({file:join(temp, 'input.jpg'), directory:temp});
    assert.deepEqual([...fromJpeg.subarray(0,8)], [137,80,78,71,13,10,26,10]);
    assert.equal(fromJpeg.readUInt32BE(16),2501);
    assert.equal(fromJpeg.readUInt32BE(20),2);
    await assert.rejects(normalizePhoto(await readFile(join(temp, 'animated.gif'))), /静态/u);
    await assert.rejects(normalizePhoto(Buffer.from('<html>')), /解码/u);
    await assert.rejects(localRaster(join(temp,'..','outside.png'), temp), /当前图片目录/u);
  } finally { await rm(temp, {recursive:true,force:true}); }
});

test('reference downloads reject non-market URLs before a request is sent', async () => {
  for (const url of ['http://http2.mlstatic.com/a.jpg', 'https://mlstatic.com.example.org/x',
    'https://media-amazon.com.example.org/x',
    'https://user:password@mlstatic.com/x', 'https://localhost/x','https://mlstatic.com:9000/x']) {
    await assert.rejects(readReferenceImage(url), /美客多或 Amazon 静态图库/u);
  }
});

test('a CDN connection reset retries the same reference once; a missing, oversized or off-site image does not', async t => {
  const source = 'https://m.media-amazon.com/images/I/source.webp';
  const get = t.mock.method(globalThis,'fetch',async () => { throw new TypeError('fetch failed'); });
  const retry = t.mock.fn(async url => { assert.equal(url.href,source); return Buffer.from('restored'); });
  assert.equal((await downloadReferenceBytes(source,retry)).toString(),'restored');
  assert.equal(retry.mock.callCount(),1);
  await assert.rejects(downloadReferenceBytes(source,async () => { throw new TypeError('fetch failed'); }),/再次下载原图时连接中断/u);
  for (const [response,message] of [
    [new Response(null,{status:404}),/HTTP 404/u],
    [new Response('x',{headers:{'content-length':String(8*1024*1024+1)}}),/超过 8 MB/u],
    [Response.redirect('https://example.org/other.webp'),/美客多或 Amazon 静态图库/u],
  ]) {
    get.mock.mockImplementation(async () => response);
    await assert.rejects(downloadReferenceBytes(source,retry),message);
  }
  assert.equal(retry.mock.callCount(),1);
  const target = 'https://images-na.ssl-images-amazon.com/images/I/source.webp';
  get.mock.mockImplementation(async url => url.href === source
    ? Response.redirect(target) : new Response(url.href));
  assert.equal((await downloadReferenceBytes(source,retry)).toString(),target);
});

test('a render quota fallback receives the edited prompt and own photo and saves one verified project PNG', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wb-image-fallback-'));
  try {
    const ownPhoto = join(directory, 'product.png');
    execFileSync(process.env.WORKBENCH_PYTHON || 'python', ['-B','-c',
      'from PIL import Image; Image.new("RGB",(12,12),"teal").save("product.png"); Image.new("RGB",(14,12),"red").save("side.png")'], {cwd:directory,windowsHide:true});
    const qa = {poseAndScaleChanged:true,productFidelity:true,noContamination:true,compositionClean:true,issues:[],retryHint:''};
    let original;
    const run = createImageRunner({
      render(request) {
        original = request;
        throw Object.assign(Error('image credits exhausted'), {code:'AGY_QUOTA'});
      }
    }, {
      analyze() {return qa;},
      async render(request) {
        assert.equal(request, original);
        assert.match(request.prompt.split('\n').at(-1), /第 1 张主图.*角落.*本品 Logo/u);
        assert.match(request.prompt, /改用俯视构图/u);
        assert.match(request.prompt, /橙色标线/u);
        assert.match(request.prompt, /包装清单/u);
        assert.deepEqual(await readFile(request.images[0]), await readFile(ownPhoto));
        assert.equal(request.images.length,2);
        assert.deepEqual(await readFile(request.images[1]),await readFile(join(directory,'side.png')));
        return {file:ownPhoto, directory};
      }
    });
    const name = await generateImage({index:1, category:'主图', project:{name:'测试商品',market:'BR'},
      ownPhotos:[ownPhoto,join(directory,'side.png')], directory, prompt:'改用俯视构图', referencePrompt:'白色背景',topic:'包装清单',evidence:'包装列出的配件',
      styleSlots:[{index:4,category:'产品对比',prompt:'用橙色标线表示安装位置'}]}, run);
    assert.match(name,/^image-1-[\w-]+\.png$/u);
    assert.deepEqual(await readFile(join(directory,name)), await readFile(ownPhoto));

    // Reuse the same upload and a saved cover prompt when rendering a later slot.
    await generateImage({index:2, category:'产品展示', project:{name:'测试商品',market:'BR'},
      ownPhotos:[ownPhoto,join(directory,'side.png')], directory, prompt:'沿用首图右上角的 Logo',
      referencePrompt:'首图右上角有 Logo',topic:'接口',evidence:'侧面接口'}, async (operation, request) => {
      if(request.agent==='image-reviewer') return qa;
      assert.equal(operation,'render');
      assert.equal(request.images.length,2);
      assert.match(request.prompt.split('\n').at(-1), /当前为副图：禁止新增 Logo/u);
      return {file:ownPhoto, directory};
    });
  } finally { await rm(directory, {recursive:true,force:true}); }
});
