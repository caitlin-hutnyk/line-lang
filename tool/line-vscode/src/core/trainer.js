'use strict';

/*
 * Parsers for `./rnb trainer "<name>"` and `./rnb find <text>`.
 *
 *   == Leader Brawly ==  [Dewford Gym] [Boss]  -> SINGLE
 *   #0 Kubfu Lv20 @Iapapa Berry [Jolly|Inner Focus]
 *
 *   77  Leader Brawly  -- Dewford Gym Boss  (Kubfu, Lopunny, Combusken, Hitmontop, Poliwhirl, Scraggy)
 */

/** @returns {{name: string, kind: string, mons: {index: number, species: string, level: number, item: string}[]}|null} */
const parseTrainer = text => {
  const header = /^== (.+?) ==.*-> (\w+)/m.exec(text);
  if (!header) return null;
  const mons = [];
  for (const match of String(text).matchAll(/^#(\d+) (.+?) Lv(\d+)(?: @([^\[\n]*?))?\s*(?:\[|$)/gm)) {
    mons.push({ index: Number(match[1]), species: match[2].trim(), level: Number(match[3]), item: (match[4] || '').trim(), moves: [] });
  }
  // "    moves (doc order): Draco Meteor [5pp], Dragon Rush [10pp]  -- first move PP-maxed: 8pp": one such line per mon, in order
  [...String(text).matchAll(/^\s+moves \(doc order\):\s*(.*?)(?:\s+--.*)?$/gm)].forEach((match, position) => {
    if (mons[position]) mons[position].moves = match[1].split(',').map(move => move.replace(/\[.*$/, '').trim()).filter(Boolean);
  });
  return { name: header[1], kind: header[2], mons };
};

/**
 * The names a plan can use for a trainer's mons, as the checker names them (tool/checker/line.js foeNames): the species, or, when the trainer
 * has several of one, "Luvdisc Lv70", "Luvdisc Lv80" (by level when the levels differ) or "Dratini-1", "Dratini-2", then the plain name
 * (any of them).
 * @param {{species: string, level: number}[]} mons
 * @returns {string[]}
 */
const foeNamesOf = mons => {
  const plain = mon => mon.species.replace(/-Mega(?:-[XY])?$/i, '');
  const groupOf = mon => mons.filter(other => plain(other) === plain(mon));
  const several = mons.filter(mon => groupOf(mon).length > 1);
  const named = mons.map(mon => {
    const group = groupOf(mon);
    if (group.length < 2) return mon.species;
    return new Set(group.map(other => other.level)).size === group.length ? `${plain(mon)} Lv${mon.level}` : `${plain(mon)}-${group.indexOf(mon) + 1}`;
  });
  return [...new Set([...named, ...several.map(plain)])];
};

/** Name (every one foeNamesOf gives) -> that mon's moves; a plain name of several mons has the moves of all of them. */
const foeMovesOf = mons => {
  const names = foeNamesOf(mons);
  const moves = {};
  mons.forEach((mon, position) => {
    for (const name of new Set([names[position], mon.species.replace(/-Mega(?:-[XY])?$/i, '')])) if (names.includes(name)) moves[name] = [...new Set([...(moves[name] || []), ...(mon.moves || [])])];
  });
  return moves;
};

/** @returns {{id: number, name: string, note: string, mons: string[]}[]} */
const parseFind = text => {
  const found = [];
  for (const row of String(text).split('\n')) {
    const match = /^\s*(\d+)\s+(.+?)\s+--\s+(.*?)(?:\s+\(([^()]*)\))?\s*$/.exec(row);
    if (!match) continue;
    found.push({
      id: Number(match[1]),
      name: match[2].trim(),
      note: match[3].trim(),
      mons: match[4] ? match[4].split(',').map(mon => mon.trim()).filter(Boolean) : []
    });
  }
  return found;
};

/** Tag battles: an NPC partner has our second slot. The partner and their mons, as tool/checker/line.js TAGS has them (party.test.js checks that they agree). */
const TAGS = [
  { at: /archie.*pyre/, partner: 'Chelle', mons: ['Delcatty', 'Rhyperior', 'Venusaur'] },
  { at: /(maxie|tabitha).*space/, partner: 'Steven', mons: ['Dialga', 'Metagross', 'Steelix'] }
];
const tagOf = trainerName => TAGS.find(tag => tag.at.test(String(trainerName || '').toLowerCase().replace(/[^a-z0-9]/g, ''))) || null;

module.exports = { tagOf, foeNamesOf, foeMovesOf, parseTrainer, parseFind };
