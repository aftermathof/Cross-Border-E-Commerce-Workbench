import test from 'node:test';
import assert from 'node:assert/strict';
import { translateListings } from '../skills/excel-generation/scripts/translate-listings.js';

test('同原文的空译文、缺项要点可补译，完整译文跨来源复用', async () => {
  const title = 'Hair dryer';
  const bullets = ['Two speeds', 'Cool shot'];
  const listings = {
    官网竞品: [
      { id: 'cached', 标题: title, 中文译文: { 标题: { source: title, text: '吹风机' } } },
      { id: 'incomplete', 平台: 'amazon-us', 标题: title, 页面要点: bullets, 详细描述: 'Historical description',
        中文译文: { 标题: { source: title, text: '' }, 页面要点: { source: bullets, text: ['两档风速', ''] } } },
      { id: 'local', 标题: 'Secador', 中文译文: { 标题: { source: 'Earlier title', text: '旧标题' } } }
    ]
  };
  const saved = [];
  await translateListings({
    listings,
    ask: async prompt => {
      const rows = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      assert.deepEqual(rows.map(r => r.original), [bullets, 'Secador']);
      return { translations: rows.map(row => ({ id: row.id, text: row.field === '页面要点' ? ['两档风速', '冷风键'] : '吹风机' })) };
    },
    save: async append => saved.push(...append.官网竞品)
  });
  assert.deepEqual(saved.map(row => row.id), ['incomplete', 'local']);
  assert.deepEqual(saved[0].中文译文, {
    标题: { source: title, text: '吹风机' }, 页面要点: { source: bullets, text: ['两档风速', '冷风键'] }
  });
  assert.deepEqual(saved[1].中文译文.标题, { source: 'Secador', text: '吹风机' });
});
