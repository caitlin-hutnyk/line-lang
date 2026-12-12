'use strict';

/*
 * Auto-add to the party: a box mon the plan names on our side (left of `vs`, `switch X`, `send X`, `U-turn to X`, the `start:`,
 * `sacks:` and `save:` lines) that is not on the `party:` line yet goes on the end of it, while the party has fewer than 6 mons.
 * Foes are never added: the right side of `vs`, the move targets and the conditions are not read (a foe can share a species with a
 * box mon). A name that ends at the cursor is still being typed ("Grot" -> "Grotle") and waits until the cursor leaves it.
 */

const { toId, stripComment, statements } = require('./lines');

const PARTY_MAX = 6;
const OUR_HEADERS = /^\s*(start|sacks|save)\s*:(.*)$/i;
const PARTY_HEADER = /^(\s*party\s*:)(.*)$/i;

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The pieces of one line that talk about our mons, as [column where the piece starts, its text]. */
const ourSegments = raw => {
  const text = stripComment(raw);
  const header = OUR_HEADERS.exec(text);
  if (header) return [[text.length - header[2].length, header[2]]];
  if (/^\s*(trainer|box|party|turns|live)\s*:/i.test(text) || /^\s*def\s/i.test(text)) return [];
  const segments = [];
  const arrow = text.indexOf('->');
  const match = arrow >= 0 ? text.slice(0, arrow) : text;
  const vs = /\svs\s/i.exec(match);
  // a case: "A full + B 1-40 vs ..."; an `if` / `then` line under a case has only conditions before its arrow
  if (vs && !/^\s*(if|then)\b/i.test(match)) segments.push([0, match.slice(0, vs.index)]);
  if (arrow >= 0) {
    const actions = text.slice(arrow + 2);
    const pattern = /\b(?:switch|send|to)\s+([^|>,]+)/gi;
    let found;
    while ((found = pattern.exec(actions))) segments.push([arrow + 2 + found.index + found[0].length - found[1].length, found[1]]);
  }
  return segments;
};

/** Where `name` stands as a whole word in `text` (column), or -1. */
const wordAt = (text, name) => {
  const found = new RegExp(`(^|[^A-Za-z0-9-])(${escape(name)})(?![A-Za-z0-9-])`, 'i').exec(text);
  return found ? found.index + found[1].length : -1;
};

/** The names on the `party:` line, each without its @item and {mods}. */
const partyEntries = value =>
  value
    .split(/,(?![^{]*\})/)
    .map(entry => entry.replace(/\{[^}]*\}/g, '').split('@')[0].trim())
    .filter(Boolean);

/** The party line: its index, the header ("party:"), its value, the comment after it, and the names on it. */
const readParty = lines => {
  const first = lines.findIndex(line => PARTY_HEADER.test(stripComment(line)));
  if (first < 0) return null;
  // a party over several lines (party: A, B,\n  C): every name counts, and names are added at the end of its last line
  const { text, end } = statements(lines), names = partyEntries(stripComment(text[first]).replace(/^\s*party\s*:/i, ''));
  const index = end[first], raw = lines[index];
  const comment = raw.slice(stripComment(raw).length), code = raw.slice(0, raw.length - comment.length);
  if (index === first) { const [, head, value] = PARTY_HEADER.exec(code); return { index, head, value, comment, names }; }
  const head = /^\s*/.exec(code)[0];
  return { index, head, value: code.slice(head.length), comment, names };
};

/**
 * The party line with `names` added at the end (as many as fit in 6; names already on it are skipped), or null when none is added.
 * @returns {{line: number, text: string, added: string[]}|null}
 */
const appendToParty = (lines, names) => {
  const party = readParty(lines);
  if (!party) return null;
  const have = party.names.map(toId);
  const added = [];
  for (const name of names) {
    if (have.length + added.length >= PARTY_MAX) break;
    if (!have.includes(toId(name)) && !added.some(other => toId(other) === toId(name))) added.push(name);
  }
  if (!added.length) return null;
  const trimmed = party.value.replace(/\s+$/, '');
  const trailing = party.comment ? party.value.slice(trimmed.length) : '';
  const joined = trimmed.trim() ? `${trimmed.replace(/,\s*$/, '')}, ${added.join(', ')}` : ` ${added.join(', ')}`;
  return { line: party.index, text: `${party.head}${joined}${trailing}${party.comment}`, added };
};

/** Box mons that are not on the party line (by nickname or species), while it has room; [] without a party line or with a full one. */
const boxMonsOutsideParty = (lines, boxMons) => {
  const party = readParty(lines);
  if (!party || party.names.length >= PARTY_MAX) return [];
  const have = party.names.map(toId);
  return (boxMons || []).filter(mon => !have.includes(toId(mon.handle)) && !have.includes(toId(mon.species)));
};

/**
 * The edit that adds the box mons the plan uses on our side to the party line, or null (nothing to add, no party line, party full).
 * @param {string[]} lines  the document's lines
 * @param {{species: string, handle: string}[]} boxMons  the plan's box (core/box.js)
 * @param {{cursor?: {line: number, character: number}|null, onlyLines?: Iterable<number>|null}} options
 *   cursor: a name that ends here is still being typed; onlyLines: read only these lines (the ones just edited)
 * @returns {{line: number, text: string, added: string[]}|null}  the party line's index and its new text
 */
const partyAdditions = (lines, boxMons, { cursor = null, onlyLines = null } = {}) => {
  const party = readParty(lines);
  const candidates = boxMonsOutsideParty(lines, boxMons);
  if (!party || !candidates.length) return null;
  const only = onlyLines ? new Set(onlyLines) : null;
  const found = [];
  // read each statement whole (a case may run over several lines), then map its columns back to the line and column they are on
  const { text, start: startOf, end: endOf } = statements(lines), partyFirst = startOf[party.index];
  lines.forEach((line, index) => {
    if (startOf[index] !== index || !text[index] || index === partyFirst) return;
    const last = endOf[index], pieces = [];
    let offset = 0;
    for (let k = index; k <= last; k++) {
      const code = stripComment(lines[k]), lead = code.length - code.trimStart().length, body = code.trim();
      if (!body) continue;
      const at = k === index ? lead : offset;
      pieces.push({ line: k, from: at, column: lead });
      offset = at + body.length + 1;
    }
    if (only && !pieces.some(piece => only.has(piece.line))) return;
    const place = column => { let piece = pieces[0]; for (const next of pieces) if (next.from <= column) piece = next; return { line: piece.line, character: piece.column + (column - piece.from) }; };
    for (const [start, segment] of ourSegments(text[index])) {
      for (const mon of candidates) {
        for (const name of new Set([mon.handle, mon.species])) {
          const column = wordAt(segment, name);
          if (column < 0) continue;
          const where = place(start + column), endAt = place(start + column + name.length);
          if (cursor && cursor.line === endAt.line && cursor.character === endAt.character) continue;
          found.push({ mon, at: where.line * 1e6 + where.character });
        }
      }
    }
  });
  found.sort((left, right) => left.at - right.at);
  return appendToParty(lines, found.map(entry => entry.mon.handle));
};

module.exports = { partyAdditions, appendToParty, boxMonsOutsideParty, ourSegments, PARTY_MAX };
