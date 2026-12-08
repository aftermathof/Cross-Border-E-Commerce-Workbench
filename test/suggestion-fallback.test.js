import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestionQueries, sameCategory } from '../skills/keyword-research/scripts/mercadolibre.js';

for (const [category, withPart, partFor, parts, otherPart] of [
  ['secador de cabelo','com difusor','difusor para','difusores','suporte'],
  ['secadora de cabello','con difusor','difusor para','difusores','boquilla']
]) {
  test(category+' 按主体区分随附配件与单卖配件',()=>{
    const typed=category.split(' ')[0];
    const withWord=withPart.split(' ')[0];
    for (const suggestion of [category+' '+withPart, category+' '+withWord+' '+parts, category+' '+withWord+' '+otherPart])
      assert.equal(sameCategory(suggestion,category,typed),true,suggestion);
    for (const prefix of [partFor, parts+' para', otherPart+' para','kit de '+partFor])
      assert.equal(sameCategory(prefix+' '+category,category,typed),false,prefix);
    const accessory=partFor+' '+category;
    assert.equal(sameCategory(accessory+' universal',accessory,'difusor'),true);
    assert.equal(sameCategory(category+' '+withPart,accessory,'difusor'),false);
  });
}

test('核对售卖主体、仅售说明和缺件说明', () => {
  for (const [q, valid, invalid] of [
    ['secador de cabelo', ['com somente um difusor','sem difusor','somente o secador','não somente o difusor mas também o aparelho'],
      ['somente o difusor','apenas o filtro','sem aparelho','não inclui o secador']],
    ['secadora de cabello', ['con solo un difusor','no incluye el difusor','solo la secadora','no solo el difusor sino también la secadora'],
      ['solo el difusor','únicamente el filtro','sin secadora','no incluye la secadora']]
  ]) {
    for (const suffix of valid) assert.equal(sameCategory(q + ': ' + suffix,q,q),true,suffix);
    for (const suffix of invalid) assert.equal(sameCategory(q + ': ' + suffix,q,q),false,suffix);
    assert.equal(sameCategory('filtro para ' + q,q,q),false);
    assert.equal(sameCategory('kit de filtros para ' + q,q,q),false);
    assert.equal(sameCategory('filtro para ' + q + ' universal','filtro para ' + q,'filtro'),true);
  }
});

test('shorten a query without admitting an echo, accessories or pet products', () => {
  const q = 'Secadores de Cabelo';
  assert.deepEqual(suggestionQueries(q), [q, 'Secadores de Cabe', 'Secadores']);
  for (const word of [q, 'Secadores', 'secador de cabelo para cachorro', 'suporte para secador de cabelo', 'secadora de roupas']) {
    assert.equal(sameCategory(word, q, 'Secadores'), false);
  }
  assert.equal(sameCategory('secador de cabelo profissional', q, 'Secadores'), true);
  assert.equal(sameCategory('secadora de cabello para perros', 'Secadora de cabello', 'Secadora'), false);
});
