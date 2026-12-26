'use strict';

const path = require('node:path');
const vscode = require('vscode');
const { completionContext, completionItems, Kind, ItemKind } = require('./core/completion');
const { tagOf } = require('./core/trainer');
const { partyNamesFromLines, trainersFromLines, trainerAt, boxPathFromLines, inheritedOurNames, helpersFromLines, savesFromLines, statementPrefix, applyEditsToBox } = require('./core/lines');
const { splitLines } = require('./core/viewmodel');
const { maskBlocks } = require('./core/lines');
const { appendToParty, boxMonsOutsideParty } = require('./core/party');

const kindOf = {
  [ItemKind.Mon]: vscode.CompletionItemKind.Class,
  [ItemKind.Move]: vscode.CompletionItemKind.Function,
  [ItemKind.Keyword]: vscode.CompletionItemKind.Keyword,
  [ItemKind.Condition]: vscode.CompletionItemKind.EnumMember,
  [ItemKind.Event]: vscode.CompletionItemKind.Event,
  [ItemKind.Helper]: vscode.CompletionItemKind.Function,
  [ItemKind.File]: vscode.CompletionItemKind.File,
  [ItemKind.Value]: vscode.CompletionItemKind.Value
};

/** Mons and moves from the plan's box, foes from the trainer, and the keywords of the language. */
class LineCompletion {
  /**
   * @param {import('./service').LineService} service
   * @param {import('./data').EditorData} data
   */
  constructor(service, data) {
    this.service = service;
    this.data = data;
  }

  /** Warm the caches that need `./rnb` so the first completion does not wait for it. */
  prefetch(document) {
    const root = this.service.rootFor(document.uri.fsPath);
    if (!root) return;
    // every fight of a gauntlet (several trainer: lines)
    for (const fight of trainersFromLines(splitLines(document.getText()))) if (fight.name) this.data.foes(root, fight.name);
  }

  async provideCompletionItems(document, position) {
    const root = this.service.rootFor(document.uri.fsPath);
    const lines = splitLines(document.getText());
    // nothing to complete inside a ### block comment
    if (maskBlocks([...lines.slice(0, position.line).map((_, k) => document.lineAt(k).text), document.lineAt(position.line).text.slice(0, position.character)]).open !== null) return [];
    // a line that continues a statement (Line statements can run over several lines) is completed as the whole statement so far
    const { text: lineText, shift } = statementPrefix(lines, position.line);
    // the box as this plan's edit: lines leave it (a level-up, a taught move), so moves complete the way the checker will play them
    const boxMons = root ? applyEditsToBox(this.data.boxMons(root, boxPathFromLines(lines), path.dirname(document.uri.fsPath)), lines) : [];
    // the foes of the fight the cursor is in (a gauntlet has a trainer: line per fight)
    const foes = root ? await this.data.foes(root, trainerAt(lines, position.line)) : [];
    const foeMoves = root ? this.data.foeMoves(root, trainerAt(lines, position.line)) : {};
    const data = { boxMons, foes, foeMoves, partyNames: partyNamesFromLines(lines), inheritedOur: inheritedOurNames(lines, position.line), helpers: helpersFromLines(lines), saves: savesFromLines(lines) };
    data.tag = tagOf(trainerAt(lines, position.line));
    data.outsideParty = boxMonsOutsideParty(lines, boxMons);

    const context = completionContext(lineText, position.character + shift, data);
    if (context.kind === Kind.None) return [];
    if (root && context.kind === Kind.TrainerName) data.trainers = await this.data.findTrainers(root, context.partial);
    if (root && context.kind === Kind.BoxPath) data.boxFiles = this.data.boxFiles(root, path.dirname(document.uri.fsPath));
    if (root && context.kind === Kind.Item) data.items = this.data.items(root);

    const own = (lines[position.line] || '').length - (lines[position.line] || '').trimStart().length;
    const range = new vscode.Range(position.line, Math.min(position.character, Math.max(shift ? own : 0, context.start - shift)), position.line, position.character);
    const items = completionItems(context, data).map((entry, index) => {
      const item = new vscode.CompletionItem(entry.label, kindOf[entry.kind] || vscode.CompletionItemKind.Text);
      item.range = range;
      item.insertText = entry.snippet ? new vscode.SnippetString(entry.insertText) : entry.insertText || entry.label;
      if (entry.detail) item.detail = entry.detail;
      if (entry.documentation) item.documentation = new vscode.MarkdownString(entry.documentation);
      if (entry.filterText) item.filterText = entry.filterText;
      item.sortText = String(index).padStart(4, '0');
      if (entry.addsToParty) {
        const party = appendToParty(lines, [entry.addsToParty]);
        if (party && document.lineAt(party.line).text === lines[party.line]) item.additionalTextEdits = [vscode.TextEdit.replace(new vscode.Range(party.line, 0, party.line, lines[party.line].length), party.text)];
      }
      if (entry.retrigger) item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest' };
      return item;
    });
    return new vscode.CompletionList(items, false);
  }
}

module.exports = { LineCompletion };
