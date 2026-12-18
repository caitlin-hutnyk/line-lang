'use strict';

const path = require('node:path');
const vscode = require('vscode');
const { partyEdits } = require('./core/party');
const { boxPathFromLines } = require('./core/lines');
const { splitLines } = require('./core/viewmodel');

/**
 * Typing a box mon on our side of a case (or `switch X`, `send X`, `U-turn to X`, `start:` / `sacks:` / `save:`) that is not in the party
 * adds it to the end of the `party:` line while the party has fewer than 6 (setting line.party.autoAdd). Only the lines just edited are
 * read, so a mon taken off the party line by hand is not put back; an edit of the party line itself, undo and redo add nothing. A name
 * that ends at the cursor waits until the cursor leaves it (it may still be growing: "Grot" -> "Grotle").
 * `<move> mega` gives that mon its mega stone on the party line the same way; it takes the place of another item only as `mega` is typed.
 */
class AutoParty {
  /**
   * @param {{rootFor: (file: string) => string|null}} service
   * @param {{boxMons: (root: string, boxPath: string) => object[]}} data
   * @param {(name: string, fallback: boolean) => boolean} flag
   */
  constructor(service, data, flag) {
    this.service = service;
    this.data = data;
    this.flag = flag;
    /** document uri -> lines edited since the cursor last left them */
    this.pending = new Map();
    this.applying = false;
  }

  onChange(event) {
    const document = event.document;
    const key = document.uri.toString();
    if (this.applying || !this.flag('party.autoAdd', true)) return;
    const reason = event.reason;
    if (reason === vscode.TextDocumentChangeReason.Undo || reason === vscode.TextDocumentChangeReason.Redo) {
      this.pending.delete(key);
      return;
    }
    const lines = splitLines(document.getText());
    const partyLine = lines.findIndex(line => /^\s*party\s*:/i.test(line));
    const edited = new Set(this.pending.get(key) || []);
    const typed = [];
    for (const change of event.contentChanges) {
      const first = change.range.start.line;
      const last = first + (change.text.match(/\n/g) || []).length;
      if (partyLine >= first && partyLine <= last) {
        this.pending.delete(key);
        return;
      }
      for (let line = first; line <= last; line++) edited.add(line);
      const tail = change.text.slice(change.text.lastIndexOf('\n') + 1).length;
      typed.push({ line: last, character: last === first ? change.range.start.character + tail : tail });
    }
    this.pending.set(key, edited);
    this.tryAdd(document, lines, typed);
  }

  onSelection(event) {
    const document = event.textEditor.document;
    const key = document.uri.toString();
    const edited = this.pending.get(key);
    if (!edited || !edited.size || !this.flag('party.autoAdd', true)) return;
    if (edited.has(event.selections[0].active.line)) return;
    this.tryAdd(document, splitLines(document.getText()));
    this.pending.delete(key);
  }

  async tryAdd(document, lines, typed = []) {
    const key = document.uri.toString();
    const root = this.service.rootFor(document.uri.fsPath);
    if (!root) return;
    const boxMons = this.data.boxMons(root, boxPathFromLines(lines), document && document.uri ? path.dirname(document.uri.fsPath) : undefined);
    const editor = vscode.window.visibleTextEditors.find(candidate => candidate.document === document);
    const cursor = editor ? { line: editor.selection.active.line, character: editor.selection.active.character } : null;
    const result = partyEdits(lines, boxMons, { cursor, onlyLines: this.pending.get(key) || [], typed });
    const said = [
      ...(result.added.length ? [`added ${result.added.join(', ')} to the party`] : []),
      ...result.given.map(({ mon, item, was }) => `gave ${mon} ${item}${was ? ` in place of ${was}` : ''}`),
      ...result.unclear.map(({ mon, stones }) => `${mon} needs ${stones.join(' or ')} to mega evolve: pick one on the party line`)
    ];
    if (said.length) vscode.window.setStatusBarMessage(`Line: ${said.join('; ')}`, 4000);
    if (!result.edits.length) return;
    // the edits are built from the text with block comments blanked out: a line whose real text differs (a ### block on it) is left alone
    const raw = String(document.getText()).split(/\r?\n/);
    if (result.edits.some(({ line }) => raw[line] !== lines[line])) return;
    const edit = new vscode.WorkspaceEdit();
    for (const { line, text } of result.edits) edit.replace(document.uri, new vscode.Range(line, 0, line, lines[line].length), text);
    this.applying = true;
    try {
      await vscode.workspace.applyEdit(edit);
    } finally {
      this.applying = false;
    }
  }
}

module.exports = { AutoParty };
