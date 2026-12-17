'use strict';

const { speciesId, stripComment } = require('./lines');

/*
 * The "fill" action: a STEER item says "no case covers Masquerain 1-42 vs Lopunny full". `prove --try` lists every
 * legal move and switch there; the option the user picks becomes a new case at the end of the main line:
 *
 *   Masquerain 1-42 vs Lopunny full -> switch Togedemaru
 */

const STATUS_PATTERN = /^(brn|par|psn|tox|slp|frz)$/;
const STAT_PATTERN = /^(atk|def|spa|spd|spe)$/;

/**
 * The checker prints a situation's extra state as tags ("send", "web", "foe spe +4", "Combusken par"). Case
 * conditions can express most of them; "send" is not a condition (it picks `send` over `switch` as the action).
 * @param {string[]} tags
 * @param {{mon: string, foe: string}|null} sides  first mon on each side, to turn "Combusken spe +4" into "foe spe +4"
 * @returns {{conditions: string[], ignored: string[]}}
 */
const tagsToConditions = (tags, sides) => {
  const conditions = [];
  const ignored = [];
  for (const tag of tags) {
    if (tag === 'send') continue;
    if (tag === 'web' || tag === 'rocks' || /^(toxic )?spikes( [23])?$/.test(tag)) {
      conditions.push(tag);
      continue;
    }
    if (tag.startsWith('!!')) {
      ignored.push(tag);
      continue;
    }
    const words = tag.split(' ');
    const last = words[words.length - 1];
    const subject = words.slice(0, -1).join(' ');

    if (words.length === 2 && STATUS_PATTERN.test(last)) {
      conditions.push(tag);
      continue;
    }
    if (words.length >= 3 && STAT_PATTERN.test(words[words.length - 2]) && /^[+-]\d$/.test(last)) {
      // the first mon on each side as me / foe, the others (doubles) by name
      const name = words.slice(0, -2).join(' ');
      conditions.push(`${namedSide(name, sides) || name} ${words[words.length - 2]} ${last}`);
      continue;
    }
    if (STATUS_PATTERN.test(last) && subject) {
      conditions.push(tag);
      continue;
    }
    ignored.push(tag);
  }
  return { conditions, ignored };
};

/**
 * A goal's stub is the case line without its action ("Masquerain 1-42 vs Lopunny -> "). If a stub already ends in the
 * verb of a send-in ("... -> send ") the action must not repeat it.
 */
const joinStub = (stub, action) => {
  const base = stub.replace(/\s*$/, ' ');
  const verb = /\b(send|switch)\s$/.exec(base);
  if (!verb) return `${base}${action}`;
  return `${base.slice(0, verb.index)}${/^(send|switch)\b/.test(action) ? action : `${verb[1]} ${action}`}`;
};

/** "me"/"foe" stay as they are; a mon name becomes me or foe when it is the active mon on that side. */
const namedSide = (name, sides) => {
  if (name === 'me' || name === 'foe') return name;
  if (!sides) return null;
  if (speciesId(name) === speciesId(sides.mon)) return 'me';
  if (speciesId(name) === speciesId(sides.foe)) return 'foe';
  return null;
};

/**
 * @param {{situation: string, stub?: string, tags: string[], sides: {mon: string, foe: string}|null}} situation  steer item or --try header
 *   (a tree goal brings its own `stub`, the case line without its action)
 * @param {string} action  option label from --try: "Quick Attack", "switch Paras", "send Pyroar", "A > B | switch C"
 * @returns {{text: string, ignored: string[]}}
 */
const buildCase = (situation, action) => {
  if (situation.stub) return { text: joinStub(situation.stub, action), ignored: [] };
  const { conditions, ignored } = tagsToConditions(situation.tags || [], situation.sides || null);
  const condition = conditions.length ? ` if ${conditions.join(', ')}` : '';
  return { text: `${situation.situation}${condition} -> ${action}`, ignored };
};

/** "Masquerain 1-42 vs Lopunny full" or "A 0-9 + B full vs X any + Y 5" -> "Masquerain vs Lopunny" for `--try`. */
const tryQuery = sides => {
  if (!sides) return '';
  const names = side => side.map(entry => entry.name).join(' + ');
  return `${names(sides.ours)} vs ${names(sides.foes)}`;
};

/**
 * Where the new case goes: after the last case of the main line (above the first `def` block when there are helpers), or at the end
 * of the file.
 * The returned position is always inside the document; insert `prefix + case + suffix` there.
 * @param {string[]} lines
 * @returns {{line: number, character: number, prefix: string, suffix: string}}
 */
const insertionPoint = lines => {
  // helpers (def blocks) come after the main line: a case written below them would be read as part of the last one
  const defLine = lines.findIndex(line => /^def\b/i.test(stripComment(line)));
  if (defLine >= 0) {
    let lastMain = defLine - 1;
    while (lastMain >= 0 && stripComment(lines[lastMain]).trim() === '') lastMain--;
    if (lastMain >= 0) return { line: lastMain, character: lines[lastMain].length, prefix: '\n', suffix: '' };
    return { line: defLine, character: 0, prefix: '', suffix: '\n' };
  }
  const lastIndex = Math.max(0, lines.length - 1);
  const last = lines[lastIndex] || '';
  if (last === '') return { line: lastIndex, character: 0, prefix: '', suffix: '\n' };
  return { line: lastIndex, character: last.length, prefix: '\n', suffix: '\n' };
};

module.exports = { tagsToConditions, buildCase, tryQuery, insertionPoint };
