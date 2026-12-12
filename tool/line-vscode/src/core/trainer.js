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
    mons.push({ index: Number(match[1]), species: match[2].trim(), level: Number(match[3]), item: (match[4] || '').trim() });
  }
  return { name: header[1], kind: header[2], mons };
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

module.exports = { parseTrainer, parseFind };
