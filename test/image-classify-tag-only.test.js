import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchApp } from '../lib/workbench-app.js';
import { createProject, commitProject } from '../lib/project-workbook.js';

// Classification only: an already classified image is never sent to the model again,
// and no tagging pass exists at all.
test('已分类图片再次进入不再分类或打标签，模型零调用', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wb-no-retag-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const book = await createProject({ projectsDir: root, name: '免打标测试', market: 'br', category: 'MLB5412', price: 120 });
  const urls = Array.from({ length: 5 }, (_, i) => 'https://http2.mlstatic.com/t' + i + '.png');
  const listing = { id: 'c', batch: book.project.batch, 站点: 'br', 商品ID: 'MLB1234567890', 平台: '美客多',
    标题: 'Camera', 链接: 'https://produto.mercadolivre.com.br/MLB-1234567890-camera', 主图及轮播图: urls };
  const saved = await commitProject(book.file, { expectedRevision: book.revision, append: { '官网竞品': [listing] } });

  let calls = 0;
  const imageEngine = {
    async classifyReferences() { calls += 1; throw new Error('已分类图片不应再次调用分类模型'); }
  };
  const server = createWorkbenchApp({ root, cases: async () => ({ cases: [] }), imageEngine }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v2/projects/' + encodeURIComponent(book.id) + '/images';

  const initial = await (await fetch(url)).json();
  assert.equal(initial.refs.length, 5);
  const refCategories = {};
  for (const ref of initial.refs) {
    refCategories[ref.id] = ref.galleryPosition === 1 ? '主图' : '产品展示';
  }
  await commitProject(book.file, { expectedRevision: saved.revision, imageStudio: {
    slots: initial.slots.map(slot => ({ index: slot.index, category: slot.category })),
    refCategories
  } });

  const view = await (await fetch(url)).json();
  assert.equal(view.refs.filter(ref => ref.classified).length, 5);

  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'classify', revision: view.revision }) });
  assert.equal(response.status, 200);
  assert.equal(calls, 0, '已分类参考图不应触发任何模型调用');
});
