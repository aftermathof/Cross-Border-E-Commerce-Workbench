import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTitle } from '../skills/title-generation/scripts/engine.js';
import { validateDescription } from '../skills/five-point-writing/scripts/engine.js';

test('counts Unicode characters and rejects edits over both hard limits', () => {
  assert.throws(() => validateTitle({ text: 'é'.repeat(169), zh: '对照' }, 'Audio'), { status: 400 });
  assert.equal(validateTitle({ text: 'é'.repeat(170), zh: '对照' }, 'Audio').count, 170);
  assert.throws(() => validateTitle({ text: 'cabo de 18 cm '.padEnd(199, 'x'), zh: '对照' }, 'Audio'), { status: 400 });
  assert.equal(validateTitle({ text: 'é'.repeat(200), zh: '对照' }, 'Audio').count, 200);
  assert.throws(() => validateTitle({ text: 'é'.repeat(201), zh: '对照' }, 'Audio'), { status: 400 });
  const points = Array.from({ length: 5 }, (_, i) => ({ text: 'é'.repeat(120), zh: '对照', type: i === 4 ? '场景' : '卖点' }));
  assert.equal(validateDescription({ points }, 5).points[0].count, 120);
  points[3].text = 'é'.repeat(80);
  assert.equal(validateDescription({ points }, 5).points[3].count, 80);
  points[3].text = 'é'.repeat(79);
  assert.throws(() => validateDescription({ points }, 5), /第 4 条.*79.*80–120/);
  points[3].text += 'é';
  points[0].text += 'é';
  assert.throws(() => validateDescription({ points }, 5), { status: 400 });
});

test('sales evidence separates visible volume and rank from promo labels', async () => {
  const { salesSignals } = await import('../skills/keyword-research/scripts/mercadolibre.js');
  assert.deepEqual(salesSignals('Novo | +10 mil vendidos', 'MAIS VENDIDO · 2º em Fones'),
    { salesCount: 10000, sold: '10 mil vendidos', rank: 2, bestSeller: true });
  assert.equal(salesSignals('', 'OFERTA DO DIA').bestSeller, false);
});
