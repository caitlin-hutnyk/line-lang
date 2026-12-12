'use strict';

/*
 * Two open spots of a real check (fixture: the Cycling Road rival, sendin_bands.*):
 *   - a send-in ("Crawdaunt fainted vs Indeedee 41-68"): the tree marks its goal after a death, the text report's row does not say so; the
 *     panel still finds the goal and shows how you get there (it used to say the tree does not reach the spot)
 *   - "Crawdaunt 21-97 vs Blaziken full": the AI's odds change with our HP (Close Combat 100% only from 62 HP; lower, Blaziken sees a kill with
 *     more moves). The checker gives them by HP band (goal.aiByHp) and the panel draws one line per band instead of "Close Combat 100%".
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseReport } = require('../../src/core/report');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');

const fixtures = path.join(__dirname, '..', 'fixtures');
const planText = fs.readFileSync(path.join(fixtures, 'sendin_bands.line'), 'utf8');
const report = parseReport(fs.readFileSync(path.join(fixtures, 'sendin_bands.txt'), 'utf8'));
const tree = JSON.parse(fs.readFileSync(path.join(fixtures, 'sendin_bands.tree.json'), 'utf8'));

const model = () => {
  const state = { status: 'done', version: 1, text: planText, mode: 'text', report, tree, treeStatus: 'done', good: { version: 1, text: planText, mode: 'text', report, tree, finishedAt: 1, seconds: 1, args: [] } };
  return buildViewModel({ fileName: 'crr.line', lines: splitLines(planText), documentVersion: 1, state, cursorLine: 0 });
};

const draw = data => {
  const app = { innerHTML: '', addEventListener: () => {} };
  let onMessage = null;
  const sandbox = {
    acquireVsCodeApi: () => ({ getState: () => ({}), setState: () => {}, postMessage: () => {} }),
    document: { getElementById: id => (id === 'app' ? app : null) },
    window: { addEventListener: (type, handler) => { if (type === 'message') onMessage = handler; } }
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'media', 'infoview.js'), 'utf8'), sandbox);
  onMessage({ data: { type: 'model', model: data } });
  return app.innerHTML;
};

test('a send-in spot the text report does not mark "after a death" still gets its routes', () => {
  const item = model().steer.find(entry => /Crawdaunt fainted vs Indeedee/.test(entry.situation));
  assert.ok(item, 'the send-in spot is listed');
  assert.ok(item.routes && item.routes.length >= 1, 'it has a way in');
  assert.ok(!item.routeNote, item.routeNote);
});

test('AI picks by our HP: the checker\'s bands reach the panel, one line each', () => {
  const goal = tree.goals.find(entry => entry.me.name === 'Crawdaunt' && entry.foe.name === 'Blaziken');
  assert.ok(goal.aiByHp.length > 1, 'the odds change over Crawdaunt 21-97');
  const top = goal.aiByHp[goal.aiByHp.length - 1];
  assert.equal(top.hp[1], 97);
  assert.deepEqual(top.ai.map(pick => pick.move), ['Close Combat']);
  assert.ok(goal.aiByHp[0].ai.length === 4, 'at low HP every move kills');
  const item = model().steer.find(entry => /Crawdaunt 21-97 vs Blaziken/.test(entry.situation));
  assert.equal(item.aiByHp.length, goal.aiByHp.length);
  const html = draw(model());
  assert.match(html, /AI picks by Crawdaunt HP:/);
  assert.match(html, /62-97: Close Combat 100%/);
  assert.match(html, /21-30: Blaze Kick 25%/);
  assert.doesNotMatch(html, /AI picks: Close Combat 100%/);
});
