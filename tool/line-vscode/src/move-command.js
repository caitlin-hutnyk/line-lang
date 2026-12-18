'use strict';

const vscode = require('vscode');
const { splitLines } = require('./core/viewmodel');
const { hasBlockMark } = require('./core/lines');
const { moveCaseAbove } = require('./core/move');

/**
 * "Move line 19 above line 17": the fix for a case that matches a spot but cannot act. Works on the text as it is now (the lines
 * the panel sent may be stale), and says no when the move could change more than the order of cases (core/move.js).
 * One edit, so one undo.
 * @param {vscode.Uri} uri
 * @param {number} from  0-based line of the case to move
 * @param {number} to  0-based line of the case it goes above
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
const moveCase = async (uri, from, to) => {
  const document = await vscode.workspace.openTextDocument(uri);
  const raw = String(document.getText()).split(/\r?\n/);
  let result = moveCaseAbove(splitLines(document.getText()), from, to);
  // the move works on the text with block comments blanked out; the lines it writes are the real ones, and a ### block comment that opens or
  // closes in the lines it reorders could end up around other cases, so it is not moved then
  if (result.ok && raw.slice(result.startLine, result.endLine + 1).some(hasBlockMark)) result = { ok: false, reason: 'a ### block comment opens or closes between them' };
  if (result.ok) result.lines = [...raw.slice(result.firstLine, result.endLine + 1), ...raw.slice(result.startLine, result.firstLine)];
  if (!result.ok) {
    await vscode.window.showWarningMessage(`Line: not moved, ${result.reason}.`);
    return { ok: false, reason: result.reason };
  }
  const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(result.startLine, 0, result.endLine, document.lineAt(result.endLine).text.length), result.lines.join(eol));
  const applied = await vscode.workspace.applyEdit(edit);
  return { ok: applied, reason: applied ? undefined : 'the editor refused the edit' };
};

module.exports = { moveCase };
