'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LineService, RunStatus, RunReason, ResultMode, TreeStatus, snapshotFileFor } = require('../../src/service');
const { SerialScheduler, SUPERSEDED } = require('../../src/scheduler');
const { writeFakeChecker, fakeCheckerFile } = require('./fake-checker');

const fixtures = path.join(__dirname, '..', 'fixtures');

const madeRoots = [];
test.after(() => {
  for (const root of madeRoots) fs.rmSync(root, { recursive: true, force: true });
});

/**
 * The source of a stand-in checker that prints canned reports (Node, so it runs on Windows too; fake-checker.js). Only a checker
 * that knows --tree mentions it: the service reads the checker's files for the flag, so without `knowsTree` the source never names it.
 */
const scriptFor = knowsTree => {
  const treeBranch = knowsTree
    ? `if (args.includes('--tree')) {
  if (env.FAKE_TREE === 'tree') {
    sleep(env.FAKE_TREE_DELAY);
    process.stderr.write('(waiting: another checker run is going on this machine)\\n');
    out(fixture('brawly_tree.json').replace(/\\n/g, '') + '\\n');
  } else if (env.FAKE_TREE === 'old') out('{"verdict":"RISK","anyDeath":0.03}\\n');
  else if (env.FAKE_TREE === 'planerror') out('{"schema":"line-tree/1","error":"PLAN ERROR","errors":["line 13: Masquerian is not in the party"]}\\n');
  else text(args[0]);
}
else `
    : '';
  return `'use strict';
const fs = require('fs'), path = require('path');
const fixtures = ${JSON.stringify(fixtures)};
const args = process.argv.slice(2), env = process.env;
const fixture = name => fs.readFileSync(path.join(fixtures, name), 'utf8');
const out = text => process.stdout.write(text);
const sleep = seconds => {
  const ms = Number(seconds || 0) * 1000;
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};
fs.appendFileSync(env.FAKE_PROVE_COUNT, args.join(' ') + '\\n');
fs.appendFileSync(env.FAKE_PROVE_COUNT + '.interactive', (env.RNB_PROVE_INTERACTIVE || 'unset') + '\\n');
sleep(env.FAKE_PROVE_DELAY);
const text = file => {
  if (fs.readFileSync(file, 'utf8').includes('Masquerian')) return out(fixture('err_typo_case_mon.txt'));
  if (env.FAKE_BIG === '1') {
    if (!args.includes('--sample')) return out(fixture('roxanne_cut_prove.txt'));
    if (env.FAKE_SAMPLE_FAIL === '1') return process.stderr.write('ERROR: the sampled engine broke\\n');
    return out(fixture('roxanne_sampled_prove.txt').split('\\n').slice(1).join('\\n'));
  }
  if (env.FAKE_SAMPLED === '1') out('(too many branches to enumerate: sampled fights instead; --prove insists)\\n');
  if (env.FAKE_WIDE) {
    const refining = args.includes('--se');
    if (refining) sleep(env.FAKE_REFINE_DELAY);
    return out(fixture('brawly_prove.txt').replace(/^unplanned death .*$/m, 'unplanned death ' + (refining ? '19.4% (+-0.05%)' : '19.9% (+-' + env.FAKE_WIDE + '%)') + '   win 30.0%   planned steer 0%   unplanned steer 0%'));
  }
  return out(fixture('brawly_prove.txt'));
};
${treeBranch}text(args[0]);
`;
};

/** A stand-in checkout, so the service is tested without the real engine. */
const makeFakeRoot = ({ knowsTree = true } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'line-vscode-fake-'));
  madeRoots.push(root);
  writeFakeChecker(root, scriptFor(knowsTree));
  const planPath = path.join(root, 'plan.line');
  fs.writeFileSync(planPath, 'trainer: x\n');
  const countFile = path.join(root, 'count.txt');
  fs.writeFileSync(countFile, '');
  process.env.FAKE_PROVE_COUNT = countFile;
  process.env.FAKE_TREE = '';
  process.env.FAKE_TREE_DELAY = '0';
  process.env.FAKE_SAMPLED = '';
  process.env.FAKE_BIG = '';
  process.env.FAKE_SAMPLE_FAIL = '';
  process.env.FAKE_WIDE = '';
  process.env.FAKE_REFINE_DELAY = '0';
  return {
    root,
    planPath,
    runs: () => fs.readFileSync(countFile, 'utf8').split('\n').filter(Boolean).length,
    calls: () => fs.readFileSync(countFile, 'utf8').split('\n').filter(Boolean),
    /** The value of RNB_PROVE_INTERACTIVE each run of the checker saw. */
    interactiveValues: () => fs.readFileSync(`${countFile}.interactive`, 'utf8').split('\n').filter(Boolean)
  };
};

