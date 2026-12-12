'use strict';

const vscode = require('vscode');
const { buildCase, tryQuery, insertionPoint } = require('./core/fill');
const { splitLines, buildViewModel } = require('./core/viewmodel');

/*
 * "Fill": at an uncovered situation (a goal / STEER item), list every legal move and switch one turn ahead with its
 * death and KO odds and where it leads, let the user pick one, and insert it as a new case at the end of the main line.
 * The options come from the branch tree when the checker already worked them out for that goal, otherwise from
 * `prove --try "A vs X"`.
 */

const describeOption = option => {
  const death = option.deaths.length ? `death ${option.deaths.map(entry => `${entry.mon} ${entry.share.text}`).join(', ')}` : 'no death';
  const knockouts = option.kos.length ? ` · KO ${option.kos.map(entry => `${entry.mon} ${entry.share.text}`).join(', ')}` : '';
  return `${death}${knockouts}`;
};

const describeNext = option =>
  option.next
    .slice(0, 3)
    .map(entry => `${entry.share.text} → ${entry.text}`)
    .join('   ·   ');

/** A tree goal's ready-made option -> the shape `prove --try` options have. */
const optionFromGoal = option => ({
  label: option.action,
  deaths: option.deaths.map(entry => ({ mon: entry.mon, share: { text: entry.text } })),
  kos: option.ko > 0 ? [{ mon: 'foe', share: { text: option.koText } }] : [],
  next: option.next.map(entry => ({ share: { text: entry.pText }, text: entry.text }))
});

/**
 * @param {{service: import('./service').LineService, schedule: (document: vscode.TextDocument, delayMs: number, reason?: string) => void, expandedFor: (key: string) => Set<string>}} deps
 * @param {{uri?: vscode.Uri, index?: number, option?: number, pick?: string|number}} args
 *   `option` takes the n-th ready-made option of a tree goal; `pick` skips the quick pick (used by tests)
 */
const fillCommand = async ({ service, schedule, expandedFor }, args = {}) => {
  const uri = args.uri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
  if (!uri) return undefined;
  const document = await vscode.workspace.openTextDocument(uri);
  const state = service.state(document.uri.toString());
  if (!state || !state.good) {
    schedule(document, 0, 'explicit');
    vscode.window.showInformationMessage('Line: the checker has not reported on this file yet. Try again in a moment.');
    return undefined;
  }
  const model = buildViewModel({ fileName: '', lines: splitLines(document.getText()), documentVersion: document.version, state, expanded: expandedFor(document.uri.toString()) });
  const item = model.steer[args.index || 0];
  if (!item || !item.canFill) {
    vscode.window.showInformationMessage('Line: nothing uncovered here that can be filled.');
    return undefined;
  }

  let choice;
  if (item.options && item.options.length) {
    const options = item.options.map(optionFromGoal);
    choice = { options, exact: true, title: `${item.situation}, ${item.share} of fights` };
    if (args.option !== undefined) return insertCase({ schedule }, document, item, options[args.option]);
  } else {
    choice = await tryOptionsFor(service, document, item);
    if (!choice) return undefined;
  }

  const option = await chooseOption(choice, args.pick);
  if (!option) return undefined;
  return insertCase({ schedule }, document, choice.itemOverride || item, option);
};

const tryOptionsFor = async (service, document, item) => {
  if (!item.sides) {
    vscode.window.showInformationMessage('Line: the checker has no options for this situation.');
    return null;
  }
  const snapshot = { key: document.uri.toString(), fsPath: document.uri.fsPath, version: document.version, text: document.getText() };
  let outcome;
  try {
    outcome = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Line: trying every option for ${tryQuery(item.sides)}...` },
      () => service.tryOptions(snapshot, item)
    );
  } catch (error) {
    vscode.window.showWarningMessage(`Line: ${error.message}`);
    return null;
  }
  const parsed = outcome.parsed;
  if (!parsed || !parsed.header || !parsed.options.length) {
    const reason = outcome.message || (parsed && parsed.planErrors.length ? parsed.planErrors[0].message : 'the checker found no options there (the file may have changed since the report).');
    vscode.window.showInformationMessage(`Line: ${reason}`);
    return null;
  }
  const header = parsed.header;
  return {
    options: parsed.options,
    ai: parsed.ai,
    exact: outcome.exact,
    title: `${header.situation}, turn ${header.turn}, ${header.share.text} of fights`,
    // the version the checker actually tried may carry different extra state than the item clicked
    itemOverride: !item.stub && header.tags.length && !outcome.exact ? { ...item, tags: header.tags } : null
  };
};

const chooseOption = async (choice, pick) => {
  if (pick !== undefined) return typeof pick === 'number' ? choice.options[pick] : choice.options.find(option => option.label === pick);
  const entries = [];
  if (choice.ai && choice.ai.length) entries.push({ label: `AI here: ${choice.ai.join(', ')}`, kind: vscode.QuickPickItemKind.Separator });
  choice.options.forEach((option, index) => {
    entries.push({
      label: `${index === 0 ? '$(star-full) ' : ''}${option.label}`,
      description: describeOption(option),
      detail: describeNext(option),
      option
    });
  });
  const closest = choice.exact ? '' : '  (closest version of this situation)';
  const chosen = await vscode.window.showQuickPick(entries, {
    title: `Fill: ${choice.title}${closest}`,
    placeHolder: 'Pick the action to insert as a new case (best first: least death, most KO)',
    matchOnDescription: true,
    matchOnDetail: true
  });
  return chosen ? chosen.option : undefined;
};

const insertCase = async ({ schedule }, document, item, option) => {
  if (!option) return undefined;
  const lines = splitLines(document.getText());
  const point = insertionPoint(lines);
  const built = buildCase(item, option.label);
  const position = new vscode.Position(point.line, point.character);
  const edit = new vscode.WorkspaceEdit();
  edit.insert(document.uri, position, `${point.prefix}${built.text}${point.suffix}`);
  await vscode.workspace.applyEdit(edit);

  const insertedLine = point.line + (point.prefix ? 1 : 0);
  const editor = await vscode.window.showTextDocument(document, { preserveFocus: false });
  const range = new vscode.Range(insertedLine, 0, insertedLine, built.text.length);
  editor.selection = new vscode.Selection(range.start, range.end);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  schedule(document, 200, 'explicit');
  if (built.ignored.length) {
    vscode.window.showInformationMessage(`Line: added the case. These parts of the situation have no condition syntax and were left out: ${built.ignored.join(', ')}`);
  }
  return { text: built.text, line: insertedLine };
};

module.exports = { fillCommand, describeOption, describeNext, optionFromGoal };
