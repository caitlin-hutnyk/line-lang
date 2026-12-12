'use strict';

const vscode = require('vscode');
const { LineService, RunReason } = require('./service');
const { EditorData } = require('./data');
const { LineDiagnostics } = require('./diagnostics');
const { LineCodeLenses } = require('./codelens');
const { LineCodeActions } = require('./code-actions');
const { LineCompletion } = require('./completion');
const { AutoParty } = require('./auto-party');
const { LineStatus } = require('./status');
const { Infoview } = require('./infoview');
const { fillCommand } = require('./fill-command');
const { moveCase } = require('./move-command');
const { serviceSettings, flag } = require('./settings');

const LANGUAGE = 'line';

const isLineDocument = document => Boolean(document) && document.languageId === LANGUAGE && document.uri.scheme === 'file';

/** A function that takes the snapshot when called, so a debounced run checks the text as it is then. */
const snapshotOf = document => () => ({
  key: document.uri.toString(),
  fsPath: document.uri.fsPath,
  version: document.version,
  text: document.getText()
});

const documentFor = async argument => {
  const uri = argument instanceof vscode.Uri ? argument : argument && argument.uri;
  if (uri) return vscode.workspace.openTextDocument(uri);
  const editor = vscode.window.activeTextEditor;
  return editor && isLineDocument(editor.document) ? editor.document : undefined;
};

function activate(context) {
  const output = vscode.window.createOutputChannel('Line');
  const service = new LineService({
    log: message => output.appendLine(`${new Date().toLocaleTimeString()}  ${message}`),
    getSettings: serviceSettings
  });
  const data = new EditorData();
  const diagnostics = new LineDiagnostics(service);
  const lenses = new LineCodeLenses(service);
  const status = new LineStatus(service);
  const infoview = new Infoview({ extensionUri: context.extensionUri, service });
  const completion = new LineCompletion(service, data);
  const autoParty = new AutoParty(service, data, flag);

  const schedule = (document, delayMs, reason) => service.schedule(snapshotOf(document), { delayMs, reason });
  const runNow = (document, args) => service.run(snapshotOf(document)(), { args, priority: 5, reason: RunReason.Explicit });

  // the status bar only needs refreshing after the typing settles, not on every keystroke
  let statusTimer;
  const refreshStatusSoon = () => {
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => status.update(vscode.window.activeTextEditor), 150);
  };

  const onServiceChange = key => {
    const document = vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === key);
    if (document) diagnostics.update(document);
    lenses.refresh();
    status.update(vscode.window.activeTextEditor);
    if (infoview.documentUri === key) infoview.scheduleRefresh(30);
  };
  service.on('change', onServiceChange);

  const showInfoviewFor = editor => {
    if (!editor || !isLineDocument(editor.document)) return;
    infoview.setDocument(editor.document, editor.selection.active.line);
    if (flag('infoview.autoOpen', true) && !infoview.isOpen && !infoview.dismissed) infoview.show({ preserveFocus: true });
  };

  const register = (command, handler) => context.subscriptions.push(vscode.commands.registerCommand(command, handler));

  register('line.openInfoview', argument => {
    const editor = vscode.window.activeTextEditor;
    if (editor && isLineDocument(editor.document)) infoview.setDocument(editor.document, editor.selection.active.line);
    else if (argument instanceof vscode.Uri) vscode.workspace.openTextDocument(argument).then(document => infoview.setDocument(document, -1));
    infoview.show({ preserveFocus: false });
  });
  register('line.check', async argument => {
    const document = await documentFor(argument);
    return document ? runNow(document) : undefined;
  });
  register('line.checkFinal', async argument => {
    const document = await documentFor(argument);
    return document ? runNow(document, [...serviceSettings().args.filter(flagName => flagName !== '--final'), '--final']) : undefined;
  });
  const fillDependencies = { service, schedule, expandedFor: key => infoview.expandedFor(key) };
  register('line.fill', argument => fillCommand(fillDependencies, argument instanceof vscode.Uri ? { uri: argument } : argument));
  register('line.revealCase', async (uri, index) => {
    infoview.show({ preserveFocus: true });
    const model = infoview.buildModel();
    const entry = model && model.cases[index];
    const editor = vscode.window.visibleTextEditors.find(candidate => candidate.document.uri.toString() === String(uri));
    if (!entry || entry.line === null || !editor) return;
    const position = new vscode.Position(entry.line, 0);
    editor.selection = new vscode.Selection(position, position);
  });
  register('line.moveCase', (uri, from, to) => moveCase(uri, from, to));
  register('line.showOutput', () => output.show(true));

  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider(LANGUAGE, lenses),
    vscode.languages.registerCodeActionsProvider(LANGUAGE, new LineCodeActions(), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.languages.registerCompletionItemProvider(LANGUAGE, completion, ' ', ',', '>', '|', ':', '@'),
    vscode.workspace.onDidOpenTextDocument(document => {
      if (!isLineDocument(document)) return;
      completion.prefetch(document);
      schedule(document, 150, RunReason.Open);
    }),
    vscode.workspace.onDidChangeTextDocument(event => {
      const document = event.document;
      if (!isLineDocument(document) || !event.contentChanges.length) return;
      autoParty.onChange(event);
      if (flag('check.onType', true)) schedule(document, undefined, RunReason.Typing);
      if (infoview.documentUri === document.uri.toString()) infoview.scheduleRefresh();
      refreshStatusSoon();
    }),
    vscode.workspace.onDidSaveTextDocument(document => {
      if (isLineDocument(document) && flag('check.onSave', true)) schedule(document, 0, RunReason.Save);
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      if (!isLineDocument(document)) return;
      service.forget(document.uri.toString());
      diagnostics.clear(document.uri);
    }),
    vscode.window.onDidChangeActiveTextEditor(editor => {
      // the file in front gets its branch tree first (an editor that is not a Line file, or the panel, leaves the last one in front)
      if (editor && isLineDocument(editor.document)) service.setFocus(editor.document.uri.toString());
      status.update(editor);
      showInfoviewFor(editor);
    }),
    vscode.window.onDidChangeTextEditorSelection(event => {
      if (isLineDocument(event.textEditor.document)) autoParty.onSelection(event);
      if (isLineDocument(event.textEditor.document) && event.textEditor === vscode.window.activeTextEditor) {
        infoview.setDocument(event.textEditor.document, event.selections[0].active.line);
      }
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('line')) lenses.refresh();
    }),
    output,
    diagnostics,
    status,
    infoview,
    { dispose: () => service.off('change', onServiceChange) },
    { dispose: () => clearTimeout(statusTimer) },
    { dispose: () => service.dispose() }
  );

  if (vscode.window.activeTextEditor && isLineDocument(vscode.window.activeTextEditor.document)) service.setFocus(vscode.window.activeTextEditor.document.uri.toString());
  for (const document of vscode.workspace.textDocuments) {
    if (!isLineDocument(document)) continue;
    completion.prefetch(document);
    schedule(document, 150, RunReason.Open);
  }
  showInfoviewFor(vscode.window.activeTextEditor);
  status.update(vscode.window.activeTextEditor);

  return { service, infoview, diagnostics, lenses, completion, data, status, schedule, runNow };
}

function deactivate() {}

module.exports = { activate, deactivate };
