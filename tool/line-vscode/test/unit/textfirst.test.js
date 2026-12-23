'use strict';

/*
 * The CLI's report first, the branch tree after it. The panel's numbers are the text report's (win, planned steer, unplanned steer, the
 * unplanned death with its error, the open situations with their paste lines, the deaths); the tree adds the way to click through the
 * fights. Real output of the checker (2026-11-28):
 *
 *   roxanne_sampled_prove.txt  `prove` on a plan with 20-turn fights: too many branches to enumerate, so the report is sampled
 *                              (first line "(too many branches ...)", "unplanned death 15.0% (+-1.6%)", paste lines under the planned steers)
 *   brawly_pair.line           a short plan the checker enumerates exactly; brawly_pair_prove.txt is its report and brawly_pair_tree.json
 *                              its `--tree --json --goals 3` (per-edge paths, after and per-node mons and dmg cut away: nothing reads them)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { parseTreeOutput } = require('../../src/core/tree');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');
const { NOT_FOLLOWED } = require('../../src/core/treemodel');

const fixtures = path.join(__dirname, '..', 'fixtures');
const read = name => fs.readFileSync(path.join(fixtures, name), 'utf8');

const pairPlan = read('brawly_pair.line');
const pairTree = () => parseTreeOutput(read('brawly_pair_tree.json')).tree;

/** A state the way the service keeps it: the text report as the result, the tree (when there is one) added to the same result. */
const stateOf = ({ planText, reportText, tree = null, treeStatus = 'none', treeNote = '', version = 1 }) => {
  const report = parseReport(reportText);
  return {
    status: 'done',
    version,
    text: planText,
    mode: 'text',
    report,
    tree,
    treeStatus,
    treeNote,
    good: { version, text: planText, mode: 'text', report, tree, treeSeconds: tree ? 3.2 : null, finishedAt: 1, seconds: 12, args: [] }
  };
};

const modelOf = (state, planText, extra = {}) => buildViewModel({ fileName: 'plan.line', lines: splitLines(planText), documentVersion: state.version, state, ...extra });

/* ---------- the report of a plan with too many branches ---------- */

test('sampled report: its first line says so, the summary is the checker\'s five numbers, and "after a death" is part of the unplanned steer', () => {
  const report = parseReport(read('roxanne_sampled_prove.txt'));
  assert.equal(report.sampled, true);
  const summary = report.summary;
  assert.deepEqual(
    [summary.unplannedDeath.text, summary.deathError.text, summary.win.text, summary.planned.text, summary.unplannedNoDeath.text, summary.afterDeath.text],
    ['15.0%', '1.6%', '61.9%', '20.3%', '11.5%', '6.4%']
  );
  // win 61.9 + planned 20.3 + unplanned 11.5 + after a death 6.4 are every fight: the unplanned steer is the last two (17.9%), and the table says 17.8%
  assert.equal(summary.unplanned.text, '17.9%');
  assert.equal(summary.steer.text, '38.2%');
  assert.equal(report.steerRow.text, '17.8%');
});

test('sampled report: the planned steers carry the line to paste, the unplanned ones do not, "and 1 more" is counted', () => {
  const report = parseReport(read('roxanne_sampled_prove.txt'));
  const planned = report.steer.filter(item => item.plannedLine !== null);
  assert.equal(planned.length, 4);
  assert.deepEqual(planned.map(item => [item.share.text, item.plannedLine, item.paste]), [
    ['15.8%', 51, 'Togedemaru 5-57 vs Lunatone 2-87 -> '],
    ['3.4%', 48, 'Huntail fainted vs Zygarde-10% full -> send '],
    ['0.63%', 51, 'Octillery full vs Lunatone 20-24 -> '],
    ['0.38%', 51, 'Togedemaru 20-34 vs Lunatone 18-87 -> ']
  ]);
  assert.equal(planned[0].otherVersions, 6);
  assert.equal(planned[1].afterDeath, true);
  const unplanned = report.steer.filter(item => item.plannedLine === null);
  assert.equal(unplanned.length, 8);
  assert.ok(unplanned.every(item => item.paste === ''));
  assert.equal(unplanned[0].coverageError, true);
  assert.equal(report.steerMore, 1);
  assert.deepEqual(report.deaths.map(entry => [entry.mon, entry.share.text]).slice(0, 2), [['Linoone-Galar', '5.7%'], ['Togedemaru', '4.3%']]);
  assert.equal(report.causes.length, 6);
  assert.equal(report.footer.runs, 9942);
});

