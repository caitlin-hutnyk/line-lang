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

const STAT_WORDS = { atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe', accuracy: 'Acc', evasion: 'Eva' };
const STAGE = /^(.+?) ((?:atk|def|spa|spd|spe|accuracy|evasion) [+-]\d+|[+-]\d+ all stats)$/;
/** Under this share of the spot's fights an effect is told in the tooltip only. */
const MIN_EFFECT = 5;

/**
 * The same chips with one entry per mon: ["Eelektross atk +1", "Eelektross def +2", "no Synthesis left"] ->
 * [{who: "Eelektross", parts: ["Atk +1", "Def +2"], title: ""}, {who: "", parts: ["no Synthesis left"], title: ""}].
 * An effect only some of the fights have says its share ("reflect 1 turn left (73%)"); a rare one is in `title`, with the full wording.
 * @param {string[]} chips  what foldTags returned
 * @param {{foe?: string, me?: string}} names
 */
const groupChips = (chips, names = {}) => {
  const groups = [];
  const known = [names.foe, names.me, 'foe', 'me'].filter(Boolean);
  for (const chip of chips) {
    const stage = STAGE.exec(chip);
    const name = stage ? stage[1] : known.find(entry => chip.startsWith(`${entry} `)) || '';
    const who = name === 'foe' ? 'Foe' : name === 'me' ? 'Us' : name;
    let text = name ? chip.slice(name.length + 1) : chip;
    text = text.replace(/^(\w+)(?= [+-]\d+$)/, word => STAT_WORDS[word] || word);
    const some = / \((<?[\d.]+)% of these\)$/.exec(text);
    let group = who ? groups.find(entry => entry.who === who) : null;
    if (!group) groups.push((group = { who, parts: [], title: '' }));
    if (some) {
      group.title += `${group.title ? ', ' : ''}${text}`;
      if (!(Number(some[1]) >= MIN_EFFECT)) continue;
      text = text.replace(' of these)', ')');
    }
    group.parts.push(who ? text[0].toUpperCase() + text.slice(1) : text);
  }
  return groups.filter(group => group.parts.length);
};

module.exports = { foldTags, groupChips };
