'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport, parseTry, parsePlanError, parsePercent } = require('../../src/core/report');

const fixture = name => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');

test('parsePercent keeps bounds and converts to a fraction', () => {
  assert.deepEqual(parsePercent('2.1%'), { text: '2.1%', bound: '', value: 0.021 });
  assert.equal(parsePercent('<0.001%').bound, '<');
  assert.equal(parsePercent('0%').value, 0);
  assert.equal(parsePercent('>99.9%').bound, '>');
  assert.equal(parsePercent('nonsense'), null);
});

test('brawly report: case rows', () => {
  const report = parseReport(fixture('brawly_prove.txt'));
  assert.equal(report.cases.length, 5);
  const [first, second, , , last] = report.cases;
  assert.equal(first.line, 13);
  assert.equal(first.text, 'Masquerain any vs Kubfu any -> Gust');
  assert.equal(first.usageKind, 'turns');
  assert.equal(first.usage.value, 2.3);
  assert.equal(first.death.text, '2.1%');
  assert.equal(second.usageKind, 'share');
  assert.equal(second.usage.text, '1.7%');
  assert.equal(second.death.text, '0.024%');
  assert.equal(last.text, 'Buizel any vs Combusken any -> Aqua jet');
  assert.equal(report.cases[2].death, null);
  assert.equal(report.steerRow.text, '97.0%');
});

test('brawly report: steer list, summary, deaths, causes, footer', () => {
  const report = parseReport(fixture('brawly_prove.txt'));
  assert.equal(report.steer.length, 5);
  const top = report.steer[0];
  assert.equal(top.share.text, '93.7%');
  assert.equal(top.situation, 'Masquerain 1-42 vs Lopunny full');
  assert.equal(top.sides.mon, 'Masquerain');
  assert.equal(top.sides.foe, 'Lopunny');
  assert.equal(top.sides.ours[0].hp, '1-42');
  assert.equal(top.turnFrom, 3);
  assert.equal(top.turnTo, 5);
  assert.equal(top.party.length, 6);
  assert.deepEqual(top.party[0], { name: 'Masquerain', hp: '1-42' });

  const send = report.steer[1];
  assert.equal(send.situation, 'Masquerain fainted vs Kubfu 2-42');
  assert.deepEqual(send.tags, ['send']);

  const boosted = report.steer[2];
  assert.equal(boosted.situation, 'Buizel fainted vs Combusken 1-25');
  assert.deepEqual(boosted.tags, ['send', 'foe spe +4']);
  assert.equal(report.steer[3].tags.length, 4);

  assert.equal(report.summary.unplannedDeath.text, '3.4%');
  assert.equal(report.summary.win.text, '0%');
  assert.equal(report.summary.steer.text, '97.0%');
  assert.equal(report.summary.tooRare.text, '1.4%');

  assert.deepEqual(
    report.deaths.map(entry => [entry.mon, entry.share.text]),
    [['Masquerain', '2.1%'], ['Buizel', '1.3%'], ['Togedemaru', '0.024%']]
  );
  assert.equal(report.causes.length, 4);
  assert.equal(report.causes[0].text, 'Masquerain: Kubfu Mega Punch, step 4 (Masquerain in)');
  assert.equal(report.footer.runs, 0);
  assert.equal(report.footer.seconds, 1.2);
  assert.equal(report.planErrors.length, 0);
  assert.equal(report.crashed, null);
});

test('doubles report: long case rows, AI text, after-a-death steer, line-linked causes', () => {
  const report = parseReport(fixture('dez_prove.txt'));
  assert.equal(report.cases.length, 7);
  const first = report.cases[0];
  assert.equal(first.line, 6);
  assert.equal(first.text, 'Medicham full + Golisopod full vs Perrserker full + Meowstic full -> Fake Out > Perrserker | First Impression > Meowstic');
  assert.equal(first.usage.text, '100.0%');
  const second = report.cases[1];
  assert.equal(second.ai.length, 4);
  assert.deepEqual(second.ai[0], { move: 'bulletpunch+flareblitz', percent: 49 });
  const ninth = report.cases[3];
  assert.equal(ninth.usageKind, 'turns');
  assert.equal(ninth.death.text, '0.33%');
  assert.equal(report.cases[5].death.text, '1.6%');

  assert.equal(report.steer.length, 3);
  const top = report.steer[0];
  assert.equal(top.afterDeath, true);
  assert.deepEqual(top.tags, ['send', 'Perrserker atk -1']);
  assert.equal(top.otherVersions, 1);
  assert.equal(top.sides.ours.length, 2);
  assert.equal(top.sides.foes[1].name, 'Raticate-Alola');
  assert.equal(top.turnFrom, 7);
  assert.equal(top.turnTo, 9);
  assert.equal(top.party.length, 6);

  assert.equal(report.summary.unplannedDeath.text, '2.3%');
  assert.equal(report.summary.unplannedDeathNote, '(+-0.34%)');
  assert.equal(report.summary.afterDeath.text, '2.3%');
  assert.equal(report.deaths.length, 3);
  assert.equal(report.deaths[2].share.text, '<0.01%');
  assert.equal(report.causes[0].line, 11);
  assert.equal(report.causes[0].text, 'Conkeldurr: Perrserker Iron Tail, turn 6');
  assert.equal(report.footer.runs, 3024);
});

