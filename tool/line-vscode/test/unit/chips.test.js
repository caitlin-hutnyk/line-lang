'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { foldTags, groupChips } = require('../../src/core/chips');

const states = (tags, names) => groupChips(foldTags(tags, names), names);

test('states: one entry per mon, with its stages and effects', () => {
  assert.deepEqual(states(['foe atk +1', 'foe def +2', 'foe accuracy +2', 'me brn', 'no Synthesis left'], { foe: 'Eelektross', me: 'Torterra' }), [
    { who: 'Eelektross', parts: ['Atk +1', 'Def +2', 'Acc +2'], title: '' },
    { who: 'Torterra', parts: ['Brn'], title: '' },
    { who: '', parts: ['no Synthesis left'], title: '' }
  ]);
  assert.deepEqual(states(['foe atk +1', 'foe def +1', 'foe spa +1', 'foe spd +1', 'foe spe +1'], { foe: 'Lunatone' }), [{ who: 'Lunatone', parts: ['+1 all stats'], title: '' }]);
});

test('states: an effect some of the fights have says its share; a rare one is in the tooltip only', () => {
  assert.deepEqual(states(['Hariyama atk -1', 'foe reflect 1 turn left (73% of these)', 'foe light screen 1 turn left (2% of these)'], { foe: 'Hariyama' }), [
    { who: 'Hariyama', parts: ['Atk -1', 'Reflect 1 turn left (73%)'], title: 'reflect 1 turn left (73% of these), light screen 1 turn left (2% of these)' }
  ]);
  assert.deepEqual(states(['Tapu Koko spe +1', 'Swampert atk -1'], {}).map(state => state.who), ['Tapu Koko', 'Swampert'], 'a double battle: the mons are named in the tags');
});

test('states: a row whose only bracket is "or 1 other version" has no tag, and one variant', () => {
  const { parseReport } = require('../../src/core/report');
  const report = parseReport('UNPLANNED STEERS (no case covers this):\n   54.3%  ERROR Togedemaru 1-96 vs Zeraora full  [or 1 other version]   turn 12-16\n');
  assert.deepEqual(report.steer.map(item => [item.tags, item.otherVersions]), [[[], 1]]);
});
