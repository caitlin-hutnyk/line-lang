'use strict';

/*
 * A double battle's "How you get here": the sampled report (prove --ways) lists under each open spot its likeliest ways in, turn by turn
 * ("way 70.5%:", then "T2  Grotle 73 + Hariyama full vs Simipour full + Sneasel full  [line 9] switch Togedemaru | Vital Throw > Sneasel"
 * and the events of that turn). The parser keeps them on the steer, the view model turns them into the routes the panel draws, with links
 * to the plan lines as they are now; the editor asks for --ways on doubles plans only. Fixture: a real report of doubles_ways.line.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');
const { DOUBLES_CASE } = require('../../src/service');

const fixtures = path.join(__dirname, '..', 'fixtures');
const planText = fs.readFileSync(path.join(fixtures, 'doubles_ways.line'), 'utf8');
const reportText = fs.readFileSync(path.join(fixtures, 'doubles_ways.txt'), 'utf8');

test('ways: the parser keeps each way of an open spot, its turns, both sides with HP and the events', () => {
  const report = parseReport(reportText);
  const withWays = report.steer.filter(item => item.ways && item.ways.length);
  assert.ok(withWays.length >= 3, 'the open spots have ways');
  const way = withWays[0].ways[0];
  assert.ok(way.share.value > 0 && way.share.value <= 1);
  const first = way.turns[0];
  assert.equal(first.turn, 1);
  assert.deepEqual(first.us, [{ name: 'Diggersby', hp: '12' }, { name: 'Hariyama', hp: 'full' }]);
  assert.deepEqual(first.them.map(mon => mon.name), ['Simipour', 'Purugly']);
  assert.equal(first.caseLine, 7);
  assert.equal(first.action, 'switch Grotle | Vital Throw > Purugly');
  assert.ok(first.events.includes('Grotle came in') && first.events.includes('Purugly fainted'), first.events.join('; '));
  // the rows under the ways do not leak into the steer's other fields
  for (const item of withWays) for (const entry of item.ways) for (const turn of entry.turns) assert.ok(turn.caseLine > 0 && turn.us.length === 2);
});

test('ways: the view model draws them as routes with links to the plan lines as they are now', () => {
  const report = parseReport(reportText);
  // two comment lines added at the top since the check: every link moves down by two
  const lines = splitLines(`# edited\n# after the check\n${planText}`);
  const state = { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, finishedAt: 1, seconds: 3, args: [] } };
  const model = buildViewModel({ fileName: 'jj.line', lines, documentVersion: 4, state, cursorLine: 0 });
  const item = model.steer.find(entry => entry.routes.length);
  assert.ok(item, 'an open spot has routes');
  const turn = item.routes[0].turns[0];
  assert.equal(turn.caseLine, 7);
  assert.equal(lines[turn.line], planText.split('\n')[6], 'the link points at the same case in the edited document');
  assert.equal(turn.us.name, 'Diggersby + Hariyama');
  assert.deepEqual(turn.us.mons[0], { name: 'Diggersby', hp: '12' });
  assert.ok(turn.events.some(event => event.parts[0].tone === 'faint' && /fainted$/.test(event.parts[0].text)));
  assert.match(item.routes[0].shareText, /%$/);
});

test('ways: the editor asks for them on doubles plans only', () => {
  const pattern = DOUBLES_CASE;
  assert.ok(pattern.test(planText), 'a doubles plan gets --ways');
  assert.ok(!pattern.test('trainer: Leader Brawly\nMasquerain any vs Kubfu any -> Gust\n# A + B vs C\n'), 'a singles plan does not');
});