const snapshot = (planPath, text, version = 1) => ({ key: `file://${planPath}`, fsPath: planPath, version, text });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const keyOf = planPath => `file://${planPath}`;
/** Wait until `check()` holds (polling), so a test does not depend on how long the stand-in checker takes. */
const waitFor = async (check, timeoutMs = 4000) => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await sleep(10);
  }
};
/** A service whose tree follows the text report almost at once. */
const quickTree = (settings = {}) => new LineService({ getSettings: () => ({ treeDelayMs: 20, ...settings }) });

test('scheduler: runs one at a time, newest waiting request wins', async () => {
  const scheduler = new SerialScheduler();
  let release;
  const first = scheduler.request('a', () => new Promise(resolve => (release = () => resolve('first'))));
  const second = scheduler.request('a', async () => 'second');
  const third = scheduler.request('a', async () => 'third');
  const urgent = scheduler.request('b', async () => 'urgent', { priority: 5 });
  assert.equal(scheduler.runningKey, 'a');
  assert.equal(await second, SUPERSEDED);
  release();
  assert.equal(await first, 'first');
  assert.equal(await urgent, 'urgent');
  assert.equal(await third, 'third');
  await sleep(0);
  assert.equal(scheduler.busy, false);
});

test('service: a run parses the report and keeps it as the last good one', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  const service = new LineService();
  const changes = [];
  service.on('change', () => changes.push(service.state(`file://${fake.planPath}`).status));
  const state = await service.run(snapshot(fake.planPath, 'trainer: x\nelse steer\n'));
  assert.equal(state.status, RunStatus.Done);
  assert.equal(state.report.cases.length, 5);
  assert.equal(state.good.report.cases.length, 5);
  assert.equal(state.version, 1);
  assert.deepEqual(changes, [RunStatus.Running, RunStatus.Done]);
  assert.equal(fs.readFileSync(snapshotFileFor(`file://${fake.planPath}`), 'utf8'), 'trainer: x\nelse steer\n');
  service.dispose();
});

test('service: every checker run asks for the editor-only lock slot (RNB_PROVE_INTERACTIVE=1)', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  const service = new LineService();
  await service.run(snapshot(fake.planPath, 'trainer: x\nelse steer\n', 1));
  await service.run(snapshot(fake.planPath, 'trainer: x\nelse steer\n# edit\n', 2));
  assert.ok(fake.interactiveValues().length >= 2);
  assert.deepEqual([...new Set(fake.interactiveValues())], ['1']);
  service.dispose();
});

test('service: a plan error replaces the report but the last good report stays available', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  const service = new LineService();
  await service.run(snapshot(fake.planPath, 'fine\n', 1));
  const broken = await service.run(snapshot(fake.planPath, 'Masquerian\n', 2));
  assert.equal(broken.report.planErrors.length, 1);
  assert.equal(broken.report.cases.length, 0);
  assert.equal(broken.good.version, 1);
  assert.equal(broken.good.report.cases.length, 5);
  service.dispose();
});

test('service: typing is debounced into one run', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  const service = new LineService({ getSettings: () => ({ debounceMs: 60, args: [], rootOverride: '' }) });
  let version = 0;
  for (let i = 0; i < 4; i++) {
    version++;
    const text = `edit ${version}\n`;
    service.schedule(() => snapshot(fake.planPath, text, version));
    await sleep(15);
  }
  await waitFor(() => (service.state(`file://${fake.planPath}`) || {}).version === 4, 20000);
  await sleep(200);
  assert.equal(fake.runs(), 1);
  service.dispose();
});

test('service: edits during a run coalesce into one follow-up run with the newest text', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0.3';
  const service = new LineService();
  const first = service.run(snapshot(fake.planPath, 'one\n', 1));
  await sleep(50);
  const second = service.run(snapshot(fake.planPath, 'two\n', 2));
  const third = service.run(snapshot(fake.planPath, 'three\n', 3));
  const [a, b, c] = await Promise.all([first, second, third]);
  assert.equal(a.version, 1);
  assert.equal(b, undefined);
  assert.equal(c.version, 3);
  assert.equal(fake.runs(), 2);
  service.dispose();
});

