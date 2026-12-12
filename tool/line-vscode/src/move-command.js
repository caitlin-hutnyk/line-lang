'use strict';

const vscode = require('vscode');
const { splitLines } = require('./core/viewmodel');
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
  const result = moveCaseAbove(splitLines(document.getText()), from, to);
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
