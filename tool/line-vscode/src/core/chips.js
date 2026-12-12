'use strict';

/*
 * The chips of an open situation's header are its tags: the extra state the situation has ("Carracosta atk +1", "par", "send"). The checker
 * prints a boost of every stat as five tags, which says nothing five times over; this says it once.
 */

const MAIN_STATS = ['atk', 'def', 'spa', 'spd', 'spe'];
const STAT_TAG = /^(.+?) (atk|def|spa|spd|spe) ([+-]\d+)$/;

/**
 * "Carracosta atk +1, Carracosta def +1, Carracosta spa +1, Carracosta spd +1, Carracosta spe +1, par" -> ["Carracosta +1 all stats", "par"].
 * The prefix of a tag is a mon's name, or `foe` / `me` in the tree's wording, which are told as the mon of that side.
 * @param {string[]} tags
 * @param {{foe?: string, me?: string}} names  who `foe` and `me` are
 */
const foldTags = (tags, names = {}) => {
  const stats = new Map();
  for (const tag of tags) {
    const match = STAT_TAG.exec(tag);
    if (match) stats.set(`${match[1]}|${match[3]}`, new Set([...(stats.get(`${match[1]}|${match[3]}`) || []), match[2]]));
  }
  const whole = new Set([...stats.entries()].filter(([, set]) => MAIN_STATS.every(stat => set.has(stat))).map(([key]) => key));
  const said = new Set();
  const chips = [];
  for (const tag of tags) {
    const match = STAT_TAG.exec(tag);
    if (!match || !whole.has(`${match[1]}|${match[3]}`)) {
      // "foe accuracy -1" is told with the mon it is about
      const sided = /^(foe|me) (.+)$/.exec(tag);
      const who = sided ? (sided[1] === 'foe' ? names.foe : names.me) : '';
      chips.push(who ? `${who} ${sided[2]}` : tag);
      continue;
    }
    const key = `${match[1]}|${match[3]}`;
    if (said.has(key)) continue;
    said.add(key);
    let who = match[1];
    if (who === 'foe') who = names.foe || 'Foe';
    else if (who === 'me') who = names.me || 'Us';
    chips.push(`${who} ${match[3]} all stats`);
  }
  return chips;
};

module.exports = { foldTags };
