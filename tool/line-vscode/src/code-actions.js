'use strict';

const vscode = require('vscode');
const { isElseLine, stripComment, statements } = require('./core/lines');
const { splitLines } = require('./core/viewmodel');

/*
 * Quick fixes for what the checker reports:
 *   - `else` is not part of the language any more (a spot no case matches is an unplanned steer without it), so an old `else steer` line is
 *     a plan error of kind "else-steer": "Delete this line" removes it.
 *   - `<mon> dead` is not either (kind "dead-state": `<mon> fainted` in an if line is the state now): the word is replaced.
 *   - a case that asks for its own mon fainted (kind "own-fainted": `Octillery vs Carracosta if Octillery fainted -> send Hitmonlee`) is
 *     rewritten as the send-in the checker names: `Octillery fainted vs Carracosta -> send Hitmonlee`.
 *   - an unknown condition the checker has a guess for (kind "unknown-condition": `if Torterra def -1` -> did you mean "me def -1"?): one fix per
 *     guess, replacing the condition.
 *   - a near-miss key in a trust block (kind "trust-key": `end:` -> did you mean "ends:"?): the key is replaced.
 *   - a `-> send X` case that matches a turn where our mon is still in (kind "blocked": `Conkeldurr is still in (write "switch Roserade")`):
 *     that `send` becomes `switch`.
 * Each fix only ever touches what its diagnostic was about, checked against the text as it is now.
 */

/** The range that removes line `line` with its line break (the one before it when it is the last line of the file). */
const wholeLine = (document, line) => {
  if (line < document.lineCount - 1) return new vscode.Range(line, 0, line + 1, 0);
  if (line === 0) return new vscode.Range(0, 0, 0, document.lineAt(0).text.length);
  return new vscode.Range(line - 1, document.lineAt(line - 1).text.length, line, document.lineAt(line).text.length);
};

/**
 * What a send-in rewrite replaces on a line: its code, without the `if` / `then` that may start it (a line with a matchup of its own keeps
 * its place under its case) and without its comment.
 */
const rewritableRange = text => {
  const code = stripComment(text);
  const indent = code.length - code.trimStart().length;
  const keyword = /^(?:if|then)\s+/i.exec(code.slice(indent));
  return { start: indent + (keyword ? keyword[0].length : 0), end: code.trimEnd().length };
};

/** The word `send` of `send <mon>` in the code of a statement (lines `first` to `last`), or null. */
const findSend = (document, first, last, mon) => {
  const name = mon.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (let line = first; line <= last; line += 1) {
    const found = new RegExp(`\\bsend(?=\\s+${name}(?![\\w-]))`, 'i').exec(stripComment(document.lineAt(line).text));
    if (found) return new vscode.Range(line, found.index, line, found.index + 4);
  }
  return null;
};

const fixOf = (title, diagnostic, edit) => {
  const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
  action.diagnostics = [diagnostic];
  action.isPreferred = true;
  action.edit = new vscode.WorkspaceEdit();
  edit(action.edit);
  return action;
};

class LineCodeActions {
  provideCodeActions(document, range, context) {
    const actions = [];
    for (const diagnostic of context.diagnostics) {
      const line = diagnostic.range.start.line;
      // the diagnostic follows the text as it is now, but only ever change what it was about
      if (line >= document.lineCount) continue;
      const text = document.lineAt(line).text;
      if (diagnostic.code === 'else-steer') {
        if (!isElseLine(text)) continue;
        actions.push(fixOf('Delete this line', diagnostic, edit => edit.delete(document.uri, wholeLine(document, line))));
      } else if (diagnostic.code === 'dead-state') {
        if (!/^dead$/i.test(text.slice(diagnostic.range.start.character, diagnostic.range.end.character))) continue;
        const mon = /write "(.+) fainted"/.exec(diagnostic.message || '');
        const title = mon ? `Write "${mon[1]} fainted" instead of "${mon[1]} dead"` : 'Replace "dead" with "fainted"';
        actions.push(fixOf(title, diagnostic, edit => edit.replace(document.uri, diagnostic.range, 'fainted')));
      } else if (diagnostic.code === 'unknown-condition') {
        const match = /^unknown condition "(.*?)": did you mean (.+)\?$/.exec(diagnostic.message || '');
        if (!match || text.slice(diagnostic.range.start.character, diagnostic.range.end.character) !== match[1]) continue;
        const guesses = [...match[2].matchAll(/"([^"]+)"/g)].map(found => found[1]);
        for (const guess of guesses) {
          const action = fixOf(`Write "${guess}"`, diagnostic, edit => edit.replace(document.uri, diagnostic.range, guess));
          // one guess is the fix (Cmd+. applies it at once); two (me or foe) are a choice
          action.isPreferred = guesses.length === 1;
          actions.push(action);
        }
      } else if (diagnostic.code === 'trust-key') {
        const match = /^([A-Za-z]+): a trust block's keys are plan, ends and risk: did you mean "([a-z]+):"\?$/.exec(diagnostic.message || '');
        if (!match || text.slice(diagnostic.range.start.character, diagnostic.range.end.character) !== match[1]) continue;
        actions.push(fixOf(`Write "${match[2]}:"`, diagnostic, edit => edit.replace(document.uri, diagnostic.range, match[2])));
      } else if (diagnostic.code === 'blocked') {
        const wanted = [...new Set([...(diagnostic.message || '').matchAll(/ is still in \(write "switch ([^"]+)"\)/g)].map(found => found[1]))];
        const last = wanted.length ? statements(splitLines(document.getText())).end[line] : line;
        for (const mon of wanted) {
          const at = findSend(document, line, last, mon);
          if (at) actions.push(fixOf(`Write "switch ${mon}" instead of "send ${mon}"`, diagnostic, edit => edit.replace(document.uri, at, 'switch')));
        }
      } else if (diagnostic.code === 'own-fainted') {
        const suggestion = /write a send-in as "(.+)", not with "if .+ fainted"$/.exec(diagnostic.message || '');
        if (!suggestion || !/\bfainted\b/i.test(stripComment(text))) continue;
        // a statement over several lines is rewritten whole: from its first line's code to the end of its last line's code
        const all = splitLines(document.getText());
        const code = rewritableRange(text), last = statements(all).end[line], lastCode = stripComment(document.lineAt(last).text).trimEnd().length;
        actions.push(fixOf(`Write it as a send-in: ${suggestion[1]}`, diagnostic, edit => edit.replace(document.uri, new vscode.Range(line, code.start, last, last === line ? code.end : lastCode), suggestion[1])));
      }
    }
    return actions;
  }
}

module.exports = { LineCodeActions, wholeLine };