test('service: no checkout above the file is a failure state, not a throw', async () => {
  const lonely = path.join(os.tmpdir(), 'line-vscode-lonely.line');
  fs.writeFileSync(lonely, 'x\n');
  const service = new LineService();
  const result = await service.run({ key: 'file://lonely', fsPath: lonely, version: 1, text: 'x\n' });
  assert.equal(result, undefined);
  assert.equal(service.state('file://lonely').status, RunStatus.Failed);
  assert.match(service.state('file://lonely').error, /no checkout/);
  service.dispose();
  fs.rmSync(lonely, { force: true });
});

test('service: the text report is published first; the branch tree follows on the same plan and is added to the same result', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const service = quickTree();
  const key = keyOf(fake.planPath);
  const seen = [];
  service.on('change', () => {
    const state = service.state(key);
    seen.push(`${state.status}/${state.treeStatus || '-'}/${state.tree ? 'tree' : 'no tree'}`);
  });
  const saved = await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  // the CLI's own report is what the first result is: all its numbers, no tree yet, the tree on its way
  assert.equal(saved.mode, ResultMode.Text);
  assert.equal(saved.report.cases.length, 5);
  assert.equal(saved.tree, null);
  assert.equal(saved.treeStatus, TreeStatus.Waiting);
  assert.equal(saved.good.report.cases.length, 5);
  assert.equal(fake.runs(), 1);
  assert.ok(!fake.calls()[0].includes('--tree'), 'the first request is the CLI run');

  await waitFor(() => service.state(key).treeStatus === TreeStatus.Done);
  const done = service.state(key);
  assert.equal(done.version, 1);
  assert.equal(done.mode, ResultMode.Text, 'the result stays the text report; the tree is added to it');
  assert.equal(done.report.cases.length, 5);
  assert.equal(done.tree.cases.length, 5);
  assert.equal(done.good.tree.goals.length, 3);
  assert.equal(done.good.report.cases.length, 5);
  assert.match(fake.calls()[1], /--tree --json$/);
  assert.deepEqual(seen, ['running/-/no tree', 'done/waiting/no tree', 'done/running/no tree', 'done/done/tree']);
  // the tree request is the same kind of client as the text request: the editor's own lock slot, so it reaches the same warm server
  assert.deepEqual([...new Set(fake.interactiveValues())], ['1']);
  // the last tree stays with the document, with the text it checked
  assert.equal(done.lastTree.version, 1);
  assert.equal(done.lastTree.text, 'a\n');
  assert.equal(done.lastTree.tree.cases.length, 5);

  // an explicit check with arguments passes them to both requests
  await service.run(snapshot(fake.planPath, 'c\n', 3), { reason: RunReason.Explicit, args: ['--final'] });
  assert.equal(fake.calls()[2], `${snapshotFileFor(key)} --final --ways`);
  await waitFor(() => fake.runs() >= 4);
  assert.match(fake.calls()[3], /--tree --json --final/);
  service.dispose();
});

test('service: a result that gets no branch tree (the tree is off) drops the last one', async () => {
  const { parseReport } = require('../../src/core/report');
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const service = quickTree();
  const key = keyOf(fake.planPath);
  await service.run(snapshot(fake.planPath, 'one\n', 1), { reason: RunReason.Save });
  await waitFor(() => service.state(key).treeStatus === TreeStatus.Done);
  const { report, root } = service.state(key);
  const result = { ms: 1 };
  const finish = (version, text, verdict) => {
    const outcome = { report: { ...report, ...parseReport(text).gauntlet && { gauntlet: parseReport(text).gauntlet } }, result };
    const plan = verdict.clean ? (text ? { status: TreeStatus.None, note: 'off' } : service.planTree(root, RunReason.Typing)) : { status: TreeStatus.None, note: '' };
    return service.finish(snapshot(fake.planPath, `${version}\n`, version), root, [], outcome, verdict, plan);
  };
  const gauntlet = 'gauntlet: Grunt #1 0% > Grunt #2 0%   (the share of all fights that won each one)\n';
  assert.ok(finish(2, '', { error: '', clean: true }).lastTree, 'one trainer: the last tree stays until the next one');
  assert.ok(finish(3, gauntlet, { error: '', clean: false }).lastTree, 'a line half typed: the last tree stays');
  assert.equal(finish(4, gauntlet, { error: '', clean: true }).lastTree, null);
  service.dispose();
});

