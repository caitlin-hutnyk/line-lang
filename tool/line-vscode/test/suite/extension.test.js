'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { parseBox } = require('../../src/core/box');

const repoRoot = process.env.LINE_TEST_REPO || path.resolve(__dirname, '../../../..');
const brawlyDirectory = path.join(repoRoot, 'v2', 'evals', 'planner', 'runs', 'brawly_pair');
/** A frozen copy of the committed plan (inside the checkout, so the real checker runs on it): the live plan gets edited and its line numbers and case count drift. */
const brawlyPath = path.join(__dirname, '..', 'fixtures', 'brawly.line');
const scratchDirectory = path.join(__dirname, '..', '.tmp');
const EXTENSION_ID = 'rnb.line-vscode';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const waitFor = async (probe, { timeoutMs = 120000, label = 'condition' } = {}) => {
  const startedAt = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - startedAt > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await sleep(150);
  }
};

const errorsOf = uri => vscode.languages.getDiagnostics(uri).filter(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error);

const lineIndexStartingWith = (document, prefix) => {
  for (let index = 0; index < document.lineCount; index++) if (document.lineAt(index).text.startsWith(prefix)) return index;
  throw new Error(`no line starting with ${prefix}`);
};

const revertEditor = async document => {
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await waitFor(() => !document.isDirty, { label: 'revert' });
};

