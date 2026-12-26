'use strict';

/* Steps: stacked `then -> ...` lines under a case run one per turn, so a step after a switch is about the mon that came in. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { inheritedOurNames } = require('../../src/core/lines');

test('a step follows the switch of the step above it', () => {
  const lines = ['Slowbro vs Granbull 3 -> Future Sight', '  then -> switch Conkeldurr', '  then -> Mach Punch', '  then -> '];
  assert.deepEqual(inheritedOurNames(lines, 1), ['Slowbro']);
  assert.deepEqual(inheritedOurNames(lines, 2), ['Conkeldurr']);
});

test('an if line under a case keeps the mons of that case', () => {
  const lines = ['Slowbro vs Granbull -> Surf', '  if me 1-90 -> switch Ursaluna', '  if flinched -> Surf', '  then -> Slack Off'];
  assert.deepEqual(inheritedOurNames(lines, 2), ['Slowbro']);
  assert.deepEqual(inheritedOurNames(lines, 3), ['Slowbro']);
});
