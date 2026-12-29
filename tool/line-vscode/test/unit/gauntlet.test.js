'use strict';

/*
 * A gauntlet (user, 2026-12-03: the Winstrates back to back in one file): a `trainer:` line per fight. Completion offers the foes of the
 * fight the cursor is in, the panel's title names every trainer, the report's "gauntlet:" line becomes one chip per fight, and no branch
 * tree is asked for (the checker has none for a gauntlet yet).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { trainersFromLines, trainerAt, trainerFromLines } = require('../../src/core/lines');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');
const { LineService, RunReason, TreeStatus } = require('../../src/service');

const fixtures = path.join(__dirname, '..', 'fixtures');
const planText = fs.readFileSync(path.join(fixtures, 'gauntlet.line'), 'utf8');
const report = () => parseReport(fs.readFileSync(path.join(fixtures, 'gauntlet_prove.txt'), 'utf8'));

test('gauntlet: every trainer line in order, and the fight a line is in', () => {
  const lines = splitLines(planText);
  const victoria = lines.findIndex(line => /Victoria/.test(line) && /^trainer/.test(line));
  assert.deepEqual(trainersFromLines(lines), [{ name: 'Winstrate Victor', line: 2 }, { name: 'Winstrate Victoria', line: victoria }]);
  assert.equal(trainerFromLines(lines), 'Winstrate Victor', 'the first fight stays the trainer of a one-trainer reader');
  assert.equal(trainerAt(lines, 0), 'Winstrate Victor', 'the comments above every trainer line: the first fight');
  assert.equal(trainerAt(lines, victoria - 1), 'Winstrate Victor');
  assert.equal(trainerAt(lines, victoria), 'Winstrate Victoria');
  assert.equal(trainerAt(lines, lines.length - 1), 'Winstrate Victoria');
  assert.equal(trainerAt(['party: Grotle'], 0), '', 'no trainer line');
});

test('gauntlet: the report line is a fight list, not a note', () => {
  const parsed = report();
  assert.deepEqual(parsed.gauntlet.map(fight => [fight.trainer, fight.won.text, fight.won.value]), [
    ['Winstrate Victor', '100.0%', 1],
    ['Winstrate Victoria', '0%', 0]
  ]);
  assert.ok(!parsed.notes.some(note => /gauntlet/.test(note)), parsed.notes.join('\n'));
  assert.equal(parseReport('gauntlet: A b >99.9% > C 50.5%   (the share of all fights that won each one)\n').gauntlet.map(fight => [fight.trainer, fight.won.text]).join(' / '), 'A b,>99.9% / C,50.5%');
  assert.equal(parseReport(fs.readFileSync(path.join(fixtures, 'brawly_prove.txt'), 'utf8')).gauntlet, null);
});

test('gauntlet: the panel names every trainer and carries each fight\'s share', () => {
  const parsed = report();
  const state = { status: 'done', version: 3, text: planText, report: parsed, good: { version: 3, text: planText, report: parsed, mode: 'text', finishedAt: 1, seconds: 1, args: ['--sample'] } };
  const model = buildViewModel({ fileName: 'gauntlet.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 0 });
  assert.equal(model.trainer, 'Winstrate Victor > Winstrate Victoria');
  assert.deepEqual(model.gauntlet, [
    { trainer: 'Winstrate Victor', won: '100.0%', wonValue: 1 },
    { trainer: 'Winstrate Victoria', won: '0%', wonValue: 0 }
  ]);
  assert.equal(model.sampled, true);
});

test('gauntlet: a branch tree is asked for, as for one trainer', () => {
  const service = new LineService();
  service.treeUsable = () => true;
  assert.equal(service.planTree('/root', RunReason.Save).status, TreeStatus.Waiting);
  assert.equal(service.planTree('/root', RunReason.Typing).status, TreeStatus.OnSave, 'no tree yet: it waits for a save');
  assert.equal(service.planTree('/root', RunReason.Typing, 1.2).status, TreeStatus.Waiting, 'the last tree was quick: it follows the typing');
  assert.equal(service.planTree('/root', RunReason.Typing, 9).status, TreeStatus.OnSave);
  service.dispose();
});
