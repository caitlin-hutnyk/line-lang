'use strict';

/*
 * `-> send X` on a turn where our mon is still in (aho3.line, 2026-12-29). The line read "unused: nothing reaches this case" (or, in a sampled
 * report, a check mark with how often it was reached). It now says what to write, in the lens and as a squiggle with a quick fix.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseReport } = require('../../src/core/report');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');
const { makeVscode, installVscode, documentFor, serviceFor } = require('./vscode-stub');

const plan = [
  'trainer: Team Aqua Grunt Aqua Hideout #3',
  'party: Conkeldurr@Black Belt, Roserade',
  '',
  'Conkeldurr vs Sharpedo -> Mach Punch',
  'Conkeldurr 1-213 vs Lanturn full -> send Roserade   # send her in'
].join('\n');

const reportFor = usage => parseReport(`  4  Conkeldurr vs Sharpedo -> Mach Punch                              x1.1  death 2.5%   AI: waterfall 13%
  5  Conkeldurr 1-213 vs Lanturn full -> send Roserade  ${usage}  can't act 96.9%: Conkeldurr is still in (write "switch Roserade")
  -  unplanned steer (no case acts)                                  100.0%

UNPLANNED STEERS (no case covers this, or the case that matches can't act; ERROR = 0.1% of fights or more: each needs a case):
   96.9%  ERROR Conkeldurr 1-213 vs Lanturn full  [or 2 other versions]   turn 8-10
          line 5 matches but can't act: Conkeldurr is still in (write "switch Roserade")
          party: Conkeldurr 1-213, Roserade full

unplanned death 3.1% (+-0.046%)   win 0%   planned steer 0%   unplanned steer 96.9%   unplanned after a death 3.1%
`);

const stateOf = report => ({ status: 'done', version: 3, text: plan, report, good: { report, version: 3, text: plan, args: [], seconds: 1, finishedAt: 1 } });

const withEditor = run => {
  const files = ['../../src/code-actions', '../../src/diagnostics', '../../src/codelens'];
  const vscode = makeVscode();
  const restore = installVscode(vscode);
  for (const file of files) delete require.cache[require.resolve(file)];
  try {
    return run(vscode);
  } finally {
    restore();
    for (const file of files) delete require.cache[require.resolve(file)];
  }
};

for (const usage of ['unused', ' 96.9%']) {
  test(`the lens says what to write, whether the report calls the line ${usage.trim()} or not`, () => {
    withEditor(() => {
      const { caseTitle } = require('../../src/codelens');
      const model = buildViewModel({ fileName: 'x.line', lines: splitLines(plan), documentVersion: 3, state: stateOf(reportFor(usage)) });
      assert.equal(caseTitle(model.cases.find(entry => entry.line === 4)), '$(circle-slash) can\'t act: Conkeldurr is still in (write "switch Roserade")');
      assert.match(caseTitle(model.cases.find(entry => entry.line === 3)), /death 2\.5%$/);
      assert.equal(model.steer[0].blocked.why, 'Conkeldurr is still in (write "switch Roserade")');
    });
  });

  test(`a squiggle on the line, with a quick fix that turns send into switch (${usage.trim()})`, () => {
    withEditor(vscode => {
      const { LineDiagnostics } = require('../../src/diagnostics');
      const { LineCodeActions } = require('../../src/code-actions');
      const document = documentFor(plan);
      new LineDiagnostics(serviceFor(stateOf(reportFor(usage)))).update(document);
      const list = vscode.collections[0].store.get('file:///plan.line');
      const blocked = list.filter(diagnostic => diagnostic.code === 'blocked');
      assert.equal(blocked.length, 1);
      assert.equal(blocked[0].range.start.line, 4);
      const actions = new LineCodeActions().provideCodeActions(document, null, { diagnostics: blocked });
      assert.deepEqual(actions.map(action => action.title), ['Write "switch Roserade" instead of "send Roserade"']);
      const [{ range, text }] = actions[0].edit.replaced;
      const line = plan.split('\n')[range.start.line];
      assert.equal(line.slice(0, range.start.character) + text + line.slice(range.end.character), 'Conkeldurr 1-213 vs Lanturn full -> switch Roserade   # send her in');
      // fixed by hand in the meantime: nothing to offer
      assert.equal(new LineCodeActions().provideCodeActions(documentFor(plan.replace('-> send', '-> switch')), null, { diagnostics: blocked }).length, 0);
    });
  });
}