suite('Line extension', function () {
  let api;
  let document;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, `${EXTENSION_ID} is loaded in the test host`);
    document = await vscode.workspace.openTextDocument(brawlyPath);
    await vscode.window.showTextDocument(document);
    api = await extension.activate();
    fs.mkdirSync(scratchDirectory, { recursive: true });
  });

  suiteTeardown(() => {
    fs.rmSync(scratchDirectory, { recursive: true, force: true });
  });

  test('a .line file opens as the line language', () => {
    assert.equal(document.languageId, 'line');
  });

  test('the checker reports on the real brawly plan', async () => {
    const state = await waitFor(() => {
      const current = api.service.state(document.uri.toString());
      return current && current.good && current;
    }, { label: 'the first checker report' });
    assert.equal(state.good.report.cases.length, 5);
    assert.equal(state.good.report.planErrors.length, 0);
    assert.ok(state.good.report.steer.length > 0, 'there are uncovered situations');
    assert.equal(errorsOf(document.uri).length, 0, 'the plan has no errors');
  });

  test('code lenses sit above each case and above else steer', async () => {
    const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', document.uri);
    const titles = lenses.map(lens => `${lens.range.start.line}: ${lens.command && lens.command.title}`);
    const firstCase = lineIndexStartingWith(document, 'Masquerain any vs Kubfu');
    const elseLine = lineIndexStartingWith(document, 'else steer');
    const onCase = lenses.filter(lens => lens.range.start.line === firstCase).map(lens => lens.command.title);
    assert.ok(onCase.some(title => /(of fights|turns per fight)/.test(title) && /death/.test(title)), `case lens in ${titles.join(' | ')}`);
    // AI picks per case only appear in sampled reports (doubles, --try), so no AI lens is expected for this singles plan
    const onElse = lenses.filter(lens => lens.range.start.line === elseLine).map(lens => lens.command.title);
    assert.ok(onElse.some(title => /steer .* of fights/.test(title)), 'else steer lens');
    assert.ok(onElse.some(title => /fill the biggest gap/.test(title)), 'fill lens');
  });

  test('the infoview shows the numbers for the case under the cursor', async () => {
    const editor = await vscode.window.showTextDocument(document);
    const line = lineIndexStartingWith(document, 'Togedemaru any vs Combusken any if first turn');
    editor.selection = new vscode.Selection(line, 0, line, 0);
    await vscode.commands.executeCommand('line.openInfoview');
    const model = await waitFor(() => {
      const built = api.infoview.buildModel();
      return built && built.cursorCase >= 0 && built;
    }, { label: 'infoview model at the cursor' });
    assert.equal(api.infoview.isOpen, true);
    assert.equal(model.trainer, 'Leader Brawly');
    assert.equal(model.cases[model.cursorCase].text, 'Togedemaru any vs Combusken any if first turn -> Fake out');
    assert.ok(model.summary.unplannedDeath.endsWith('%'));
    assert.ok(model.steer.length > 0);
  });

  test('a misspelled mon (typed, not saved) gets an inline error on the mon', async () => {
    const line = lineIndexStartingWith(document, 'Masquerain any vs Kubfu');
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(line, 0, line, 'Masquerain'.length), 'Masquerian');
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.equal(document.isDirty, true);

    const [diagnostic] = await waitFor(() => {
      const found = errorsOf(document.uri);
      return found.length ? found : null;
    }, { label: 'the inline error' });
    assert.equal(diagnostic.message, 'Masquerian is not in the party');
    assert.equal(document.getText(diagnostic.range), 'Masquerian');
    assert.equal(diagnostic.range.start.line, line);
    assert.equal(diagnostic.source, 'Line checker');

    const model = api.infoview.buildModel();
    assert.equal(model.problems.length, 1);
    assert.ok(model.cases.length > 0, 'the last good report stays visible while the plan is broken');

    await revertEditor(document);
    await waitFor(() => errorsOf(document.uri).length === 0, { label: 'the error to clear after the fix' });
  });

  test('a misspelled mon on the party line is reported on that line', async () => {
    const line = lineIndexStartingWith(document, 'party:');
    const column = document.lineAt(line).text.indexOf('Paras');
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(line, column, line, column + 'Paras'.length), 'Parass');
    await vscode.workspace.applyEdit(edit);
    const [diagnostic] = await waitFor(() => {
      const found = errorsOf(document.uri);
      return found.length ? found : null;
    }, { label: 'the party error' });
    assert.equal(diagnostic.range.start.line, line);
    assert.equal(document.getText(diagnostic.range), 'Parass');
    await revertEditor(document);
    await waitFor(() => errorsOf(document.uri).length === 0, { label: 'the party error to clear' });
  });

  test('completion: mons, foes, moves and conditions', async () => {
    const file = path.join(scratchDirectory, 'completion.line');
    fs.writeFileSync(
      file,
      [
        'trainer: Leader Brawly',
        'box: tool/checker/plans/brawly2_order_box.txt',
        'party: Masquerain@Oran Berry, Paras, Togedemaru',
        '',
        'Masquerain any vs ',
        'Masquerain any vs Kubfu any if ',
        'Masquerain any vs Kubfu any -> ',
        'Masquerain any vs Kubfu any -> switch ',
        'party: ',
        ''
      ].join('\n')
    );
    const scratch = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(scratch);
    const labelsAt = async (line, character) => {
      const list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', scratch.uri, new vscode.Position(line, character));
      return list.items.map(item => (typeof item.label === 'string' ? item.label : item.label.label));
    };

    const box = parseBox(fs.readFileSync(path.join(brawlyDirectory, 'box.txt'), 'utf8'));
    const masquerainMoves = box.find(mon => mon.species === 'Masquerain').moves;

    const foes = await waitFor(async () => {
      const labels = await labelsAt(4, 'Masquerain any vs '.length);
      return labels.includes('Kubfu') && labels;
    }, { label: 'foe completions (needs ./rnb trainer)' });
    for (const foe of ['Kubfu', 'Lopunny', 'Combusken', 'Hitmontop', 'Poliwhirl', 'Scraggy']) assert.ok(foes.includes(foe), `${foe} offered after vs`);

    const conditions = await labelsAt(5, 'Masquerain any vs Kubfu any if '.length);
    for (const keyword of ['web', 'first turn', 'rocks', 'sun', 'Paras']) assert.ok(conditions.includes(keyword), `${keyword} offered after if`);

    const actions = await labelsAt(6, 'Masquerain any vs Kubfu any -> '.length);
    for (const move of masquerainMoves) assert.ok(actions.includes(move), `${move} offered after ->`);
    assert.ok(actions.includes('switch') && actions.includes('send'));

    const targets = await labelsAt(7, 'Masquerain any vs Kubfu any -> switch '.length);
    assert.ok(targets.includes('Paras') && targets.includes('Togedemaru'));
    assert.ok(!targets.includes('Masquerain'), 'the active mon is not offered as a switch target');

    const boxMons = await labelsAt(8, 'party: '.length);
    for (const mon of box.map(entry => entry.species)) assert.ok(boxMons.includes(mon), `${mon} offered in party:`);
  });

  test('auto party: a box mon typed on our side joins the party line; a foe-side one does not', async () => {
    const file = path.join(scratchDirectory, 'autoparty.line');
    fs.writeFileSync(file, ['trainer: Leader Brawly', 'box: tool/checker/plans/brawly2_order_box.txt', 'party: Masquerain@Oran Berry, Paras', '', ''].join('\n'));
    const scratch = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(scratch);
    const typeAtEnd = text => editor.edit(builder => builder.insert(new vscode.Position(scratch.lineCount - 1, 0), text));

    await typeAtEnd('Paras any vs Linoone-Galar any -> Stun Spore\n');
    await sleep(300);
    assert.equal(scratch.lineAt(2).text, 'party: Masquerain@Oran Berry, Paras', 'a foe-side name is not added');

    await typeAtEnd('Masquerain any vs Kubfu any -> switch Roselia\n');
    await waitFor(() => scratch.lineAt(2).text === 'party: Masquerain@Oran Berry, Paras, Roselia', { timeoutMs: 5000, label: 'Roselia added to the party' });

    const list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', scratch.uri, new vscode.Position(5, 'Masquerain any vs Kubfu any -> switch '.length));
    const chewtle = list.items.find(item => (typeof item.label === 'string' ? item.label : item.label.label) === 'Chewtle');
    assert.ok(chewtle, 'Chewtle (box, not in the party) is offered after switch');
    assert.equal((chewtle.additionalTextEdits || []).length, 1, 'a box mon outside the party carries the party edit');
    assert.equal(chewtle.additionalTextEdits[0].newText, 'party: Masquerain@Oran Berry, Paras, Roselia, Chewtle');
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await vscode.window.showTextDocument(document);
  });

  test('fill: the picked option is inserted above else steer', async () => {
    const before = document.getText();
    const result = await vscode.commands.executeCommand('line.fill', { uri: document.uri, index: 0, pick: 'switch Togedemaru' });
    assert.ok(result, 'fill inserted a case');
    const elseLine = lineIndexStartingWith(document, 'else steer');
    assert.equal(document.lineAt(elseLine - 1).text, 'Masquerain 1-42 vs Lopunny full -> switch Togedemaru');
    assert.equal(result.line, elseLine - 1);
    assert.equal(document.lineCount, before.split('\n').length + 1);

    await waitFor(() => {
      const state = api.service.state(document.uri.toString());
      return state && state.version === document.version && state.report.cases.some(row => row.text === 'Masquerain 1-42 vs Lopunny full -> switch Togedemaru');
    }, { label: 'the checker to pick up the new case' });
    const state = api.service.state(document.uri.toString());
    assert.equal(state.report.planErrors.length, 0, 'the inserted case is valid syntax');
    await revertEditor(document);
  });
});