test('the older text summary ("steer S   uncovered after a death A") counts the two together as well', () => {
  const report = parseReport(read('dez_prove.txt'));
  assert.equal(report.summary.steer.text, '3.4%', 'win 96.6 + steer 1.1 + after a death 2.3 is every fight');
  assert.equal(report.summary.unplanned, null, 'an older checker does not split the steer');
  assert.equal(report.summary.afterDeath.text, '2.3%');
  assert.equal(report.summary.deathError.text, '0.34%');
  assert.equal(report.sampled, true, 'a double battle is played by the sampled engine: no note, but an error on the death number');
});

test('the exact report of a plan with 20-turn fights leaves most of them out: "too rare to follow 84.1%"', () => {
  const report = parseReport(read('roxanne_cut_prove.txt'));
  assert.equal(report.sampled, false);
  assert.deepEqual([report.summary.win.text, report.summary.planned.text, report.summary.tooRare.text], ['7.5%', '7.5%', '84.1%']);
  assert.equal(report.steer[0].goalId, 'g1', 'the exact report has the goal ids of the tree');
});

test('a `--sample` report has no first line, and is sampled all the same (its death number has an error)', () => {
  const text = read('roxanne_sampled_prove.txt').split('\n').slice(1).join('\n');
  assert.equal(parseReport(text).sampled, true);
});

test('a report that is not sampled says no "sampled", and an exact one has no error on its death number', () => {
  const report = parseReport(read('brawly_pair_prove.txt'));
  assert.equal(report.sampled, false);
  assert.equal(report.summary.deathError, null);
  assert.equal(report.summary.unplannedDeathNote, '(in what the cases cover)');
});

/* ---------- the model of the report alone ---------- */

test('model of a sampled report: the totals, the paste lines, no sampled note in the footer, the tree offered', () => {
  const state = stateOf({ planText: '', reportText: read('roxanne_sampled_prove.txt'), treeStatus: 'waiting' });
  const model = modelOf(state, '');
  assert.equal(model.mode, 'text');
  assert.equal(model.sampled, true);
  assert.deepEqual(model.notes, []);
  assert.deepEqual(
    [model.summary.unplannedDeath, model.summary.deathError, model.summary.win, model.summary.planned, model.summary.unplanned, model.summary.unplannedNoDeath, model.summary.afterDeath, model.summary.steer],
    ['15.0%', '1.6%', '61.9%', '20.3%', '17.9%', '11.5%', '6.4%', '38.2%']
  );
  assert.equal(model.summary.note, '', 'the error is a number of its own, not a note');
  assert.deepEqual(model.tree, { status: 'waiting', note: '', seconds: null, present: false, stale: false, finishedAt: null, startedAt: null, cut: null });
  assert.equal(model.fightTree, null);
  // by line: the situations the report lists under it (it lists the biggest few, so line 51 is 15.8 + 0.63 + 0.38 of the 20.3% planned in all)
  assert.deepEqual(model.plannedSteers.map(entry => [entry.snapshotLine, entry.pText, entry.items]), [[51, '16.8%', [0, 2, 3]], [48, '3.4%', [1]]]);
  const first = model.steer[0];
  assert.equal(first.paste, 'Togedemaru 5-57 vs Lunatone 2-87 -> ');
  assert.equal(first.shareValue, 0.158);
  assert.ok(first.planned);
  assert.equal(model.steer.filter(item => !item.planned).length, 8);
  assert.equal(model.steerMore, 1);
  assert.equal(model.deaths.length, 5);
});

test('model: what the tree is doing, as the panel is told', () => {
  const planText = pairPlan;
  const waiting = modelOf(stateOf({ planText, reportText: read('brawly_pair_prove.txt'), treeStatus: 'waiting' }), planText);
  assert.deepEqual([waiting.tree.status, waiting.tree.present, waiting.fightTree], ['waiting', false, null]);
  const failed = modelOf(stateOf({ planText, reportText: read('brawly_pair_prove.txt'), treeStatus: 'failed', treeNote: 'the checker printed no tree' }), planText);
  assert.deepEqual([failed.tree.status, failed.tree.note], ['failed', 'the checker printed no tree']);
  // a status that belongs to a newer result is not this result's
  const newer = { ...stateOf({ planText, reportText: read('brawly_pair_prove.txt'), treeStatus: 'running', version: 5 }) };
  newer.good = { ...newer.good, version: 4 };
  assert.equal(modelOf(newer, planText).tree.status, 'none');
});

