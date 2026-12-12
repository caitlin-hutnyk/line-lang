'use strict';

const { stripComment, findHeaderLine, firstContentLine, toId } = require('./lines');

/*
 * Turn the checker's PLAN ERROR / WARNING messages into editor ranges.
 * The checker names a line ("line 13: Masquerian is not in the party"), a header ("start: X is not in the party"),
 * or only the problem ("Masquerian not in box"). We find the line, then narrow to the word it complains about.
 */

const isWordChar = char => /[A-Za-z0-9_]/.test(char || '');

/** First case-insensitive occurrence of `token` in `text` that is not in the middle of a longer word. */
const findToken = (text, token) => {
  if (!token) return -1;
  const haystack = text.toLowerCase();
  const needle = token.toLowerCase();
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return -1;
    const before = text[at - 1];
    const after = text[at + needle.length];
    if (!isWordChar(before) && !isWordChar(after)) return at;
    from = at + 1;
  }
};

/** Range of one comma-separated entry whose name (before @ or {) matches `token` after normalising. Used for party lines. */
const findPartyEntry = (text, token) => {
  const colon = text.indexOf(':');
  let offset = colon + 1;
  for (const entry of text.slice(offset).split(/,(?![^{]*\})/)) {
    const name = entry.replace(/\{[^}]*\}/g, '').split('@')[0].trim();
    if (toId(name) === toId(token)) {
      const start = offset + entry.indexOf(name);
      return { start, end: start + name.length };
    }
    offset += entry.length + 1;
  }
  return null;
};

/** The code part of a line: from its first non-blank character to the end of the text before any `#` comment. */
const codeRange = text => {
  const code = stripComment(text);
  const start = code.length - code.trimStart().length;
  return { start, end: Math.max(start, code.trimEnd().length) };
};

/** The part of a `key: value` line after the colon. */
const valueRange = text => {
  const code = codeRange(text);
  const colon = text.indexOf(':');
  if (colon < 0 || colon >= code.end) return code;
  const start = colon + 1 + (text.slice(colon + 1).length - text.slice(colon + 1).trimStart().length);
  return { start: Math.min(start, code.end), end: code.end };
};

const narrow = (text, error) => {
  const code = codeRange(text);
  const codeText = text.slice(0, code.end);
  if (error.token) {
    const at = findToken(codeText, error.token);
    if (at >= 0) return { start: at, end: at + error.token.length };
    if (error.key === 'party' || error.key === 'start' || error.key === 'sacks') {
      const entry = findPartyEntry(codeText, error.token);
      if (entry) return entry;
    }
  }
  if (error.key && error.line === null) return valueRange(text);
  return code;
};

/**
 * @param {ReturnType<import('./report').parseReport>} report
 * @param {string[]} lines  document lines
 * @returns {{line: number, start: number, end: number, severity: 'error'|'warning', message: string, code: string}[]}
 */
const locateProblems = (report, lines) => {
  const problems = [];
  const lastLine = Math.max(0, lines.length - 1);

  for (const error of report.planErrors) {
    let line = -1;
    if (error.line !== null) line = Math.min(error.line - 1, lastLine);
    else if (error.key) line = findHeaderLine(lines, error.key);
    if (line < 0) line = firstContentLine(lines);
    const range = narrow(lines[line] || '', error);
    problems.push({ line, ...range, severity: 'error', message: error.message, code: error.kind, ...(error.suggestion ? { suggestion: error.suggestion } : {}), ...(error.mon ? { mon: error.mon } : {}) });
  }

  for (const warning of report.warnings) {
    if (warning.line) {
      // a warning about a line of the plan (a case that never runs): the code of that line, and the line that matters for it
      const line = Math.min(warning.line - 1, lastLine);
      const by = warning.by ? Math.min(warning.by - 1, lastLine) : null;
      problems.push({ line, ...codeRange(lines[line] || ''), severity: 'warning', message: warning.message, code: warning.kind, by, hint: warning.hint || '', move: warning.move || null, foes: warning.foes || null });
      continue;
    }
    // an item that is not owned is on the party line; a warning that names no line and no item goes on the first line of the plan
    let line = warning.kind === 'unowned-item' ? findHeaderLine(lines, 'party') : -1;
    if (line < 0) line = firstContentLine(lines);
    const text = lines[line] || '';
    const entry = warning.mon ? findPartyEntry(stripComment(text), warning.mon) : null;
    let range = null;
    if (warning.item) {
      const from = entry ? entry.start : 0;
      const at = findToken(text.slice(from), warning.item);
      if (at >= 0) range = { start: from + at, end: from + at + warning.item.length };
    }
    problems.push({ line, ...(range || entry || codeRange(text)), severity: 'warning', message: warning.message, code: warning.kind });
  }
  return problems;
};

module.exports = { locateProblems, findToken };
