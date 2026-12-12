'use strict';

/*
 * Held-item completion (user, 2026-12-05: "Cheri berry" was never offered). Every berry is offered (the checker never warns about one):
 * the renewable ones first, then docs/owned_items.txt, then the other berries; each name once.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { completionContext, completionItems, Kind } = require('../../src/core/completion');
const { statementPrefix, partyNamesFromLines } = require('../../src/core/lines');

const offered = (text, owned = ['Wide Lens', 'Liechi Berry', 'Oran Berry']) => {
  const lines = text.split('\n');
  const { text: prefix, shift } = statementPrefix(lines, lines.length - 1);
  const data = { boxMons: [], foes: [], partyNames: partyNamesFromLines(lines), inheritedOur: [], helpers: [], saves: [], items: owned };
  const context = completionContext(prefix, lines[lines.length - 1].length + shift, data);
  return { context, items: context.kind === Kind.Item ? completionItems(context, data) : [] };
};

test('items: after @ in the party, every renewable berry comes first, then owned items, then the other berries', () => {
  const { context, items } = offered('party: Togedemaru@Persim berry, Arcanine-Hisui@Ch');
  assert.equal(context.kind, Kind.Item);
  assert.equal(context.partial, 'Ch');
  const names = items.map(entry => entry.label);
  for (const berry of ['Cheri Berry', 'Chesto Berry', 'Pecha Berry', 'Persim Berry', 'Rawst Berry', 'Aspear Berry', 'Leppa Berry']) assert.ok(names.includes(berry), berry);
  assert.ok(names.indexOf('Cheri Berry') < names.indexOf('Wide Lens'), 'renewable before owned');
  assert.ok(names.indexOf('Wide Lens') < names.indexOf('Chople Berry'), 'owned before the other berries');
  assert.equal(names.filter(name => name === 'Oran Berry').length, 1, 'each name once');
  assert.equal(names.filter(name => name === 'Liechi Berry').length, 1);
  assert.equal(items.find(entry => entry.label === 'Liechi Berry').detail, 'owned berry');
  assert.equal(items.find(entry => entry.label === 'Cheri Berry').detail, 'renewable berry');
});

test('items: a party that runs over several lines, and a condition "ate"', () => {
  const party = offered('party: Togedemaru@Persim berry, Arcanine-Hisui@Cheri berry, Masquerain,\n    Torterra@Pe');
  assert.equal(party.context.kind, Kind.Item);
  assert.equal(party.context.partial, 'Pe');
  assert.ok(party.items.some(entry => entry.label === 'Pecha Berry'));
  const ate = offered('party: Torterra\nTorterra vs Kingdra if Torterra ate ch');
  assert.equal(ate.context.kind, Kind.Item);
  assert.ok(ate.items.some(entry => entry.label === 'Chesto Berry'));
});
