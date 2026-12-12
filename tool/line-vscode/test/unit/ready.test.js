'use strict';

/*
 * `<move> ready` (user, 2026-12-10: is that mon's Protect guaranteed this turn): offered for the Protect-like moves of the case's own mon,
 * as a whole condition and as the word after the move.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { completionContext, completionItems } = require('../../src/core/completion');

const data = {
  boxMons: [
    { handle: 'Togedemaru', species: 'Togedemaru', moves: ['Zing Zap', 'Spiky Shield'] },
    { handle: 'Carracosta', species: 'Carracosta', moves: ['Protect'] }
  ],
  partyNames: ['Togedemaru', 'Carracosta'],
  foes: ['Qwilfish'],
  inheritedOur: [],
  helpers: [],
  saves: []
};
const labels = text => completionItems(completionContext(text, text.length, data), data).map(entry => entry.label);

test('ready: offered for the Protect-like moves of the mon that is in', () => {
  for (const text of ['Togedemaru vs Qwilfish if ', 'Togedemaru vs Qwilfish if not Spi']) {
    assert.ok(labels(text).includes('Spiky Shield ready'), text);
    assert.ok(!labels(text).includes('Zing Zap ready'), text);
    assert.ok(!labels(text).includes('Protect ready'), text);
  }
});

test('ready: the word after the move, negated too, and only where it means something', () => {
  assert.equal(labels('Togedemaru vs Qwilfish if Spiky Shield ')[0], 'ready');
  assert.equal(labels('Togedemaru vs Qwilfish if not Spiky Shield ')[0], 'ready');
  assert.ok(!labels('Togedemaru vs Qwilfish if Zing Zap ').includes('ready'));
});