test('service: a check while typing is the fast check only when the tree is slow; the tree is built when the file is saved, and the last tree stays meanwhile', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const service = quickTree();
  service.quickTreeSeconds = 0;   // (as for a plan whose tree is slow)
  const key = keyOf(fake.planPath);
  await service.run(snapshot(fake.planPath, 'one\n', 1), { reason: RunReason.Save });
  await waitFor(() => service.state(key).treeStatus === TreeStatus.Done);
  const treeOfOne = service.state(key).tree;

  const typed = await service.run(snapshot(fake.planPath, 'two\n', 2), { reason: RunReason.Typing });
  assert.equal(typed.treeStatus, TreeStatus.OnSave);
  assert.equal(typed.tree, null, 'the tree of "one" is not the tree of "two"');
  assert.equal(typed.good.tree, null);
  assert.equal(typed.lastTree.tree, treeOfOne, 'but it is the last tree there was, and the panel keeps it');
  assert.equal(typed.lastTree.version, 1);
  await sleep(120);
  assert.equal(fake.runs(), 3, 'one tree for the save, none for the typing');

  const saved = await service.run(snapshot(fake.planPath, 'two\n', 3), { reason: RunReason.Save });
  assert.equal(saved.treeStatus, TreeStatus.Waiting);
  await waitFor(() => service.state(key).treeStatus === TreeStatus.Done);
  assert.equal(service.state(key).lastTree.version, 3);
  assert.equal(fake.runs(), 5);
  service.dispose();
});

test('service: a plan that was sampled gets its tree by itself, like any other: the cycle is the report first, then the tree, no button', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  process.env.FAKE_SAMPLED = '1';
  const service = quickTree();
  const key = keyOf(fake.planPath);
  const state = await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  assert.equal(state.report.sampled, true);
  assert.equal(state.treeStatus, TreeStatus.Waiting);
  assert.equal(fake.runs(), 1, 'the report is what the first result is');
  await waitFor(() => service.state(key).treeStatus === TreeStatus.Done);
  assert.equal(fake.runs(), 2);
  assert.match(fake.calls()[1], /--tree --json$/);
  assert.equal(service.state(key).good.tree.cases.length, 5);
  assert.equal(service.state(key).report.sampled, true, 'the sampled numbers stay the result');
  assert.equal(service.state(key).treeStartedAt, null, 'the clock stops when the tree is there');
  service.dispose();
});

test('service: a tree that takes long is not given up on after a few minutes, and the panel is told when it started', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  process.env.FAKE_TREE_DELAY = '0.4';
  const service = quickTree();
  const key = keyOf(fake.planPath);
  await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  await waitFor(() => service.state(key).treeStatus === TreeStatus.Running);
  const started = service.state(key).treeStartedAt;
  assert.ok(Date.now() - started < 2000 && started > 0);
  await waitFor(() => service.state(key).treeStatus === TreeStatus.Done);
  assert.equal(service.state(key).treeStartedAt, null);
  service.dispose();
});

test('service: an older checkout (no schema in --json) keeps the text report and stops asking for a tree', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'old';
  const service = quickTree();
  const key = keyOf(fake.planPath);
  const first = await service.run(snapshot(fake.planPath, 'a\n', 1));
  assert.equal(first.mode, ResultMode.Text);
  assert.equal(first.report.cases.length, 5);
  await waitFor(() => service.state(key).treeStatus === TreeStatus.None && fake.runs() === 2);
  assert.match(service.state(key).treeNote, /no schema/);
  assert.equal(service.state(key).report.cases.length, 5);
  assert.equal(service.state(key).good.tree, null);
  const second = await service.run(snapshot(fake.planPath, 'b\n', 2));
  assert.equal(second.treeStatus, TreeStatus.None, 'later runs do not ask for a tree');
  await sleep(120);
  assert.equal(fake.runs(), 3, 'one text run, one tree attempt, one more text run');
  service.dispose();
});

test('service: tree off in settings never asks for a tree', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const service = new LineService({ getSettings: () => ({ tree: 'off' }) });
  const state = await service.run(snapshot(fake.planPath, 'a\n', 1));
  assert.equal(state.mode, ResultMode.Text);
  assert.equal(fake.runs(), 1);
  assert.ok(!fake.calls()[0].includes('--tree'));
  service.dispose();
});

test('service: a plan error in the text run asks for no tree', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const service = quickTree();
  const state = await service.run(snapshot(fake.planPath, 'Masquerian\n', 1));
  assert.equal(state.mode, ResultMode.Text);
  assert.equal(state.report.planErrors.length, 1);
  assert.equal(state.report.planErrors[0].token, 'Masquerian');
  assert.equal(state.treeStatus, TreeStatus.None);
  await sleep(120);
  assert.equal(fake.runs(), 1);
  service.dispose();
});

