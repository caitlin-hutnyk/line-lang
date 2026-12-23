'use strict';

/*
 * A double battle's "How you get here": the sampled report (prove --ways) lists under each open spot its likeliest ways in, turn by turn
 * ("way 70.5%:", then "T2  Grotle 73 + Hariyama full vs Simipour full + Sneasel full  [line 9] switch Togedemaru | Vital Throw > Sneasel"
 * and the events of that turn). The parser keeps them on the steer, the view model turns them into the routes the panel draws, with links
 * to the plan lines as they are now; Fixture: a real report of doubles_ways.line.
 * Singles have them too (user, 2026-12-22): where the branch tree follows too little of a spot, the panel shows these.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');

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

/** A sampled report of a single battle (prove --sample --ways): Keigo's Glalie, whose Moody splits the fight too finely for the branch tree. */
const singlesPlan = fs.readFileSync(path.join(fixtures, 'singles_ways.line'), 'utf8');
const singlesReport = fs.readFileSync(path.join(fixtures, 'singles_ways.txt'), 'utf8');
const singlesModel = (tree = null) => {
  const report = parseReport(singlesReport);
  const good = { version: 1, text: singlesPlan, report, finishedAt: 1, seconds: 3, args: [], ...(tree ? { tree, treeText: singlesPlan, treeVersion: 1, treeFinishedAt: 2 } : {}) };
  return buildViewModel({ fileName: 'keigo.line', lines: splitLines(singlesPlan), documentVersion: 1, state: { status: 'done', version: 1, text: singlesPlan, report, good, treeStatus: tree ? 'done' : 'waiting' }, cursorLine: 0 });
};
const told = turn => turn.events.map(event => event.parts.map(part => part.text).join('')).join(' ');

test('ways: a single battle tells each open spot and each death cause turn by turn, in the words of the branch tree', () => {
  const model = singlesModel();
  assert.ok(model.steer.length && model.steer.every(item => item.routes.length && item.routesSampled), 'every open spot has sampled routes');
  assert.ok(model.causes.length && model.causes.every(entry => entry.routes.length), 'every cause has one');
  const turns = model.steer[0].routes[0].turns;
  assert.equal(told(turns[0]).startsWith('Floatzel: Fake Out, '), true, told(turns[0]));
  assert.ok(turns.some(turn => /^Ninja Boy Keigo sends \w+\.$|Ninja Boy Keigo sends /.test(told(turn))), 'the trainer sends');
  assert.ok(turns.some(turn => turn.them.name === 'Glalie' && /Evasion|Atk|Def|Speed|Accuracy/.test(turn.them.extras)), 'Glalie has its stat stages in the matchup');
  // Moody at the end of the turn is Glalie's own line, not a part of our move
  assert.ok(turns.every(turn => turn.events.every(event => !/^(Houndoom|Salazzle): .*Glalie (Atk|Def|Sp|Speed|Evasion|Accuracy)/.test(event.parts[0].text))));
  const cause = model.causes.find(entry => /^Salazzle: /.test(entry.text));
  assert.match(told(cause.routes[0].turns.at(-1)), /Salazzle faints\./);
});

test('ways: a mon that comes in on the last turn is named right on either side', () => {
  const { waysToRoutes } = require('../../src/core/ways');
  const mon = (name, hp = 'full') => ({ name, hp });
  const [route] = waysToRoutes([{ share: { text: '100.0%' }, turns: [
    { turn: 1, us: [mon('Houndoom')], them: [mon('Cursola', '60')], caseLine: 3, sendIn: false, action: 'switch Salazzle', events: ['Salazzle comes in', 'Cursola faints', 'Glalie comes in'] }
  ] }], line => line - 1, 'Keigo');
  assert.equal(told(route.turns[0]), 'You switch to Salazzle. Cursola faints. Keigo sends Glalie.');
  assert.deepEqual([route.turns[0].us.hp, route.turns[0].them.hp], ['', '60 HP']);
});
