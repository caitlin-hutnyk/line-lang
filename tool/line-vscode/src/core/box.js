'use strict';

/*
 * The box file is a Showdown export, one mon per blank-line separated block:
 *
 *   Grotle (M) @ Oran Berry            <- "Nickname (Species) (M) @ Item"; nickname, gender and item are optional
 *   Ability: Shell Armor
 *   Level: 21
 *   Jolly Nature
 *   IVs: 31 HP / 31 Atk ...
 *   - Bite                              <- the moves
 */

/** @returns {{species: string, nickname: string, handle: string, item: string, level: number|null, moves: string[]}[]} */
const parseBox = text => {
  const mons = [];
  for (const block of String(text).replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    if (!lines.length || lines[0].startsWith('-')) continue;

    let header = lines[0];
    let item = '';
    const at = header.indexOf(' @ ');
    if (at >= 0) {
      item = header.slice(at + 3).trim();
      header = header.slice(0, at);
    }
    header = header.replace(/\s*\((?:M|F)\)\s*$/, '').trim();
    const nicknamed = /^(.+?)\s+\((.+)\)$/.exec(header);
    const nickname = nicknamed ? nicknamed[1] : '';
    const species = nicknamed ? nicknamed[2] : header;
    if (!species) continue;

    const levelLine = lines.find(line => /^Level:\s*\d+/.test(line));
    const moves = lines.filter(line => line.startsWith('- ')).map(line => line.slice(2).trim());
    mons.push({
      species,
      nickname,
      handle: nickname || species,
      item,
      level: levelLine ? Number(levelLine.replace(/\D/g, '')) : null,
      moves
    });
  }
  return mons;
};

module.exports = { parseBox };