test('service: a tree for a plan the checker has no tree for (a double battle) says so and keeps the report', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'planerror';
  const service = quickTree();
  const key = keyOf(fake.planPath);
  const state = await service.run(snapshot(fake.planPath, 'a\n', 1));
  assert.equal(state.report.cases.length, 5);
  await waitFor(() => fake.runs() === 2 && service.state(key).treeStatus === TreeStatus.None);
  assert.match(service.state(key).treeNote, /Masquerian/);
  assert.equal(service.state(key).report.cases.length, 5);
  service.dispose();
});

test('service: a checkout whose checker has no --tree yet is never asked for a tree (no wasted run)', async () => {
  const fake = makeFakeRoot({ knowsTree: false });
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const logs = [];
  const service = new LineService({ log: message => logs.push(message) });
  const state = await service.run(snapshot(fake.planPath, 'a\n', 1));
  assert.equal(state.mode, ResultMode.Text);
  assert.equal(fake.runs(), 1);
  assert.ok(!fake.calls()[0].includes('--tree'));
  assert.ok(logs.some(message => /no --tree yet/.test(message)));
  service.dispose();
});

test('service: when the checkout is updated to a checker with --tree, the next run tries it', async () => {
  const fake = makeFakeRoot({ knowsTree: false });
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const service = quickTree();
  assert.equal((await service.run(snapshot(fake.planPath, 'a\n', 1))).treeStatus, TreeStatus.None);

  writeFakeChecker(fake.root, scriptFor(true));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(fakeCheckerFile(fake.root), later, later);
  const state = await service.run(snapshot(fake.planPath, 'b\n', 2));
  assert.equal(state.mode, ResultMode.Text);
  await waitFor(() => service.state(keyOf(fake.planPath)).treeStatus === TreeStatus.Done);
  assert.equal(fake.calls().filter(call => call.includes('--tree')).length, 1);
  service.dispose();
});

test('service: an edit while the tree has not started cancels it; the tree that follows is the new text\'s', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const service = quickTree({ treeDelayMs: 150 });
  const key = keyOf(fake.planPath);
  await service.run(snapshot(fake.planPath, 'one\n', 1));
  assert.equal(service.state(key).treeStatus, TreeStatus.Waiting);
  // an edit (the typing debounce calls schedule) drops the tree of the text before it, long before the edit itself is checked
  service.schedule(() => snapshot(fake.planPath, 'two\n', 2), { delayMs: 400, reason: RunReason.Save });
  await sleep(300);
  assert.equal(fake.calls().filter(call => call.includes('--tree')).length, 0, 'the tree of "one" never started, although the state still was its text');
  assert.equal(service.state(key).version, 1);
  await waitFor(() => service.state(key).version === 2 && service.state(key).treeStatus === TreeStatus.Done);
  assert.equal(service.state(key).good.version, 2);
  assert.equal(fake.calls().filter(call => call.includes('--tree')).length, 1);
  service.dispose();
});

test('service: closing the document or disposing the service cancels the waiting tree', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const service = quickTree({ treeDelayMs: 80 });
  await service.run(snapshot(fake.planPath, 'one\n', 1));
  service.forget(keyOf(fake.planPath));
  await sleep(200);
  assert.equal(fake.runs(), 1);
  const other = quickTree({ treeDelayMs: 80 });
  await other.run(snapshot(fake.planPath, 'one\n', 1));
  other.dispose();
  await sleep(200);
  assert.equal(fake.runs(), 2);
  service.dispose();
});

test('service: a text request does not wait for a long tree: it is stopped, the text result comes, and the tree of the old text is dropped', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  process.env.FAKE_TREE_DELAY = '3';
  const service = quickTree({ treePreemptMs: 150 });
  const key = keyOf(fake.planPath);
  await service.run(snapshot(fake.planPath, 'one\n', 1), { reason: RunReason.Save });
  await waitFor(() => service.state(key).treeStatus === TreeStatus.Running);

  // she saves again while the tree is running
  const startedAt = Date.now();
  const second = await service.run(snapshot(fake.planPath, 'two\n', 2), { reason: RunReason.Save });
  assert.ok(Date.now() - startedAt < 2000, 'the text result did not wait for the three seconds of the tree');
  assert.equal(second.version, 2);
  assert.equal(second.report.cases.length, 5);
  assert.equal(second.tree, null, 'the stopped tree is not the new text\'s');
  assert.equal(service.state(key).version, 2);
  assert.notEqual(service.state(key).good.tree, undefined);
  assert.equal(service.state(key).good.version, 2);
  service.dispose();
});

