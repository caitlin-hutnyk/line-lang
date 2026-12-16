'use strict';

const { stripComment, statements } = require('./lines');

/*
 * "Move line 19 above line 17": the fix for a case that matches a spot but cannot act is usually to put the case that fits
 * above it. This works out that edit, and says no whenever the move could change more than the order of cases:
 *
 *   - both lines are cases (or both are if / then lines) at the same indentation, in the same block
 *   - the case to move has nothing indented under it (its if lines, a block) that would have to move with it
 *   - a case in between for the same mons would stop running (the case that moves up matches first and hides it), so it goes along:
 *     her line 19, `Paras vs Combusken`, goes above line 17 together with line 18, `Paras vs Combusken if Combusken slp`, which
 *     it would otherwise hide. The block that moves is the lines from the first such case down to the case to move, and it moves
 *     only when everything in it is a plain case for the same mons (anything else would change when it runs too).
 *   - the case it jumps over is not hidden either (a case for the same mons, with no narrower condition)
 *   - only full cases (with a `vs`) are moved, because a line of a matchup block or an if line takes its matchup from its neighbours
 *
 * Pure: lines in, a replacement of the lines from the target down to the moved case out. A statement over several lines moves whole.
 */

const indentOf = line => {
  const expanded = line.replace(/\t/g, '    ');
  return expanded.length - expanded.trimStart().length;
};

const codeOf = line => stripComment(line).trim();

const HEADER_OR_BLOCK = /^(?:trainer|box|party|start|sacks|save|turns|edit|live|def)\b/i;

/**
 * The mons of a full case, without HP and conditions: "Paras vs Combusken if Combusken slp -> x" -> {ours: 'paras', foes: 'combusken'}.
 * "fainted" stays (a fainted Paras is another spot than Paras in), the HP words and ranges go (they may overlap, so: when in doubt, the same).
 * null for a line with no `vs` (a line of a matchup block, an if line without a matchup of its own).
 */
const matchupOf = line => {
  const head = codeOf(line).replace(/^(?:if|then)\s+/i, '').split('->')[0];
  const halves = head.split(/\s+vs\s+/i);
  if (halves.length !== 2) return null;
  const names = side =>
    side
      .replace(/\s+if\s+.*$/i, '')
      .split(/\s+\+\s+/)
      .map(part => part.trim().replace(/\s+(?:full|any|\d+(?:-\d+)?\+?)$/i, '').toLowerCase())
      .sort()
      .join('+');
  return { ours: names(halves[0]), foes: names(halves[1]) };
};

/** "luvdisc lv80" -> "luvdisc": the plain name takes in each of a trainer's several Luvdisc. */
const untagged = names => names.split('+').map(name => name.replace(/(?:[\s-]+lvl?\d+|-\d+)$/i, '')).join('+');

/** Would a case with matchup `moved`, put above a case with matchup `other`, match everything `other` matches? (when in doubt, yes) */
const mayHide = (moved, other) => (moved.ours === other.ours || moved.ours === 'any') && (moved.foes === other.foes || moved.foes === 'any' || moved.foes === untagged(other.foes));

const sameMatchup = (one, other) => one.ours === other.ours && one.foes === other.foes;

/** 'case' for a case line (including a line of a matchup block), 'if' for an if / then line under a case, null for anything else. */
const kindOf = line => {
  const code = codeOf(line);
  if (!code || HEADER_OR_BLOCK.test(code) || !code.includes('->')) return null;
  return /^(?:if|then)\b/i.test(code) ? 'if' : 'case';
};

/**
 * Put the case on `from` directly above the case on `to`, with the cases in between for the same mons that it would otherwise hide.
 * @param {string[]} lines  the document's lines
 * @param {number} from  0-based line of the case to move (below `to`)
 * @param {number} to  0-based line of the case it goes above
 * @returns {{ok: true, startLine: number, endLine: number, firstLine: number, lines: string[]} | {ok: false, reason: string}}
 *   startLine..endLine: the lines the result replaces (`to` through `from`); lines: what they become;
 *   firstLine: the first line that moves (`from` itself unless cases for the same mons go along)
 */
const moveCaseAbove = (physical, from, to) => {
  const no = reason => ({ ok: false, reason });
  // statements over several lines move whole: read each statement on its first line ('' on the lines it continues onto)
  const { text: lines, end } = statements(physical || []);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= lines.length || to >= lines.length) return no('a line is not in the file');
  if (from <= to) return no('the case to move is not below the other one');
  const kind = kindOf(lines[from]);
  if (!kind) return no(`line ${from + 1} is not a case`);
  if (kindOf(lines[to]) !== kind) return no(`line ${to + 1} is not the same kind of line`);
  const indent = indentOf(lines[from]);
  if (indentOf(lines[to]) !== indent) return no('they are not at the same indentation');
  for (let line = to + 1; line < from; line++) {
    const code = codeOf(lines[line]);
    if (!code) continue;
    if (indent > 0 && indentOf(lines[line]) < indent) return no('they are not in the same block');
  }
  for (let line = end[from] + 1; line < lines.length; line++) {
    if (!codeOf(lines[line])) continue;
    if (indentOf(lines[line]) > indent) return no(`line ${from + 1} has lines under it that would have to move with it`);
    break;
  }
  const moved = matchupOf(lines[from]);
  if (!moved) return no(`line ${from + 1} has no matchup of its own, so what it would hide is not clear`);

  // the first case in between that the moved case would hide: it, and everything down to the moved case, goes along
  let first = from;
  for (let line = to + 1; line < from; line++) {
    const other = matchupOf(lines[line]);
    if (other && mayHide(moved, other)) {
      first = line;
      break;
    }
  }
  for (let line = first; line < from; line++) {
    if (!codeOf(lines[line])) continue;
    const mine = matchupOf(lines[line]);
    if (kindOf(lines[line]) !== kind || indentOf(lines[line]) !== indent) return no(`line ${line + 1} sits between them and is not a plain case, so it would have to move too`);
    if (!mine || !sameMatchup(mine, moved)) return no(`line ${line + 1} sits between them and is for other mons, so it would have to move too`);
  }

  // what it jumps over must still run: only the case it goes above can be hidden now (the ones in between come along)
  const other = matchupOf(lines[to]);
  if (other && mayHide(moved, other)) return no(`line ${to + 1} is another case for the same mons: it would stop running`);
  return { ok: true, startLine: to, endLine: end[from], firstLine: first, lines: [...physical.slice(first, end[from] + 1), ...physical.slice(to, first)] };
};

module.exports = { moveCaseAbove, kindOf, matchupOf };