test('model: the cases are on the checker\'s own lines, an if line too (its words are nowhere in the document)', () => {
  const model = modelOf(stateOf({ planText: pairPlan, reportText: read('brawly_pair_prove.txt') }), pairPlan);
  // line 8 is `  if flinched -> Bubble Beam`: the report prints "Masquerain vs Kubfu if flinched -> Bubble Beam"
  assert.deepEqual(model.cases.map(entry => [entry.snapshotLine, entry.line]), [[7, 6], [8, 7], [9, 8], [10, 9], [11, 10], [12, 11]]);
  // and after an edit above them the lines move with the text
  const edited = `# one more line\n${pairPlan}`;
  const moved = modelOf(stateOf({ planText: pairPlan, reportText: read('brawly_pair_prove.txt') }), edited, {});
  assert.deepEqual(moved.cases.map(entry => entry.line), [7, 8, 9, 10, 11, 12]);
});

/* ---------- the report and the branch tree together ---------- */

test('model with the tree: the numbers are the report\'s, the tree adds routes, replays, the fight tree and what it leaves out', () => {
  const state = stateOf({ planText: pairPlan, reportText: read('brawly_pair_prove.txt'), tree: pairTree(), treeStatus: 'done' });
  const tree = state.tree;
  const model = modelOf(state, pairPlan, { cursorLine: 6, expanded: new Set(tree.nodes.map(node => node.key)) });
  assert.equal(model.mode, 'text');
  assert.deepEqual([model.summary.unplannedDeath, model.summary.win, model.summary.planned, model.summary.unplanned, model.summary.tooRare], ['1.1%', '0%', '93.7%', '0.65%', '5.6%']);
  assert.deepEqual([model.tree.status, model.tree.present, model.tree.seconds, model.tree.cut.text], ['done', true, '3.2', '5.6%']);

  // the open situations of the report, matched with the tree's goals by their ids (the exact report prints them): routes, the AI
  assert.deepEqual(model.steer.map(item => item.id), ['g1', 'g2', 'g3', 'g4', 'g5']);
  assert.ok(model.steer.every(item => item.routes.length > 0));
  assert.equal(model.steer[0].paste, 'Masquerain 1-42 vs Lopunny full -> ');
  assert.deepEqual(model.steer.map(item => item.shareValue.toFixed(3)), ['0.792', '0.099', '0.029', '0.017', '0.007']);

  // the replay of a death, under the cause of the report that has the same words
  assert.equal(model.traces.length, 4);
  assert.deepEqual(model.causes.map(entry => entry.trace), [0, 1, 2, 3]);
  assert.equal(model.causes[0].text, 'Masquerain: Kubfu Mega Punch, step 4 (Masquerain in)');

  // what comes next after a case (the lens), and the fight tree: the tree's cut is "not followed by the tree"
  assert.ok(model.cases[0].next.length > 0);
  assert.ok(model.cases.some(entry => entry.next.some(part => part.kind === 'cut' && part.label === NOT_FOLLOWED && part.notFollowed)));
  assert.ok(!model.cases.some(entry => entry.next.some(part => /too rare/.test(part.label))));
  assert.ok(model.fightTree);
  const edges = [];
  const walk = node => node.edges.forEach(edge => (edges.push(edge), edge.next && walk(edge.next)));
  walk({ edges: model.fightTree.edges });
  const cuts = edges.filter(edge => edge.end === 'cut');
  assert.ok(cuts.length > 0);
  assert.ok(cuts.every(edge => edge.text === NOT_FOLLOWED && edge.notFollowed === true));
  assert.ok(!JSON.stringify(model.fightTree).includes('too rare'));
});

test('model with the tree: an open situation the tree does not have keeps its row, without routes', () => {
  const tree = pairTree();
  tree.goals = tree.goals.filter(goal => goal.id !== 'g2');
  const model = modelOf(stateOf({ planText: pairPlan, reportText: read('brawly_pair_prove.txt'), tree, treeStatus: 'done' }), pairPlan);
  const second = model.steer.find(item => item.situation === 'Grotle 12-37 vs Lopunny full');
  assert.deepEqual([second.routes, second.paste], [[], 'Grotle 12-37 vs Lopunny full -> ']);
  assert.ok(model.steer.find(item => item.situation === 'Masquerain 1-42 vs Lopunny full').routes.length > 0);
});