test('service: a tree that finishes for a text that has been replaced is dropped (the result of the new text is not touched)', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  const service = quickTree();
  const key = keyOf(fake.planPath);
  await service.run(snapshot(fake.planPath, 'one\n', 1));
  await service.run(snapshot(fake.planPath, 'two\n', 2));
  const before = service.state(key);
  assert.equal(service.settleTree(key, 1, { treeStatus: TreeStatus.Done, treeSeconds: 1, tree: { cases: [], goals: [] } }), undefined);
  assert.equal(service.state(key), before, 'the state was not replaced');
  assert.equal(service.state(key).tree, null);
  service.dispose();
});

test('service: the tree attaches to the last good result when a newer run failed meanwhile (a plan error)', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  const service = quickTree({ treeDelayMs: 400 });
  const key = keyOf(fake.planPath);
  await service.run(snapshot(fake.planPath, 'fine\n', 1));
  // the next edit has a typo: the run fails, the first result stays the last good one (its tree was cancelled by the edit and is offered again)
  const broken = await service.run(snapshot(fake.planPath, 'Masquerian\n', 2));
  assert.equal(broken.good.version, 1);
  assert.equal(broken.treeStatus, TreeStatus.None);
  assert.equal(broken.good.tree, null);
  service.dispose();
});

/* ---------- the cut: 0.01% of fights, 0.1% for a plan too big for that ---------- */

test('service: a check while typing has a time limit; a save, and a time the settings name, do not get it', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  const settings = { tree: 'off', args: [] };
  const service = new LineService({ getSettings: () => settings });
  await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Typing });
  await service.run(snapshot(fake.planPath, 'b\n', 2), { reason: RunReason.Save });
  settings.args = ['--final'];
  await service.run(snapshot(fake.planPath, 'c\n', 3), { reason: RunReason.Typing });
  assert.match(fake.calls()[0], /--ms 1400 --ways$/);
  assert.ok(!fake.calls()[1].includes('--ms'));
  assert.match(fake.calls()[2], /--final --ways$/);
  service.dispose();
});

test('service: an exact report that leaves most of the fights out is followed by the sampled one, and the next checks go to the sampled engine at once', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_BIG = '1';
  process.env.FAKE_TREE = 'tree';
  const service = new LineService({ getSettings: () => ({ tree: 'off' }) });
  const key = keyOf(fake.planPath);
  const seen = [];
  service.on('change', () => seen.push(`${service.state(key).status}:${service.state(key).report ? service.state(key).report.summary && service.state(key).report.summary.win.text : '-'}`));
  const first = await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  // the plain CLI first (its answer on a warm server: 84.1% too rare to follow), then the sampled engine; only the second is published
  assert.equal(fake.runs(), 2);
  assert.ok(!fake.calls()[0].includes('--sample'));
  assert.match(fake.calls()[1], /--sample --ways$/);
  assert.equal(first.report.sampled, true);
  assert.equal(first.report.summary.win.text, '61.9%');
  assert.equal(first.report.summary.tooRare, null);
  assert.deepEqual(first.args, ['--sample'], 'the status line says which engine gave the numbers');
  assert.deepEqual(seen, ['running:-', 'done:61.9%'], 'the numbers that leave 84.1% out were never shown');
  assert.equal(first.treeStatus, TreeStatus.None, 'the tree is off in this test');

  // the automatic checks that follow skip the exact attempt
  await service.run(snapshot(fake.planPath, 'b\n', 2), { reason: RunReason.Typing });
  assert.equal(fake.runs(), 3);
  assert.match(fake.calls()[2], /--sample --ms 1400 --ways$/);
  await service.run(snapshot(fake.planPath, 'c\n', 3), { reason: RunReason.Save });
  assert.equal(fake.runs(), 4);
  // a check she asks for is the plain CLI again (a plan that got smaller is exact again)
  const explicit = await service.run(snapshot(fake.planPath, 'd\n', 4), { reason: RunReason.Explicit });
  assert.equal(fake.runs(), 6);
  assert.ok(!fake.calls()[4].includes('--sample'));
  assert.match(fake.calls()[5], /--sample --ways$/);
  assert.equal(explicit.report.sampled, true);
  service.dispose();
});

