'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const fixtures = path.join(__dirname, '..', 'fixtures');
const scratch = path.join(__dirname, '..', '.tmp', 'treeroot');
const EXTENSION_ID = 'rnb.line-vscode';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (probe, { timeoutMs = 60000, label = 'condition' } = {}) => {
  const startedAt = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - startedAt > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await sleep(100);
  }
};

const lineStartingWith = (document, prefix) => {
  for (let index = 0; index < document.lineCount; index++) if (document.lineAt(index).text.startsWith(prefix)) return index;
  throw new Error(`no line starting with ${prefix}`);
};

/*
 * The same editor flow against a stand-in checkout whose `prove` answers --tree with the schema-derived fixture, so the
 * branch-tree paths are exercised without depending on the checker having them yet.
 */
suite('Line extension: branch tree mode', function () {
  let api;
  let document;

  suiteSetup(async () => {
    fs.rmSync(scratch, { recursive: true, force: true });
    fs.mkdirSync(path.join(scratch, 'tool', 'checker'), { recursive: true });
    fs.mkdirSync(path.join(scratch, 'plan'), { recursive: true });
    const script = `#!/bin/sh
case " $* " in
  *" --tree "*) tr -d '\\n' < "${path.join(fixtures, 'brawly_tree.json')}"; echo;;
  *" --try "*) cat "${path.join(fixtures, 'brawly_try.txt')}";;
  *) cat "${path.join(fixtures, 'brawly_prove.txt')}";;
esac
`;
    fs.writeFileSync(path.join(scratch, 'tool', 'checker', 'prove'), script, { mode: 0o755 });
    fs.copyFileSync(path.join(fixtures, 'brawly.line'), path.join(scratch, 'plan', 'brawly.line'));

    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    api = await extension.activate();
    document = await vscode.workspace.openTextDocument(path.join(scratch, 'plan', 'brawly.line'));
    await vscode.window.showTextDocument(document);
  });

  suiteTeardown(() => {
    fs.rmSync(path.join(__dirname, '..', '.tmp'), { recursive: true, force: true });
  });

  test('the result is the branch tree', async () => {
    const state = await waitFor(() => {
      const current = api.service.state(document.uri.toString());
      return current && current.good && current;
    }, { label: 'the tree result' });
    assert.equal(state.good.mode, 'tree');
    assert.equal(state.good.tree.cases.length, 5);
  });

  test('a lens above each case says what comes next', async () => {
    const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', document.uri);
    const firstCase = lineStartingWith(document, 'Masquerain any vs Kubfu');
    const titles = lenses.filter(lens => lens.range.start.line === firstCase).map(lens => lens.command.title);
    const next = titles.find(title => title.startsWith('next:'));
    assert.ok(next, `a next lens in ${titles.join(' | ')}`);
    assert.match(next, /45\.2% → steer/);
    assert.match(next, /35\.5% → Gust/);
    assert.ok(titles.some(title => /AI: Zen Headbutt 53%/.test(title)), 'AI picks averaged from the tree');
  });

  test('open goals are marked on else steer, one per goal', async () => {
    const elseLine = lineStartingWith(document, 'else steer');
    const marks = await waitFor(() => {
      const found = vscode.languages.getDiagnostics(document.uri).filter(diagnostic => diagnostic.code === 'open-goal');
      return found.length ? found : null;
    }, { label: 'open-goal diagnostics' });
    assert.equal(marks.length, 3);
    assert.ok(marks.every(mark => mark.range.start.line === elseLine && document.getText(mark.range) === 'else steer'));
    assert.equal(marks[0].severity, vscode.DiagnosticSeverity.Warning);
    assert.match(marks[0].message, /70\.0% of fights reach Masquerain 1-42 vs Lopunny full and no case covers it/);
    assert.equal(marks[0].relatedInformation[0].location.range.start.line, lineStartingWith(document, 'Masquerain any vs Kubfu'));
  });

  test('the infoview shows the branches of the case under the cursor and expands a branch', async () => {
    const editor = await vscode.window.showTextDocument(document);
    const line = lineStartingWith(document, 'Masquerain any vs Kubfu');
    editor.selection = new vscode.Selection(line, 0, line, 0);
    await vscode.commands.executeCommand('line.openInfoview');
    const model = await waitFor(() => {
      const built = api.infoview.buildModel();
      return built && built.mode === 'tree' && built.cursorCase === 0 && built;
    }, { label: 'tree infoview model' });
    assert.deepEqual(model.branches.map(node => node.id), ['n1', 'n2']);
    assert.equal(model.branches[0].edges[0].next.expanded, false);

    api.infoview.toggleNode('k2');
    const opened = api.infoview.buildModel();
    assert.equal(opened.branches[0].edges[0].next.expanded, true);
    assert.equal(opened.branches[0].edges[0].next.edges.length, 3);
    api.infoview.toggleNode('k2');
    assert.equal(api.infoview.buildModel().branches[0].edges[0].next.expanded, false);
  });

  test('fill with an option the checker already worked out needs no second run', async () => {
    const result = await vscode.commands.executeCommand('line.fill', { uri: document.uri, index: 0, option: 1 });
    const elseLine = lineStartingWith(document, 'else steer');
    assert.equal(result.text, 'Masquerain 1-42 vs Lopunny -> switch Togedemaru');
    assert.equal(document.lineAt(elseLine - 1).text, 'Masquerain 1-42 vs Lopunny -> switch Togedemaru');
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    await waitFor(() => !document.isDirty, { label: 'revert' });
  });

  test('fill on a goal without ready-made options asks the checker with --try', async () => {
    const result = await vscode.commands.executeCommand('line.fill', { uri: document.uri, index: 1, pick: 'switch Paras' });
    assert.equal(result.text, 'Masquerain fainted vs Kubfu 2-42 -> switch Paras');
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    await waitFor(() => !document.isDirty, { label: 'revert' });
  });
});