test('model with the tree: a sampled report\'s rows are matched by their situation (the sampled report has no goal ids)', () => {
  // (the same report as the sampled engine prints it: no goal ids in front of the situations)
  const sampledText = `(too many branches to enumerate: sampled fights instead; --prove insists)\n${read('brawly_pair_prove.txt').replace(/(%)  g\d+ {1,2}/g, '$1  ')}`;
  const model = modelOf(stateOf({ planText: pairPlan, reportText: sampledText, tree: pairTree(), treeStatus: 'done' }), pairPlan);
  assert.equal(model.sampled, true);
  assert.deepEqual(model.steer.map(item => item.id), ['g1', 'g2', 'g3', 'g4', 'g5']);
  assert.ok(model.steer.every(item => item.routes.length > 0));
});

test('model with a tree that cannot be read: the report stays, and the tree says why not', () => {
  const tree = pairTree();
  tree.nodes = null;
  const model = modelOf(stateOf({ planText: pairPlan, reportText: read('brawly_pair_prove.txt'), tree, treeStatus: 'done' }), pairPlan);
  assert.equal(model.summary.win, '0%');
  assert.equal(model.steer.length, 5);
  assert.equal(model.tree.status, 'failed');
  assert.match(model.tree.note, /could not read the checker's branch tree/);
  assert.equal(model.tree.present, false);
});

test('model: a result that is the tree alone (an older state) reads as before, with the tree\'s own numbers and words', () => {
  const tree = pairTree();
  const state = { status: 'done', version: 1, text: pairPlan, mode: 'tree', good: { version: 1, text: pairPlan, tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
  const model = modelOf(state, pairPlan, { expanded: new Set(tree.nodes.map(node => node.key)) });
  assert.equal(model.mode, 'tree');
  assert.equal(model.tree, null);
  assert.equal(model.summary.tooRare, '5.6%');
  assert.ok(JSON.stringify(model.fightTree).includes('too rare to follow'));
});

/* ---------- her plan against Roxanne: every open situation says how you get there ---------- */

const a4Plan = read('a4_roxanne.line');
const a4Tree = () => parseTreeOutput(read('a4_roxanne_tree.json')).tree;

test('real plan (a4_roxanne, sampled report, exhaustive tree that follows 7% of the fights): every open situation has a way in, the exact ones and the ones the tree has several goals for', () => {
  const model = modelOf(stateOf({ planText: a4Plan, reportText: read('a4_roxanne_prove.txt'), tree: a4Tree(), treeStatus: 'done' }), a4Plan);
  assert.equal(model.sampled, true);
  assert.deepEqual(model.steer.map(item => [item.situation, item.share]), [
    ['Hitmonlee 1-55 vs Carracosta 3-40', '18.7%'],
    ['Hitmonlee fainted vs Lunatone 1-82', '18.1%'],
    ['Octillery fainted vs Carracosta 42-76', '4.4%'],
    ['Seadra fainted vs Solrock 1-37', '0.48%']
  ]);
  // the sampled report merges what the tree keeps apart (the top row is four of its goals: Hitmonlee 36-55 vs Carracosta 4-16, 3-28, ...):
  // before, only the last row, whose words are the tree's own, had a way in
  assert.ok(model.steer.every(item => item.routes.length > 0), model.steer.map(item => item.routes.length).join(','));
  assert.deepEqual(model.steer[0].routeCoverage, { seen: '5.0%', counts: '18.7%' });
  assert.deepEqual(model.steer[1].routeCoverage, { seen: '1.3%', counts: '18.1%' });
  assert.deepEqual(model.steer[2].routeCoverage, { seen: '1.8%', counts: '4.4%' });
  assert.equal(model.steer[3].routeCoverage, undefined, 'the exact one needs no note');
  assert.deepEqual(model.steer.map(item => item.tagChips), [['Carracosta +1 all stats'], ['Lunatone +1 all stats'], ['Carracosta +1 all stats'], ['Solrock atk -2']]);
  assert.deepEqual(model.steer.map(item => item.routes[0].turns.length), [18, 16, 16, 6]);
  assert.deepEqual(model.steer.map(item => item.routes[0].shareText), ['26%', '92%', '48%', '100%']);
  assert.equal(model.tree.cut.text, '93.1%');
});

test('real plan: a way in is a list of turns that tells everything that happens, in the order it happens', () => {
  const model = modelOf(stateOf({ planText: a4Plan, reportText: read('a4_roxanne_prove.txt'), tree: a4Tree(), treeStatus: 'done' }), a4Plan);
  const turns = model.steer[0].routes[0].turns;
  const words = turn => turn.events.map(event => event.parts.map(part => part.text).join(''));
  const first = turns[0];
  assert.deepEqual([first.turn, first.line, first.action], [1, 26, 'Double Kick']);
  assert.deepEqual([first.us, first.them], [{ name: 'Hitmonlee', hp: '', extras: '' }, { name: 'Bisharp', hp: '', extras: '' }]);
  assert.deepEqual(words(first), ['Hitmonlee: Double Kick, 48-60 x2', 'Bisharp faints. Roxanne sends Solrock.']);
  assert.deepEqual(first.events[1].parts.map(part => part.tone || ''), ['faint', ''], 'the faint is red, the send-in is not');
  assert.equal(first.chanceText, '', 'an outcome that nearly always happens has no chance to tell');
  // a switch, the foe's move after it (it fails), a status move's effect, an item
  assert.deepEqual(words(turns[1]), ['You switch to Linoone-Galar.', 'Solrock: Psycho Cut, fails']);
  assert.deepEqual(words(turns[2]), ['Linoone-Galar: Baby-Doll Eyes, Solrock Atk -1', 'Solrock: Stomping Tantrum, 32-38']);
  assert.equal(turns[2].chanceText, '94%');
  assert.deepEqual([turns[3].us, turns[3].them], [{ name: 'Linoone-Galar', hp: '39-45 HP', extras: '' }, { name: 'Solrock', hp: '', extras: 'Atk -1' }]);
  assert.deepEqual(words(turns[3]), ['Linoone-Galar: Baby-Doll Eyes, Solrock Atk -2', 'Solrock: Rock Slide, 18-22', 'Linoone-Galar eats its Oran Berry, +10 HP']);
  // the odds of the AI's pick, when it was not certain
  assert.ok(words(turns[5]).includes('Solrock: Rock Slide (84%; Psycho Cut 16%), 13-16'));
  // the last turns of the way into "Hitmonlee vs Carracosta after Octillery fainted": the faint, then the send-in
  const last = turns[turns.length - 1];
  assert.deepEqual([last.action, last.us, words(last)], ['send Hitmonlee', { name: 'Octillery', hp: 'fainted', extras: '' }, ['You send Hitmonlee.']]);
  assert.deepEqual(words(turns[turns.length - 2]).slice(-1), ['Octillery faints.']);
  // every turn names the line that acted (a line of her plan as it is now)
  assert.ok(turns.every(turn => Number.isInteger(turn.line) && a4Plan.split('\n')[turn.line].trim().length > 0));
  assert.equal(model.steer[0].routes[0].pathShareText, '3%');
});

test('real plan: until the tree of the new text is done, the last tree stays, and its lines follow the edits', () => {
  // the tree of the plan as it was; since then a line was added at the top and the report is of that text
  const edited = `# a new first line\n${a4Plan}`;
  const state = stateOf({ planText: edited, reportText: read('a4_roxanne_prove.txt'), treeStatus: 'onsave', version: 2 });
  state.lastTree = { tree: a4Tree(), text: a4Plan, version: 1, seconds: 194, finishedAt: 1795911924158 };
  const model = modelOf(state, edited);
  assert.deepEqual([model.tree.status, model.tree.present, model.tree.stale, model.tree.seconds, model.tree.finishedAt], ['onsave', true, true, '194', 1795911924158]);
  assert.ok(model.steer.every(item => item.routes.length > 0));
  // the lines of the old tree are told as the document has them now (one further down)
  assert.equal(model.steer[0].routes[0].turns[0].line, 27);
  assert.ok(model.fightTree);
  // the cases are told apart by their line in the checked text, which the old tree does not share: no "next" from it
  assert.ok(model.cases.every(entry => entry.next.length === 0));
  assert.deepEqual(model.branches, []);

  // and with no tree at all there is nothing to show but the report
  const none = modelOf(stateOf({ planText: edited, reportText: read('a4_roxanne_prove.txt'), treeStatus: 'onsave', version: 2 }), edited);
  assert.deepEqual([none.tree.present, none.tree.stale, none.fightTree], [false, false, null]);
  assert.ok(none.steer.every(item => item.routes.length === 0));
});

test('real plan: a spot the tree cannot reach says so (every way here is rarer than the tree follows)', () => {
  const tree = a4Tree();
  tree.goals = tree.goals.filter(goal => goal.foe.name !== 'Lunatone');
  const model = modelOf(stateOf({ planText: a4Plan, reportText: read('a4_roxanne_prove.txt'), tree, treeStatus: 'done' }), a4Plan);
  const lunatone = model.steer.find(item => item.situation.includes('Lunatone'));
  assert.deepEqual(lunatone.routes, []);
  assert.equal(lunatone.routeNote, `the branch tree does not reach this spot: each single way here is rarer than 0.1% of fights, but together they are ${lunatone.share}`);
  assert.ok(model.steer.filter(item => !item.situation.includes('Lunatone')).every(item => item.routes.length > 0));
});

test('real plan: a spot an older tree does not have is not called too rare (the tree is of the text before the edit)', () => {
  // wilton.line: the old tree was of the plan before two new cases, so it has no goal for the spot they lead to (9.1% of fights)
  const tree = a4Tree();
  tree.goals = tree.goals.filter(goal => goal.foe.name !== 'Lunatone');
  const edited = `# a new first line\n${a4Plan}`;
  const state = stateOf({ planText: edited, reportText: read('a4_roxanne_prove.txt'), treeStatus: 'onsave', version: 2 });
  state.lastTree = { tree, text: a4Plan, version: 1, seconds: 3, finishedAt: 1 };
  const lunatone = modelOf(state, edited).steer.find(item => item.situation.includes('Lunatone'));
  assert.deepEqual(lunatone.routes, []);
  assert.equal(lunatone.routeNote, 'the branch tree is of the plan before your last edit, which did not reach this spot: its routes come with the new tree');
});

/* ---------- a double battle: the AI's odds at each open spot come from the report (doubles have no branch tree) ---------- */

test('doubles report: the "AI:" line under an open spot gives the odds per AI mon, and the panel model carries them', () => {
  const planText = read('ginamia_doubles.line');
  const report = parseReport(read('ginamia_doubles_prove.txt'));
  assert.equal(report.steer.length, 2);
  assert.deepEqual(report.steer[0].aiByMon, [
    { mon: 'Dedenne', picks: [{ move: 'Dazzling Gleam', percent: 68 }, { move: 'Electroweb', percent: 32 }] },
    { mon: 'Clefairy', picks: [{ move: 'Follow Me', percent: 50 }, { move: 'Helping Hand', percent: 50 }] }
  ]);
  assert.equal(report.steer[0].party.length, 2, 'the party line after it is still read');
  const model = modelOf(stateOf({ planText, reportText: read('ginamia_doubles_prove.txt') }), planText);
  assert.deepEqual(model.steer[0].aiByMon.map(entry => entry.mon), ['Dedenne', 'Clefairy']);
});

test('doubles report: a target and a move name with spaces survive the parse', () => {
  const report = parseReport('UNPLANNED STEERS (no case covers this):\n   50.0%  g1  ERROR A full + B full vs Mr. Mime full + C full   turn 1\n          AI: Mr. Mime: Psychic > A 70%, Thunder Wave > B 30%; C: Protect 100%\n');
  assert.deepEqual(report.steer[0].aiByMon, [
    { mon: 'Mr. Mime', picks: [{ move: 'Psychic > A', percent: 70 }, { move: 'Thunder Wave > B', percent: 30 }] },
    { mon: 'C', picks: [{ move: 'Protect', percent: 100 }] }
  ]);
});

test('field effects are blue labels with their turns left, and the row still finds its goal when only the count differs', () => {
  const { parseReport } = require('../../src/core/report');
  const row = "   70.0%  ERROR Copperajah 112-186 vs Reuniclus full  [me spa -1, trick room 2 turns left, sand (60% of these)]   turn 5";
  const report = parseReport(`UNPLANNED STEERS (no case covers this):\n${row}\n\nunplanned death 0%   win 0%   planned steer 0%   unplanned steer 70.0%\n`);
  assert.deepEqual(report.steer[0].tags, ['me spa -1', 'trick room 2 turns left', 'sand (60% of these)']);
  const { foldTags } = require('../../src/core/chips');
  assert.deepEqual(foldTags(report.steer[0].tags, { me: 'Copperajah', foe: 'Reuniclus' }), ['Copperajah spa -1', 'trick room 2 turns left', 'sand (60% of these)']);
  const { spotTags } = require('../../src/core/treemodel');
  assert.equal(spotTags(report.steer[0].tags, 'Copperajah', 'Reuniclus'), spotTags(['Copperajah spa -1', 'trick room 1-2 turns left'], 'Copperajah', 'Reuniclus'));
  assert.notEqual(spotTags(['trick room 2 turns left'], 'a', 'b'), spotTags([], 'a', 'b'));
});