test('service: a plan that is exact stays on the plain CLI (a few percent too rare to follow is the checker\'s own cut, not a reason to sample)', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  const service = new LineService({ getSettings: () => ({ tree: 'off' }) });
  const state = await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  assert.equal(state.report.summary.tooRare.text, '1.4%');
  assert.equal(state.report.sampled, false);
  await service.run(snapshot(fake.planPath, 'b\n', 2), { reason: RunReason.Save });
  assert.equal(fake.runs(), 2);
  assert.ok(fake.calls().every(call => !call.includes('--sample')));
  service.dispose();
});

test('service: --sample or --prove in the settings is the user\'s own choice: the report stays what that engine says', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_BIG = '1';
  const service = new LineService({ getSettings: () => ({ tree: 'off' }) });
  const prove = await service.run(snapshot(fake.planPath, 'a\n', 1), { args: ['--prove'], reason: RunReason.Save });
  assert.equal(fake.runs(), 1);
  assert.equal(prove.report.summary.tooRare.text, '84.1%');
  assert.equal(prove.report.sampled, false);
  const sample = await service.run(snapshot(fake.planPath, 'b\n', 2), { args: ['--sample'], reason: RunReason.Save });
  assert.equal(fake.runs(), 2);
  assert.equal(fake.calls()[1], `${snapshotFileFor(keyOf(fake.planPath))} --sample --ways`, 'not asked for twice');
  assert.equal(sample.report.sampled, true);
  // and nothing was remembered for the plain checks after them
  await service.run(snapshot(fake.planPath, 'c\n', 3), { reason: RunReason.Save });
  assert.ok(!fake.calls()[2].includes('--sample'));
  service.dispose();
});

test('service: when the sampled engine fails, the exact report stays (with what it leaves out), and the next check tries it again', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_BIG = '1';
  process.env.FAKE_SAMPLE_FAIL = '1';
  const service = new LineService({ getSettings: () => ({ tree: 'off' }) });
  const state = await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  assert.equal(state.status, RunStatus.Done);
  assert.equal(state.report.summary.tooRare.text, '84.1%');
  assert.deepEqual(state.args, []);
  assert.equal(fake.runs(), 2);
  process.env.FAKE_SAMPLE_FAIL = '';
  const later = await service.run(snapshot(fake.planPath, 'b\n', 2), { reason: RunReason.Save });
  assert.equal(later.report.sampled, true);
  service.dispose();
});

test('service: a tree that was stopped to make way for the check of another document follows again after it', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  process.env.FAKE_TREE_DELAY = '2';
  const otherPath = path.join(fake.root, 'other.line');
  fs.writeFileSync(otherPath, 'trainer: y\n');
  const service = quickTree({ treePreemptMs: 100 });
  const first = keyOf(fake.planPath);
  const second = keyOf(otherPath);
  await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  await waitFor(() => fake.calls().some(call => call.includes('--tree')), 20000);

  const checked = await service.run(snapshot(otherPath, 'b\n', 1), { reason: RunReason.Save });
  assert.equal(checked.report.cases.length, 5, 'the other document was checked without waiting for the tree');
  // the first document's tree was stopped and is on its way again, and so is the other's
  await waitFor(() => service.state(first).treeStatus === TreeStatus.Done && service.state(second).treeStatus === TreeStatus.Done, 30000);
  assert.ok(fake.calls().filter(call => call.includes('--tree')).length >= 3, 'the stopped tree, the other document\'s, the first one again');
  service.dispose();
});

test('service: a background file\'s tree that was stopped for the front file waits; it is built when its file comes to the front', async () => {
  // Norman's six-minute tree in a background tab started again after every check of berke.line and kept berke's own tree waiting (2026-12-03)
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  process.env.FAKE_TREE_DELAY = '1';
  const frontPath = path.join(fake.root, 'front.line');
  fs.writeFileSync(frontPath, 'trainer: y\n');
  const service = quickTree({ treePreemptMs: 100 });
  const back = keyOf(fake.planPath);
  const front = keyOf(frontPath);
  service.setFocus(front);
  await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  await waitFor(() => service.state(back).treeStatus === TreeStatus.Running);

  await service.run(snapshot(frontPath, 'b\n', 1), { reason: RunReason.Save });
  await waitFor(() => service.state(front).treeStatus === TreeStatus.Done, 9000);
  await sleep(1500);
  const trees = () => fake.calls().filter(call => call.includes('--tree')).length;
  assert.equal(service.state(back).treeStatus, TreeStatus.Waiting, 'the background tree did not start again on its own');
  assert.ok(trees() <= 2, `the stopped background tree and the front one only (${trees()})`);

  service.setFocus(back);
  await waitFor(() => service.state(back).treeStatus === TreeStatus.Done, 9000);
  assert.ok(service.state(back).tree, 'the tree came when its file was in front');
  service.dispose();
});