test('plan errors: every message the checker printed for a broken plan', () => {
  const expectations = {
    err_typo_case_mon: { line: 13, kind: 'unknown-mon', token: 'Masquerian' },
    err_typo_foe: { line: 13, kind: 'unknown-foe', token: 'Kubfoo' },
    err_typo_move: { line: 13, kind: 'unknown-move', token: 'Gutt' },
    err_bad_cond: { line: 14, kind: 'unknown-condition', token: 'wibble' },
    err_bad_hp: { line: 17, kind: 'bad-hp', token: null },
    err_garbage: { line: 17, kind: 'syntax', token: null },
    err_after_else: { line: 19, kind: 'other', token: null },
    err_bad_switch: { line: 14, kind: 'unknown-mon', token: 'Togedemarou' },
    err_bad_start: { line: null, key: 'start', kind: 'unknown-mon', token: 'Masquerian' },
    err_typo_party: { line: null, key: 'party', kind: 'not-in-box', token: 'Masquerian' },
    err_bad_trainer: { line: null, key: 'trainer', kind: 'unknown-trainer', token: 'Leader Brawlyy' },
    // an older checker still wants `else steer` as the last line; the editor has no special place for that any more, it is an error like any other
    err_no_else: { line: null, kind: 'other', token: null },
    err_bad_box: { line: null, key: 'box', kind: 'box-missing' }
  };
  for (const [name, expected] of Object.entries(expectations)) {
    const report = parseReport(fixture(`${name}.txt`));
    assert.equal(report.planErrors.length, 1, name);
    const error = report.planErrors[0];
    assert.equal(error.line, expected.line, `${name} line`);
    assert.equal(error.kind, expected.kind, `${name} kind`);
    if ('token' in expected) assert.equal(error.token, expected.token, `${name} token`);
    if (expected.key) assert.equal(error.key, expected.key, `${name} key`);
    assert.equal(report.cases.length, 0, `${name} has no rows`);
  }
});

test('parsePlanError copes with prefixes and unknown text', () => {
  assert.equal(parsePlanError('sacks: Foo is not in the party').key, 'sacks');
  assert.equal(parsePlanError('something new happened').kind, 'other');
  assert.equal(parsePlanError('line 9: 2 mons but 1 action(s); write one per mon, separated by |').line, 9);
});

test('--try output: header, AI, options with next situations, footer', () => {
  const result = parseTry(fixture('brawly_try.txt'));
  assert.equal(result.nothing, false);
  assert.equal(result.header.situation, 'Masquerain 1-40 vs Lopunny full');
  assert.equal(result.header.turn, 3);
  assert.equal(result.header.share.text, '92.9%');
  assert.equal(result.header.version, 1);
  assert.equal(result.header.versions, 3);
  assert.deepEqual(result.ai, ['AI: retaliate 89%'].map(text => text.replace(/^AI: /, '')));
  assert.equal(result.options.length, 9);
  const quick = result.options[0];
  assert.equal(quick.label, 'Quick Attack');
  assert.deepEqual(quick.deaths, []);
  assert.deepEqual(quick.kos, []);
  assert.equal(quick.next.length, 1);
  assert.equal(quick.next[0].text, 'Masquerain 36-40 vs Combusken full');
  assert.equal(quick.next[0].share.text, '100.0%');
  const paras = result.options.find(option => option.label === 'switch Paras');
  assert.deepEqual(paras.deaths.map(entry => [entry.mon, entry.share.text]), [['Paras', '23.4%']]);
  const last = result.options[result.options.length - 1];
  assert.equal(last.label, 'switch Buizel');
  assert.equal(last.next[0].text, 'Buizel fainted vs Lopunny full (send in)');
  assert.equal(result.footer.options, 9);
  assert.equal(result.footer.turns, 2627);
});

test('--try: nothing uncovered, and a plan error', () => {
  assert.equal(parseTry('nothing uncovered there\n').nothing, true);
  const broken = parseTry('PLAN ERROR line 3: X is not in the party\n');
  assert.equal(broken.planErrors[0].token, 'X');
  assert.equal(broken.options.length, 0);
});

test('a crash is reported, not thrown', () => {
  const report = parseReport('ERROR Error: boom\n    at x (y.js:1:1)\n');
  assert.match(report.crashed, /boom/);
  assert.equal(report.cases.length, 0);
});

test('unknown lines land in notes', () => {
  const report = parseReport('(too many branches to enumerate: sampled fights instead; --prove insists)\n 13  A any vs B any -> C  5%\n');
  assert.equal(report.cases.length, 1);
  assert.equal(report.notes.length, 1);
});
