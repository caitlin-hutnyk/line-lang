'use strict';

/*
 * One turn of a path through the branch tree, in words a player reads.
 *
 * The checker words an outcome for itself, in one line of short pieces (tool/checker/tree.js, sayBeats):
 *
 *   Kubfu Mega Punch 17-21; Masquerain Oran Berry +10; Masquerain Gust 32-38; Kubfu faints; Lopunny comes in
 *
 * and, next to it, what the AI could pick at that point (`node.ai`) and the causes it knows (`edge.events`: "Spark paralysis (30%)",
 * "Brawly sends Lopunny"). This turns them into one line per thing that happened, in the order it happened:
 *
 *   Kubfu: Mega Punch (50%; Zen Headbutt 47%, Sucker Punch 3%), 17-21
 *   Masquerain eats its Oran Berry, +10 HP
 *   Masquerain: Gust, 32-38
 *   Kubfu faints. Brawly sends Lopunny.
 *
 * Every line is a list of parts ({text, tone}) so the panel can colour a faint without parsing words again. A piece of the checker's
 * wording this does not know is kept as it is (a sentence of its own), so a checker that words something new never loses it.
 *
 * Pure functions over the tree of `prove --tree --json` (schema line-tree/1).
 */

const STAT_WORDS = { atk: 'Atk', def: 'Def', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Speed', accuracy: 'Accuracy', evasion: 'Evasion' };
const MAIN_STATS = ['atk', 'def', 'spa', 'spd', 'spe'];
const STATUS_WORDS = { par: 'paralyzed', brn: 'burned', psn: 'poisoned', tox: 'badly poisoned', slp: 'asleep', frz: 'frozen' };
const CURE_WORDS = { par: 'paralysis', brn: 'its burn', psn: 'poison', tox: 'poison', frz: 'freezing', slp: 'sleep' };
const CHIP_CAUSES = { psn: 'poison', tox: 'poison', brn: 'its burn' };
/** The status a secondary effect of a move ("Spark paralysis (30%)") is told with, in the checker's wording of the status. */
const EFFECT_KINDS = { paralysis: 'par', flinch: 'flinch', freeze: 'frz', burn: 'brn', poison: 'psn', sleep: 'slp' };

/** Weather as the game words it starting and ending (tool/checker/tree.js says "rain starts (Drizzle)", "rain ends"). */
const WEATHER_START = { rain: 'It starts to rain', sun: 'The sunlight turns harsh', sandstorm: 'A sandstorm kicks up', hail: 'It starts to hail', snow: 'It starts to snow' };
const WEATHER_END = { rain: 'The rain stops', sun: 'The sunlight fades', sandstorm: 'The sandstorm subsides', hail: 'The hail stops', snow: 'The snow stops', 'the weather': 'The weather clears' };
/** A volatile effect starting or ending on a mon ("Decidueye Encore starts"): the game's words where they are short, else "<mon>: <effect> starts". */
const STARTS = { Substitute: 'puts up a substitute', Encore: 'must repeat its move (Encore)', Taunt: 'is taunted', Yawn: 'grows drowsy', 'Leech Seed': 'is seeded', Torment: 'is tormented', Attract: 'falls in love' };
const ENDS = { Substitute: "'s substitute fades" };
const HAPPENS = ['is confused', 'snaps out of confusion', 'protects itself', 'endures the hit', 'moves first (Quick Claw)', 'mega evolves'];

const signed = number => (number > 0 ? `+${number}` : String(number));

/** "Atk -2", "+1 all stats", "Atk +1, Def +1": the given (stat, stage) pairs, as the stages are after the change. */
const stagesText = pairs => {
  const byStat = new Map(pairs);
  const main = MAIN_STATS.map(stat => byStat.get(stat));
  const words = pairs.filter(([stat]) => !MAIN_STATS.includes(stat)).map(([stat, stage]) => `${STAT_WORDS[stat] || stat} ${signed(stage)}`);
  if (main.every(stage => stage !== undefined) && main.every(stage => stage === main[0])) return [`${signed(main[0])} all stats`, ...words].join(', ');
  return pairs.map(([stat, stage]) => `${STAT_WORDS[stat] || stat} ${signed(stage)}`).join(', ');
};

/** The HP of a side as the header says it: nothing when full, "fainted", "39-45 HP". */
const hpWords = (range, max) => {
  if (!Array.isArray(range)) return '';
  const [low, high] = range;
  if (high <= 0) return 'fainted';
  if (low === high && low === max) return '';
  return `${low === high ? low : `${low}-${high}`} HP`;
};

/** One side of the matchup: the mon, its HP when it is not full, and its status and stat stages ("paralyzed, Atk -1"). */
const sideOf = (tree, side) => {
  if (!side) return { name: '', hp: '', extras: '' };
  const stages = Object.entries(side.boosts || {}).filter(([, stage]) => stage);
  const extras = [side.status ? STATUS_WORDS[side.status] || side.status : '', stages.length ? stagesText(stages) : ''].filter(Boolean).join(', ');
  return { name: side.name, hp: hpWords(side.hp, side.max || (tree.maxhp && tree.maxhp[side.mon]) || 0), extras };
};

const percentWords = fraction => {
  const percent = 100 * fraction;
  if (percent >= 10) return `${Math.round(percent)}%`;
  if (percent >= 0.1) return `${+percent.toFixed(1)}%`;
  return '<0.1%';
};

/** The chance of this outcome at this point, when it is below 99%: the number the panel shows at the end of the turn. */
const chanceOf = (node, edge) => {
  if (!(node.p > 0)) return null;
  const fraction = edge.p / node.p;
  return fraction < 0.99 ? { value: fraction, text: percentWords(fraction) } : null;
};

/** "84%; Psycho Cut 16%": how likely the foe's pick was, and what else it could have been; null when the pick was certain (or is not known). */
const oddsOf = (move, picks) => {
  const chosen = picks.find(pick => pick.move === move);
  // (a pick of 97% or more is as good as certain: its odds say nothing)
  if (!chosen || chosen.p >= 0.97) return null;
  const share = value => (value < 0.01 ? '<1%' : `${Math.round(100 * value)}%`);
  const others = picks
    .filter(pick => pick.move !== move && pick.p >= 0.01)
    .sort((left, right) => right.p - left.p)
    .slice(0, 3);
  return `${share(chosen.p)}${others.length ? `; ${others.map(pick => `${pick.move} ${share(pick.p)}`).join(', ')}` : ''}`;
};

/** The secondary effects the edge's events name ("Spark paralysis (30%)", "Effect Spore sleep"), by effect, in the order they come. */
const effectCauses = events => {
  const causes = new Map();
  for (const event of events || []) {
    const match = /^(.+?) (paralysis|flinch|freeze|burn|poison|sleep)(?: \((\d+(?:\.\d+)?)%\))?$/.exec(String(event));
    if (!match) continue;
    const kind = EFFECT_KINDS[match[2]];
    causes.set(kind, [...(causes.get(kind) || []), `${match[1]}${match[3] ? `, ${match[3]}%` : ''}`]);
  }
  return causes;
};

const MOVE_TAIL = new RegExp(
  String.raw`^(.+?)(?:\s+(misses|fails)|\s+(\d+(?:-\d+)?(?:\s+crit)?(?:,\s*\d+(?:-\d+)?(?:\s+crit)?)*(?:\s+x\d+)?))?(?:\s+\(([^()]*)\))?(?:\s+\[([^\]]*)\])?$`
);
const EFFECT_ITEM = /^(?:(.+?) )?(atk|def|spa|spd|spe|accuracy|evasion) ([+-]\d+)$/;

/**
 * The same turn as the panel lays it out, a row per thing a mon did: {kind, who, ...} in the order they happened.
 *   move    {who, move, damage, crit, failure, odds, changes}: a hit told apart from its move ("takes 236 damage" after a Brick Break) is its damage
 *   switch  {who, sent}: you bring it in (sent: after a faint)
 *   faint   {who, ours, next}: next is who comes in for it
 *   asides  {notes: [{who, text}]}: the small things between two rows, together
 *   event   {who, text}: anything else, in words
 */
const rowsOf = (events, isOurs) => {
  const rows = [];
  const lastOf = kind => rows.filter(row => row.kind === kind).pop();
  for (const event of events) {
    const text = event.parts[0].text;
    const last = rows[rows.length - 1];
    if (event.kind === 'move') {
      const { who, move, damage, crit, failure, odds, changes } = event;
      rows.push({ kind: 'move', who, move, damage, crit, failure, odds, changes });
    } else if (event.kind === 'aside') {
      const notes = last && last.kind === 'asides' ? last.notes : [];
      if (!notes.length) rows.push({ kind: 'asides', notes });
      const before = notes[notes.length - 1];
      if (before && event.who && before.who === event.who) before.text += `, ${event.note}`;
      else notes.push({ who: event.who || '', text: event.note });
    } else if (event.kind === 'faint') rows.push({ kind: 'faint', who: event.who, ours: isOurs(event.who), next: '' });
    else if (event.kind === 'send') {
      // the send-in belongs to the faint, also when a burn or Leftovers came in between
      const faint = last && last.kind === 'asides' ? rows[rows.length - 2] : last;
      if (faint && faint.kind === 'faint' && !faint.next && faint.ours === isOurs(event.who)) faint.next = event.who;
      else rows.push(isOurs(event.who) ? { kind: 'switch', who: event.who, sent: /^You send /.test(text) } : { kind: 'event', who: event.who, text: 'comes in' });
    } else if (event.kind === 'damage') {
      const move = lastOf('move');
      if (move && move.who !== event.who && !move.damage && !move.failure) move.damage = event.amount;
      else rows.push({ kind: 'event', who: event.who, text: `takes ${event.amount} damage` });
    } else {
      const own = event.subject && text.startsWith(event.subject) ? /^(?::)? (.+?)\.?$/.exec(text.slice(event.subject.length)) : null;
      rows.push(own ? { kind: 'event', who: event.subject, text: own[1] } : { kind: 'event', who: '', text });
    }
  }
  return rows;
};

/**
 * The turn: both sides as the header says them, one entry per thing that happened (`events`: lists of {text, tone}), and how likely this
 * outcome is at this point.
 * @param {object} tree  the tree JSON (names, ours, maxhp, trainer)
 * @param {object} node  the decision point the turn starts at
 * @param {object} edge  the outcome the path takes from it
 */
const describeTurn = (tree, node, edge) => {
  const names = tree.names || [];
  const ours = new Set(names.slice(0, tree.ours || 0));
  const longestFirst = [...names].sort((left, right) => right.length - left.length);
  const picks = Array.isArray(node.ai) ? node.ai : [];
  const causes = effectCauses(edge.events);
  let trainer = '';
  for (const event of edge.events || []) {
    const match = /^(.+) sends .+$/.exec(String(event));
    if (match) trainer = match[1];
  }
  if (!trainer) trainer = String(tree.trainer || '').replace(/^(?:Gym )?Leader\s+/i, '').trim() || 'The trainer';
  // a numbered trainer has no name of its own ("Team Aqua Grunt Aqua Hideout #2" is "#2" to the checker)
  if (/#?\d+$/.test(trainer)) trainer = /\bGrunt\b/i.test(`${trainer} ${tree.trainer || ''}`) ? 'The grunt' : 'The trainer';

  // the stat stages as they are during the turn, so that "Baby-Doll Eyes (Solrock atk -1)" can say where Solrock's Attack ends up
  const stages = new Map();
  for (const side of [node.me, node.foe]) {
    if (side) for (const [stat, stage] of Object.entries(side.boosts || {})) stages.set(`${side.name}|${stat}`, stage);
  }
  const raise = (name, stat, delta) => {
    const next = (stages.get(`${name}|${stat}`) || 0) + delta;
    stages.set(`${name}|${stat}`, next);
    return next;
  };

  /** The effects of a move or a stand-alone stat change as words: "Solrock Atk -2" (a named mon) or "Speed +1" (the mover itself). */
  const effectWords = (mover, list) => {
    const groups = new Map();
    for (const item of list) {
      const match = EFFECT_ITEM.exec(item.trim());
      if (!match) return null;
      const who = match[1] || mover;
      const stage = raise(who, match[2], Number(match[3]));
      groups.set(who, [...(groups.get(who) || []), [match[2], stage]]);
    }
    return [...groups.entries()].map(([who, pairs]) => `${who === mover ? '' : `${who} `}${stagesText(pairs)}`).join(', ');
  };

  const events = [];
  let subject = ''; // the mon the piece being told is about
  const say = (text, tone = '', extra = {}) => events.push({ subject, ...extra, kind: extra.kind || 'text', who: extra.who || null, parts: [{ text, ...(tone ? { tone } : {}) }] });
  /** Something small that goes with the moves (a burn, recoil, a berry, a stat drop): `note` is how the panel's one line of them says it. */
  const aside = (who, note, text) => say(text, '', { kind: 'aside', who, note });
  const because = kind => {
    const list = causes.get(kind);
    return list && list.length ? ` (${list.shift()})` : '';
  };

  let hung = null; // who hung on in the segment just before
  for (const segment of String(edge.text || '').split(';').map(part => part.trim()).filter(Boolean)) {
    const lead = longestFirst.find(name => segment.startsWith(`${name} `));
    if (!lead) {
      subject = '';
      // side conditions, weather and field (no mon leads them): "our Tailwind ends", "their Spikes cleared (Rapid Spin)", "rain starts (Drizzle)"
      let found;
      if ((found = /^(our|their) (.+?) (ends|cleared)(?: \((.+)\))?$/.exec(segment))) {
        const owner = found[1] === 'our' ? 'Your' : `${trainer}'s`;
        aside(null, `${found[1] === 'our' ? 'your' : 'their'} ${found[2]} ${found[3] === 'ends' ? 'ends' : 'cleared'}`, found[3] === 'ends' ? `${owner} ${found[2]} ends.` : `${owner} ${found[2]} ${/s$/.test(found[2]) ? 'are' : 'is'} cleared${found[4] ? ` (${found[4]})` : ''}.`);
        continue;
      }
      if ((found = /^(.+?) (starts|ends)(?: \((.+)\))?$/.exec(segment)) && (WEATHER_START[found[1]] || WEATHER_END[found[1]] || /^(heavy rain|harsh sun|strong winds)$/.test(found[1]))) {
        const words = found[2] === 'ends' ? WEATHER_END[found[1]] || `The ${found[1]} ends` : WEATHER_START[found[1]] || `The ${found[1]} starts`;
        say(`${words}${found[3] ? ` (${found[3]})` : ''}.`);
        continue;
      }
      say(/^miss$/.test(segment) ? 'It misses.' : `${segment.charAt(0).toUpperCase()}${segment.slice(1)}${/[.!?]$/.test(segment) ? '' : '.'}`);
      continue;
    }
    const who = lead;
    subject = who;
    const rest = segment.slice(lead.length).trim();
    const hungBefore = hung;
    hung = null;
    let match;
    if (rest === 'comes in') {
      const previous = events[events.length - 1];
      if (ours.has(who)) {
        const afterFaint = Boolean(previous) && previous.kind === 'faint' && ours.has(previous.who);
        say(afterFaint || node.forced ? `You send ${who}.` : `You switch to ${who}.`, '', { kind: 'send', who });
      } else say(`${trainer} sends ${who}.`, '', { kind: 'send', who });
    } else if (rest === 'faints') say(`${who} faints.`, 'faint', { kind: 'faint', who });
    else if (rest === 'flinches') say(`${who} flinches${because('flinch')}.`);
    else if (rest === 'is asleep') say(`${who} is asleep.`);
    else if (rest === 'is fully paralyzed') say(`${who} is fully paralyzed.`);
    else if (rest === 'is frozen') say(`${who} is frozen.`);
    else if (rest === 'must recharge') say(`${who} must recharge.`);
    else if (rest === 'loafs around (Truant)') say(`${who} loafs around (Truant).`);
    else if ((match = /^can't move \((.+)\)$/.exec(rest))) say(`${who} can't move (${match[1]}).`);
    else if (rest === 'wakes up') say(`${who} wakes up.`);
    else if ((match = /^cured of (\S+)$/.exec(rest))) say(`${who} is cured of ${CURE_WORDS[match[1]] || match[1]}.`);
    else if ((match = /^confused( \(fatigue\))?$/.exec(rest))) say(`${who} becomes confused${match[1] ? ' (fatigue)' : ''}.`);
    else if ((match = /^perish count (\d)( \(.+\))?$/.exec(rest))) say(`${who}'s perish count falls to ${match[1]}${match[2] || ''}.`);
    else if ((match = /^hangs on \((.+)\)$/.exec(rest))) {
      say(`${who} hangs on with 1 HP (${match[1]}).`);
      hung = who;
    } else if (HAPPENS.includes(rest)) say(`${who} ${rest}.`);
    else if (rest === 'Disguise busted') say(`${who}'s Disguise is busted.`);
    else if (rest === 'Ice Face breaks') say(`${who}'s Ice Face breaks.`);
    else if (rest === 'White Herb clears its stat drops') say(`${who}'s ${rest}.`);
    else if ((match = /^(.+) lost$/.exec(rest))) say(`${who} loses its ${match[1]}.`);
    else if ((match = /^(.+) starts$/.exec(rest))) say(STARTS[match[1]] ? `${who} ${STARTS[match[1]]}.` : `${who}: ${match[1]} starts.`);
    else if ((match = /^(.+) ends$/.exec(rest))) say(ENDS[match[1]] ? `${who}${ENDS[match[1]]}.` : `${who}'s ${match[1]} ends.`);
    else if (Object.values(STATUS_WORDS).includes(rest)) {
      const kind = Object.keys(STATUS_WORDS).find(key => STATUS_WORDS[key] === rest);
      const cause = because(kind === 'tox' ? 'psn' : kind);
      say(rest === 'asleep' ? `${who} falls asleep${cause}.` : `${who} is ${rest}${cause}.`);
    } else if ((match = /^takes (\d+)$/.exec(rest))) {
      // the hit it hung on from: one sample's number (its HP - 1), "takes 0 damage" from 1 HP
      if (hungBefore !== who) say(`${who} takes ${match[1]} damage.`, '', { kind: 'damage', who, amount: match[1] });
    }
    else if ((match = /^-(\d+) \(confusion\)$/.exec(rest))) say(`${who} hurts itself in confusion, ${match[1]} HP.`);
    else if ((match = /^([-+])(\d+)(?: \((.+)\))?$/.exec(rest))) {
      const from = match[3] ? ` (${CHIP_CAUSES[match[3]] || match[3]})` : '';
      const cause = match[3] ? ` (${(CHIP_CAUSES[match[3]] || match[3]).replace(/^its /, '').replace(/^Recoil$/, 'recoil')})` : '';
      aside(who, `${match[1]}${match[2]} HP${match[3] === 'heals' ? '' : cause}`, match[1] === '-' ? `${who} loses ${match[2]} HP${from}.` : `${who} regains ${match[2]} HP${from}.`);
    } else if ((match = /^(.+?) \+(\d+)$/.exec(rest)) && !STAT_WORDS[match[1]]) {
      if (/Berry$/.test(match[1])) aside(who, `+${match[2]} HP (${match[1]})`, `${who} eats its ${match[1]}, +${match[2]} HP`);
      else if (match[1] === 'drain') aside(who, `+${match[2]} HP (drain)`, `${who} drains ${match[2]} HP.`);
      else aside(who, `+${match[2]} HP (${match[1]})`, `${who} regains ${match[2]} HP (${match[1]}).`);
    } else if (EFFECT_ITEM.test(rest)) {
      const words = effectWords(who, [rest]);
      aside(who, words, `${who}: ${words}.`);
    } else if (/^[A-Z0-9]/.test(rest) && (match = MOVE_TAIL.exec(rest))) {
      const [, move, failure, hits, effects, notes] = match;
      const entries = hits ? hits.replace(/\s+x\d+$/, '').split(/,\s*/) : [];
      const repeat = hits && /\s+x(\d+)$/.exec(hits) ? ` x${/\s+x(\d+)$/.exec(hits)[1]}` : '';
      const allCrit = entries.length > 0 && entries.every(entry => /\scrit$/.test(entry));
      const damage = entries.map(entry => (allCrit ? entry.replace(/\s+crit$/, '') : entry.replace(/\s+crit$/, ' (crit)')));
      const marks = [];
      if (allCrit) marks.push('(crit)');
      const odds = ours.has(who) ? null : oddsOf(move, picks);
      if (odds) marks.push(`(${odds})`);
      let line = `${who}: ${move}${marks.length ? ` ${marks.join(' ')}` : ''}`;
      if (failure) line += `, ${failure}`;
      else if (damage.length) line += `, ${damage.join(', ')}${repeat}`;
      let changes = '';
      if (effects) {
        const words = effectWords(who, effects.split(/,\s*/));
        changes = words || effects;
        line += words ? `, ${words}` : ` (${effects})`;
      }
      say(line, '', { kind: 'move', who, move, failure: failure || '', damage: `${damage.join(', ')}${repeat}`, crit: allCrit, odds: odds || '', changes });
      for (const note of (notes || '').split(/,\s*/).filter(Boolean)) {
        const item = longestFirst.find(name => note.startsWith(`${name} `));
        const held = item ? note.slice(item.length).trim() : note;
        // an item knocked off or stolen ("Starf Berry lost"); one that went off (Eject Button, Focus Sash); a berry that was not eaten is said by
        // the faint that follows
        if (/ lost$/.test(held)) aside(item || who, `loses its ${held.replace(/ lost$/, '')}`, `${move} removes ${item || who}'s ${held.replace(/ lost$/, '')}.`);   // ("loses its Focus Band" read as if the band had gone off)
        else if (!/Berry$/.test(held)) aside(item || null, `${held} goes off`, `${item ? `${item}'s ` : ''}${held} goes off.`);
      }
    } else say(`${segment}${/[.!?]$/.test(segment) ? '' : '.'}`);
  }

  // a faint and the send-in that follows it are one line: "Bisharp faints. Roxanne sends Solrock."
  const lines = [];
  for (const event of events) {
    const last = lines[lines.length - 1];
    if (last && last.kind === 'faint' && event.kind === 'send') last.parts.push({ text: ` ${event.parts[0].text}` });
    else lines.push({ ...event, parts: [...event.parts] });
  }
  const chance = chanceOf(node, edge);
  return {
    rows: rowsOf(events, name => ours.has(name)),
    us: sideOf(tree, node.me),
    them: sideOf(tree, node.foe),
    events: lines.map(line => ({ kind: line.kind, parts: line.parts })),
    chance: chance ? chance.value : null,
    chanceText: chance ? chance.text : ''
  };
};

module.exports = { describeTurn, stagesText, hpWords, percentWords };