test('service: the front file\'s tree goes first, and a background tree that runs is stopped for it', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  process.env.FAKE_TREE_DELAY = '3';
  const otherPath = path.join(fake.root, 'other.line');
  fs.writeFileSync(otherPath, 'trainer: y\n');
  const service = quickTree({ treePreemptMs: 100 });
  const first = keyOf(fake.planPath);
  const second = keyOf(otherPath);
  service.setFocus(first);
  await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  await service.run(snapshot(otherPath, 'b\n', 1), { reason: RunReason.Save });
  // both trees follow; the front file's runs, the background one waits behind it
  await waitFor(() => service.state(first).treeStatus === TreeStatus.Running, 9000);
  assert.equal(service.state(second).treeStatus, TreeStatus.Waiting);

  // she switches to the other file: its tree no longer waits three seconds behind the first one's
  const switchedAt = Date.now();
  service.setFocus(second);
  await waitFor(() => service.state(second).treeStatus === TreeStatus.Running, 2000);
  assert.ok(Date.now() - switchedAt < 2000, 'the background tree was stopped for the front one');
  await waitFor(() => service.state(second).treeStatus === TreeStatus.Done, 9000);
  assert.equal(service.state(first).treeStatus, TreeStatus.Waiting, 'the first file\'s tree waits until it is in front again');
  service.dispose();
});

test('service: closing the document stops its tree for good', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  process.env.FAKE_TREE_DELAY = '1';
  const service = quickTree();
  const key = keyOf(fake.planPath);
  await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  await waitFor(() => service.state(key).treeStatus === TreeStatus.Running);
  service.forget(key);
  await sleep(300);
  assert.equal(service.state(key), undefined);
  assert.ok(fake.calls().filter(call => call.includes('--tree')).length <= 1, 'no second tree for a document that is closed (the first may not have written its line before it was stopped)');
  service.dispose();
});

test('service: an answer with a wide error bar goes on in the background: sharper numbers and their tree replace it', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_TREE = 'tree';
  process.env.FAKE_WIDE = '0.17';
  const service = quickTree();
  const key = keyOf(fake.planPath);
  const first = await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  assert.equal(first.report.summary.unplannedDeath.text, '19.9%', 'the first answer is there at once');
  await waitFor(() => service.state(key).report.summary.unplannedDeath.text === '19.4%' && service.state(key).treeStatus === TreeStatus.Done, 9000);
  assert.equal(service.state(key).good.report.summary.deathError.text, '0.05%');
  await sleep(300);
  const calls = fake.calls().map(call => (call.includes('--tree') ? 'tree' : call.includes('--se') ? 'refine' : 'check'));
  assert.deepEqual(calls, ['check', 'tree', 'refine', 'tree']);
  service.dispose();
});

test('service: no going on for a narrow error bar, while typing, or when the user set the time', async () => {
  for (const [wide, reason, args] of [['0.09', RunReason.Save, undefined], ['0.17', RunReason.Typing, undefined], ['0.17', RunReason.Save, ['--final']]]) {
    const fake = makeFakeRoot();
    process.env.FAKE_PROVE_DELAY = '0';
    process.env.FAKE_WIDE = wide;
    const service = quickTree({ tree: 'off' });
    await service.run(snapshot(fake.planPath, 'a\n', 1), { reason, args });
    await sleep(300);
    assert.equal(fake.runs(), 1, `${wide} ${reason} ${args}`);
    service.dispose();
  }
});

test('service: going on in the background stops at once for another check, and goes on after it', async () => {
  const fake = makeFakeRoot();
  process.env.FAKE_PROVE_DELAY = '0';
  process.env.FAKE_WIDE = '0.17';
  process.env.FAKE_REFINE_DELAY = '20';
  const service = quickTree({ tree: 'off' });
  const key = keyOf(fake.planPath);
  await service.run(snapshot(fake.planPath, 'a\n', 1), { reason: RunReason.Save });
  await waitFor(() => fake.runs() === 2);
  const asked = Date.now();
  process.env.FAKE_REFINE_DELAY = '0';
  const other = path.join(fake.root, 'other.line');
  fs.writeFileSync(other, 'trainer: y\n');
  await service.run(snapshot(other, 'b\n', 1), { reason: RunReason.Typing });
  assert.ok(Date.now() - asked < 5000, 'the check did not wait for it');
  await waitFor(() => service.state(key).report.summary.unplannedDeath.text === '19.4%', 9000);
  service.dispose();
});
