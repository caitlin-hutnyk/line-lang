'use strict';

/*
 * Small helpers over the text of a .line file, shared by diagnostics, code lenses and completion.
 * They mirror tool/checker/line.js: `#` starts a comment (except on a `live:` line), `###` opens and closes a block comment
 * (maskBlocks; the editor reads every document through it, see viewmodel.js splitLines), the checker trims the
 * rest and collapses nothing, and the report prints each case with its whitespace collapsed.
 */

const HEADER_KEYS = ['trainer', 'box', 'party', 'start', 'sacks', 'save', 'turns', 'edit', 'live'];

/** Everything the checker looks at on this line: the text before a `#` comment (a `live:` line keeps its `#`; on a `trainer:` line `#<digit>` is part of the name: Team Aqua Grunt Museum #1). */
const stripComment = line => (/^\s*live:/i.test(line) ? line : line.replace(/^\s*trainer\s*:/i.test(line) ? /#(?!\d).*/ : /#.*/, ''));

/**
 * Block comments, exactly as tool/checker/line.js maskBlocks reads them: a run of exactly three `#` opens one and the next such run closes it,
 * on the same line or a later one. `#`, `##` and `####` stay line comments, a `###` after a line comment's `#` is part of that comment, a
 * `trainer:` line's `#2` stays in the name and a `live:` line never opens one. The commented text becomes spaces, so every line keeps its
 * length and its number. `open` on the result: the line of a block that is still open at the end (null when none is).
 * @param {string[]} lines
 * @returns {string[] & {open: number|null}}
 */
const maskBlocks = lines => {
  const out = []; let open = null;
  const runAt = (raw, i) => { let e = i; while (raw[e] === '#') e++; return e - i; };
  const triple = (raw, i) => { for (let j = raw.indexOf('#', i); j >= 0; j = raw.indexOf('#', j)) { const n = runAt(raw, j); if (n === 3) return j; j += n; } return -1; };
  lines.forEach((raw, k) => {
    if (open === null && /^\s*live:/i.test(raw)) { out.push(raw); return; }
    const trainer = /^\s*trainer\s*:/i.test(raw); let s = '', i = 0;
    while (i < raw.length) {
      if (open !== null) { const j = triple(raw, i); if (j < 0) { s += ' '.repeat(raw.length - i); break; } s += ' '.repeat(j + 3 - i); i = j + 3; open = null; continue; }
      const h = raw.indexOf('#', i); if (h < 0) { s += raw.slice(i); break; }
      const n = runAt(raw, h);
      if (n === 3) { s += raw.slice(i, h) + '   '; i = h + 3; open = k; continue; }
      if (trainer && n === 1 && /\d/.test(raw[h + 1] || '')) { s += raw.slice(i, h + 1); i = h + 1; continue; }
      s += raw.slice(i); break;
    }
    out.push(s);
  });
  out.open = open;
  return out;
};

/** True when a `###` block comment opens or closes on this line. */
const hasBlockMark = line => /(^|[^#])###(?!#)/.test(String(line));

/** The form the checker prints for a case: comment gone, trimmed, runs of whitespace collapsed to one space. */
const normalizeLine = line => stripComment(line).trim().replace(/\s+/g, ' ');

/** Id form used to compare names the way the checker does: case, spaces and punctuation do not matter. */
const toId = name => String(name).toLowerCase().replace(/[^a-z0-9]/g, '');

/** The moves that switch their user out: only these take `to <mon>` (`-> U-turn to Linoone-Galar`: use it, then send that mon at the prompt it causes). */
const PIVOT_MOVES = new Set(['uturn', 'voltswitch', 'flipturn', 'partingshot', 'teleport', 'batonpass']);

const isPivotMove = name => PIVOT_MOVES.has(toId(name));

/** The checker ignores the form suffix when comparing species (Raticate-Alola = Raticate, Gyarados-Mega = Gyarados). */
const speciesId = name => toId(String(name).replace(/-(Hisui|Alola|Galar|Mega.*)$/, ''));

const headerPattern = key => new RegExp(String.raw`^\s*${key}\s*:`, 'i');

/** 0-based index of the line that starts with `key:`, or -1. */
const findHeaderLine = (lines, key) => lines.findIndex(line => headerPattern(key).test(line));

/** An `else ...` line: `else` is not part of the language any more, so the checker fails the plan on it; the editor offers to delete it. */
const isElseLine = line => /^\s*else\b/i.test(stripComment(line));

const hasContent = line => stripComment(line).trim() !== '';

const firstContentLine = lines => {
  const index = lines.findIndex(hasContent);
  return index < 0 ? 0 : index;
};

/**
 * 0-based line of the last line of the main plan: the last line with content before the first `def` or `trust` block or the end of the file.
 * Where the problems about what no case covers are marked.
 */
const lastMainLine = lines => {
  let end = lines.findIndex(line => /^(def|trust)\b/i.test(stripComment(line)));
  if (end < 0) end = lines.length;
  for (let index = end - 1; index >= 0; index--) if (hasContent(lines[index])) return index;
  return firstContentLine(lines);
};

const lastContentLine = lines => {
  for (let index = lines.length - 1; index >= 0; index--) if (hasContent(lines[index])) return index;
  return 0;
};

/*
 * Statements over several lines, exactly as tool/checker/line.js joinLines reads them: a line indented deeper than the first line of the
 * statement above continues it when that statement is not finished (a case with no `->` yet, or ending in -> | > + , vs if and) or when the
 * line starts with -> | > + , vs and. Headers go on after a trailing or before a leading comma (`live:` before a leading --, `plan:` and `edit:`
 * onto any deeper line); block headers ending in `:` never continue. An `edit:` block's lines are one change each, joined with a comma.
 */
const glue = (statement, next) => (/^edit:/i.test(statement) && !/[:,]$/.test(statement) && !/^,/.test(next) ? ', ' : ' ');
const indentOf = line => line.replace(/\t/g, '    ').length - line.replace(/\t/g, '    ').trimStart().length;
const KEYLINE = /^(trainer|box|party|start|sacks|live|save|turns|edit|plan|ends|risk):/i;
const OPEN_TAIL = /(->|\||>|\+|,|\bvs|\bif|\band)$/i;
const LEAD = /^(->|\||>|\+|,|vs\b|and\b)/i;
const continues = (statement, next) => {
  const key = KEYLINE.exec(statement);
  if (key) {
    const name = key[1].toLowerCase();
    return /,$/.test(statement) || /^,/.test(next) || (name === 'live' && /^--/.test(next)) || name === 'plan' || name === 'edit';
  }
  if (/:$/.test(statement)) return false;
  return !/->/.test(statement) || OPEN_TAIL.test(statement) || LEAD.test(next);
};

/**
 * The statements of a file, one per physical line index: text[i] is the whole statement (comments gone, its first line's indentation kept)
 * on the line it starts on and '' on the lines it continues onto; start[i] / end[i] are the first and last line of the statement line i is in
 * (a blank or comment line is its own).
 */
const statements = lines => {
  const text = [], start = [], end = [];
  let at = -1, indent = 0, statement = '';
  lines.forEach((raw, index) => {
    const code = stripComment(raw).trim();
    start[index] = index; end[index] = index;
    if (!code) { text[index] = ''; return; }
    if (at >= 0 && indentOf(raw) > indent && continues(statement, code)) {
      statement += glue(statement, code) + code;
      text[at] = ' '.repeat(indent) + statement;
      text[index] = '';
      start[index] = at;
      for (let line = at; line <= index; line++) end[line] = index;
      return;
    }
    at = index; indent = indentOf(raw); statement = code; text[index] = ' '.repeat(indent) + code;
  });
  return { text, start, end };
};

/** The document as the checker reads it: each statement whole on its first line, '' on the lines it continues onto. */
const logicalLines = lines => statements(lines).text;

/**
 * The text completion reads at line `index`: the line itself, or, when it continues a statement (or is a blank deeper line under an unfinished
 * one), the statement so far on one line followed by this line. shift = how far this line's characters moved (add it to a column on this line).
 */
const statementPrefix = (lines, index) => {
  const own = lines[index] || '', { text, start } = statements(lines.slice(0, index + 1));
  let first = start[index];
  if (first === index && !stripComment(own).trim()) {
    let above = index - 1;
    while (above >= 0 && !text[above]) above--;
    if (above >= 0 && indentOf(own) > indentOf(lines[above]) && continues(text[above].trim(), 'x')) first = above;
  }
  if (first === index) return { text: own, shift: 0 };
  const joined = lines.slice(first, index).map(line => stripComment(line).trim()).filter(Boolean).reduce((so, line) => (so ? so + glue(so, line) + line : line), '');
  const indent = indentOf(lines[first]), head = ' '.repeat(indent) + joined + glue(joined, stripComment(own).trim() || 'x');
  const ownIndent = indentOf(own);
  return { text: head + own.replace(/\t/g, '    ').slice(ownIndent), shift: head.length - ownIndent };
};

/**
 * Match the report's case rows to the lines they are on now.
 * A row carries the line number the checker saw, but the file may have changed since: lines inserted above shift
 * everything. So match by the normalised case text, preferring the line nearest to the number the checker gave,
 * and use each line once (two identical cases pair up in order).
 * @param {string[]} lines  current document lines
 * @param {{line: number, text: string}[]} cases  rows from the report
 * @returns {number[]} 0-based document line per row, -1 when the case is no longer in the file
 */
const locateCases = (lines, cases) => {
  // (Line is case-insensitive: the checker may print a case in another case than it was written in)
  const byText = new Map();
  logicalLines(lines).forEach((line, index) => {
    const key = normalizeLine(line).toLowerCase();
    if (!key) return;
    if (!byText.has(key)) byText.set(key, []);
    byText.get(key).push(index);
  });
  const used = new Set();
  return cases.map(row => {
    const candidates = (byText.get(String(row.text).toLowerCase()) || []).filter(index => !used.has(index));
    if (!candidates.length) return -1;
    const wanted = row.line - 1;
    const best = candidates.reduce((nearest, index) => (Math.abs(index - wanted) < Math.abs(nearest - wanted) ? index : nearest));
    used.add(best);
    return best;
  });
};

/**
 * Where a line of an older snapshot is now: the same index when the text still matches, otherwise the nearest
 * line with identical text (lines were inserted or removed above it), otherwise -1.
 */
const remapLine = (snapshotLines, currentLines, index, maxDistance = 400) => {
  const text = snapshotLines[index];
  if (text === undefined) return -1;
  if (currentLines[index] === text) return index;
  if (!text.trim()) return -1;
  for (let distance = 1; distance <= maxDistance; distance++) {
    if (currentLines[index - distance] === text) return index - distance;
    if (currentLines[index + distance] === text) return index + distance;
  }
  return -1;
};


/** The mons of one side of a matchup, HP words dropped: "Ampharos 74+ + Togedemaru" -> ["Ampharos", "Togedemaru"]. */
const sideNames = side =>
  side.split(/\s\+\s/).map(part => {
    const match = /^\s*(.+?)(?:\s+(?:full|any|fainted|\d+(?:-\d+)?\+?))?\s*$/i.exec(part);
    return match ? match[1] : part.trim();
  });

/**
 * Block lines (`first turn -> Fake Out` under a `Togedemaru vs Combusken:` header, or a `then` line) have no `vs` of
 * their own: they inherit the matchup of the nearest less-indented line that has one.
 * A step (`then -> ...` with another `then ->` above it at the same indent) follows a switch the step above it made.
 * @returns {string[]} our mon names on that line (HP words dropped), [] when there is none
 */
const inheritedOurNames = (physical, at) => {
  const { text: lines, start } = statements(physical), index = start[at] === undefined ? at : start[at];
  const own = indentOf(lines[index] || physical[index] || '');
  const step = /^\s*then\s*->/i.test(lines[index] || physical[index] || '');
  for (let line = index - 1; line >= 0; line--) {
    const code = stripComment(lines[line]);
    if (!code.trim()) continue;
    const stepSwitch = step && indentOf(code) === own && /^\s*then\s*->\s*(?:switch|send)\s+([^|>]+?)\s*$/i.exec(code);
    if (stepSwitch) return [stepSwitch[1]];
    if (indentOf(code) >= own) continue;
    const vs = /\svs\s/i.exec(code);
    if (!vs) continue;
    // a parent that switches (or sends) a mon in: the line under it is about that mon
    const switched = /->\s*(?:switch|send)\s+([^|>]+?)\s*$/i.exec(code);
    if (switched && !/\s\+\s/.test(code.slice(0, vs.index))) return [switched[1]];
    const left = code.slice(0, vs.index).replace(/^\s*(?:then|if)\b\s*/i, '');
    return sideNames(left);
  }
  return [];
};

/** The helpers a file defines (`def name:` lines, v2 of the language): [{name, line}] with a 0-based line. */
const helpersFromLines = lines => {
  const helpers = [];
  lines.forEach((line, index) => {
    const match = /^\s*def\s+([A-Za-z_][\w-]*)\s*:\s*$/i.exec(stripComment(line));
    if (match) helpers.push({ name: match[1], line: index });
  });
  return helpers;
};

/** Names listed on the `party:` line, without items or {mods}: "A@Oran Berry, B{lvl=3}" -> ["A", "B"]. */
const partyNamesFromLines = lines => {
  const index = findHeaderLine(lines, 'party');
  if (index < 0) return [];
  const value = stripComment(logicalLines(lines)[index]).replace(/^\s*party\s*:/i, '');
  return value
    .split(/,(?![^{]*\})/)
    .map(entry => entry.replace(/\{[^}]*\}/g, '').split('@')[0].trim())
    .filter(Boolean);
};

/**
 * The `save:` lines of the plan, read the way the checker reads them: `save: <party mon> <move> for <foe>, <foe>` (`and` works for a comma).
 * @returns {{mon: string, move: string, foes: string[], line: number}[]}  line: 0-based
 */
const savesFromLines = lines => {
  const party = partyNamesFromLines(lines).sort((left, right) => right.length - left.length);
  const saves = [];
  logicalLines(lines).forEach((line, index) => {
    const match = /^\s*save\s*:\s*(.+?)\s+for\s+(.+)$/i.exec(stripComment(line));
    if (!match) return;
    const written = match[1].trim();
    const known = party.find(name => written.toLowerCase().startsWith(`${name.toLowerCase()} `));
    const mon = known || (/^(\S+)\s/.exec(written) || [])[1];
    if (!mon) return;
    saves.push({ mon, move: written.slice(mon.length).trim(), foes: match[2].split(/,|\s+and\s+/i).map(foe => foe.trim()).filter(Boolean), line: index });
  });
  return saves;
};

/**
 * The `edit:` changes, read the way the checker reads them (tool/checker/line.js applyEdits): one per line in a block under `edit:`, or split
 * by commas, each starting with a party mon (or the name it evolved into): `<mon> lvl: 40`, `<mon> Earthquake > Bulldoze`, `<mon> Iron Head`,
 * `<mon> A / B / C / D`, `<mon> > Krookodile`. Ability, nature and IV changes (`<mon> ivs: 31/0/31/31/31/31`,
 * `<mon> spe iv: 31`) don't touch completion and are left out.
 * @returns {{mon: string, level?: number, learn?: string, over?: string, moves?: string[], species?: string, line: number}[]}  mon: the party name; line: 0-based
 */
const editsFromLines = lines => {
  const party = partyNamesFromLines(lines);
  const edits = [], alias = [];
  logicalLines(lines).forEach((line, index) => {
    const match = /^\s*edit\s*:\s*(.*)$/i.exec(stripComment(line));
    if (!match) return;
    for (const piece of match[1].split(',').map(part => part.trim()).filter(Boolean)) {
      const names = [...party.map(name => [name, name]), ...alias].sort((left, right) => right[0].length - left[0].length);
      const hit = names.find(([name]) => piece.toLowerCase().startsWith(`${name.toLowerCase()} `) || piece.toLowerCase().startsWith(`${name.toLowerCase()}>`));
      if (!hit) continue;
      const [written, mon] = hit;
      const rest = piece.slice(written.length).trim();
      let found;
      if ((found = /^(?:lvl|level)\s*:?\s*(\d+)$/i.exec(rest))) edits.push({ mon, level: +found[1], line: index });
      else if (/^(?:ability|nature|ivs?|(?:hp|atk|def|spa|spd|spe)\s+ivs?)\b/i.test(rest)) continue;
      else if ((found = /^>\s*(.+)$/.exec(rest))) { edits.push({ mon, species: found[1].trim(), line: index }); alias.push([found[1].trim(), mon]); }
      else if ((found = /^(.+?)\s*>\s*(.+)$/.exec(rest))) edits.push({ mon, learn: found[1].trim(), over: found[2].trim(), line: index });
      else if (rest.includes('/')) edits.push({ mon, moves: rest.split('/').map(move => move.trim()).filter(Boolean), line: index });
      else if (rest) edits.push({ mon, learn: rest, line: index });
    }
  });
  return edits;
};

/** The box mons as this plan's `edit:` lines leave them (levels and moves), for completion: copies, the box itself is untouched. */
const applyEditsToBox = (boxMons, lines) => {
  const edits = editsFromLines(lines);
  if (!edits.length) return boxMons;
  const id = text => String(text).toLowerCase().replace(/[^a-z0-9]/g, '');
  return boxMons.map(mon => {
    const mine = edits.filter(edit => id(edit.mon) === id(mon.handle) || id(edit.mon) === id(mon.species));
    if (!mine.length) return mon;
    const next = { ...mon, moves: [...(mon.moves || [])] };
    for (const edit of mine) {
      if (edit.level) next.level = edit.level;
      if (edit.species) next.species = edit.species;
      if (edit.moves) next.moves = edit.moves.slice();
      if (edit.learn && edit.over) next.moves = next.moves.map(move => (id(move) === id(edit.over) ? edit.learn : move));
      else if (edit.learn && next.moves.length < 4) next.moves.push(edit.learn);
    }
    return next;
  });
};

/** The trainer named on the `trainer:` line, or ''. */
const trainerFromLines = lines => headerValue(lines, 'trainer');

/** Every `trainer:` line in order: [{name, line}] (0-based). Two or more make a gauntlet: one party through all the fights. */
const trainersFromLines = lines =>
  logicalLines(lines).flatMap((line, index) => {
    const text = stripComment(line);
    return headerPattern('trainer').test(text) ? [{ name: text.replace(headerPattern('trainer'), '').trim(), line: index }] : [];
  });

/** The trainer of the fight that `line` is in: the nearest `trainer:` line above it (the first one for the lines above them all), or ''. */
const trainerAt = (lines, line) => {
  const fights = trainersFromLines(lines);
  const above = fights.filter(fight => fight.line <= line);
  return (above.length ? above[above.length - 1] : fights[0] || { name: '' }).name;
};

/** The box path named on the `box:` line, or ''. */
const boxPathFromLines = lines => headerValue(lines, 'box');

const headerValue = (lines, key) => {
  const index = findHeaderLine(lines, key);
  if (index < 0) return '';
  return stripComment(logicalLines(lines)[index]).replace(headerPattern(key), '').trim();
};

module.exports = {
  sideNames,
  HEADER_KEYS,
  editsFromLines,
  applyEditsToBox,
  statements,
  logicalLines,
  continues,
  statementPrefix,
  stripComment,
  maskBlocks,
  hasBlockMark,
  normalizeLine,
  toId,
  speciesId,
  findHeaderLine,
  isElseLine,
  isPivotMove,
  lastMainLine,
  hasContent,
  firstContentLine,
  lastContentLine,
  locateCases,
  remapLine,
  inheritedOurNames,
  helpersFromLines,
  partyNamesFromLines,
  savesFromLines,
  trainerFromLines,
  trainersFromLines,
  trainerAt,
  boxPathFromLines
};
