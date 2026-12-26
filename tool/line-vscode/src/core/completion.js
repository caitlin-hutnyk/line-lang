'use strict';

const { toId, speciesId, isPivotMove, stripComment } = require('./lines');
const { megaStonesOf } = require('./mega');

/*
 * Completion for .line files, split in two steps so both run under plain node:
 *
 *   completionContext(lineText, character, data) -> what is being typed and where the replaced text starts
 *   completionItems(context, data)               -> the suggestions for it
 *
 * `data` is whatever the editor side has loaded: { boxMons, partyNames, foes, trainers, boxFiles, items,
 * helpers: [{name, line}] (the file's def blocks), inheritedOur (the matchup a line with no "vs" continues) }.
 * Grammar reference: the top of tool/checker/line.js.
 */

const Kind = Object.freeze({
  None: 'none',
  LineStart: 'line-start',
  TrainerName: 'trainer-name',
  BoxPath: 'box-path',
  BoxMon: 'box-mon',
  Item: 'item',
  PartyMon: 'party-mon',
  OurMon: 'our-mon',
  FoeMon: 'foe-mon',
  Hp: 'hp',
  AfterOurHp: 'after-our-hp',
  AfterFoeHp: 'after-foe-hp',
  Condition: 'condition',
  ConditionSuffix: 'condition-suffix',
  SaveMon: 'save-mon',
  SaveMove: 'save-move',
  SaveFor: 'save-for',
  SaveFoe: 'save-foe',
  EditMon: 'edit-mon',
  EditVerb: 'edit-verb',
  EditMove: 'edit-move',
  Action: 'action',
  SwitchTarget: 'switch-target',
  PivotWord: 'pivot-word',
  MegaWord: 'mega-word',
  PivotTarget: 'pivot-target',
  MoveTarget: 'move-target'
});

const ItemKind = Object.freeze({ Mon: 'mon', Move: 'move', Keyword: 'keyword', Condition: 'condition', Event: 'event', Helper: 'helper', File: 'file', Value: 'value' });

const HP_WORDS = ['full', 'any', 'fainted'];
const STATUSES = ['brn', 'par', 'psn', 'tox', 'slp', 'frz'];
const STATS = ['atk', 'def', 'spa', 'spd', 'spe'];
const FIELD_SIDES = ['our', 'foe'];
const SIDE_CONDITIONS = ['tailwind', 'reflect', 'light screen', 'aurora veil', 'safeguard'];
const FIELDS = ['sun', 'rain', 'sand', 'hail', 'electric terrain', 'grassy terrain', 'misty terrain', 'psychic terrain', 'trick room'];
const SIMPLE_CONDITIONS = ['web', 'no web', 'foe web', 'no foe web', 'rocks', 'no rocks', 'spikes', 'no spikes', 'spikes 2', 'spikes 3', 'toxic spikes', 'no toxic spikes', 'toxic spikes 2', 'first turn', 'not first turn'];
// berries are always fine in a plan (the checker warns about held items missing from docs/owned_items.txt, never about a berry; that file
// names the renewable ones only in a comment): the renewable ones first, the owned items next, every other berry last (user, 2026-12-05:
// "Cheri berry" was never offered)
const RENEWABLE_BERRIES = ['Oran Berry', 'Sitrus Berry', 'Lum Berry', 'Cheri Berry', 'Chesto Berry', 'Pecha Berry', 'Rawst Berry', 'Aspear Berry', 'Persim Berry', 'Leppa Berry'];
// every gen 8 berry (@pkmn/dex: isBerry, not nonstandard)
const BERRIES = ['Aguav Berry', 'Apicot Berry', 'Aspear Berry', 'Babiri Berry', 'Charti Berry', 'Cheri Berry', 'Chesto Berry', 'Chilan Berry', 'Chople Berry', 'Coba Berry', 'Colbur Berry', 'Custap Berry', 'Enigma Berry', 'Figy Berry', 'Ganlon Berry', 'Grepa Berry', 'Haban Berry', 'Hondew Berry', 'Iapapa Berry', 'Jaboca Berry', 'Kasib Berry', 'Kebia Berry', 'Kee Berry', 'Kelpsy Berry', 'Lansat Berry', 'Leppa Berry', 'Liechi Berry', 'Lum Berry', 'Mago Berry', 'Maranga Berry', 'Micle Berry', 'Occa Berry', 'Oran Berry', 'Passho Berry', 'Payapa Berry', 'Pecha Berry', 'Persim Berry', 'Petaya Berry', 'Pomeg Berry', 'Qualot Berry', 'Rawst Berry', 'Rindo Berry', 'Roseli Berry', 'Rowap Berry', 'Salac Berry', 'Shuca Berry', 'Sitrus Berry', 'Starf Berry', 'Tamato Berry', 'Tanga Berry', 'Wacan Berry', 'Wiki Berry', 'Yache Berry'];

/** Held items to offer, best first: [{name, detail}], each name once (case-blind). */
const itemChoices = owned => {
  const seen = new Set();
  const out = [];
  const add = (name, detail) => {
    const key = toId(name);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ name, detail });
  };
  RENEWABLE_BERRIES.forEach(name => add(name, 'renewable berry'));
  (owned || []).forEach(name => add(name, /berry$/i.test(name) ? 'owned berry' : 'owned item'));
  BERRIES.forEach(name => add(name, 'berry'));
  return out;
};

/** The moves whose second use in a row can fail (they share one streak): what `<move> ready` is about. */
const PROTECT_MOVES = new Set(['protect', 'detect', 'endure', 'spikyshield', 'kingsshield', 'banefulbunker', 'obstruct', 'silktrap', 'burningbulwark']);
const isProtectMove = move => PROTECT_MOVES.has(toId(move));
const READY_DETAIL = 'certain to work this turn (not ready: it worked last turn, so it can fail now)';

/** Events of the last turn that stand alone in a condition list (v2 of the language). */
const EVENT_CONDITIONS = [
  { label: 'flinched', detail: 'last turn: our mon flinched' },
  { label: 'not flinched', detail: 'last turn: our mon did not flinch' },
  { label: 'me crit', detail: 'last turn: we landed a crit' },
  { label: 'foe crit', detail: 'last turn: they landed a crit' }
];

/** Events a named mon can have had on the last turn: `Kubfu ate iapapa`, `Lopunny came in`. */
const MON_EVENTS = [
  { label: 'flinched', detail: 'flinched last turn' },
  { label: 'ate', detail: 'ate or used up its item last turn (the item can follow)', insertText: 'ate ', retrigger: true },
  { label: 'came in', detail: 'was sent or switched in last turn' }
];

const fieldConditions = () => {
  const sided = FIELD_SIDES.flatMap(side => SIDE_CONDITIONS.map(name => `${side} ${name}`));
  const all = [...FIELDS, ...sided];
  return [...all, ...all.map(name => `no ${name}`)];
};

const headerKeyDocs = {
  trainer: 'The trainer, as `./rnb find` names them.',
  box: 'Box export (Showdown format) the party is taken from, as a path from the line file. Leave it out to use the nearest `box.txt`: next to the line file, or in a folder above it.',
  party: 'Party, first mon leads: `Mon, Mon@Item`.',
  start: 'Starting HP and status: `Mon 214, Mon 124:brn`.',
  sacks: 'Planned deaths: shown, but not counted as risk.',
  save: 'Keep PP of a move back for foes still to come: `save: Togedemaru Fake Out for Combusken, Poliwhirl` keeps one PP per listed foe that is still alive. `<move> spare` in a condition is what is left beyond it.',
  edit: 'Change party mons for this fight without touching the box, one change per line indented under `edit:` (or split by commas): `Torterra lvl: 40`, `Torterra Earthquake > Bulldoze`, `Togedemaru Iron Head`, `Hitmonlee A / B / C / D`, `Krokorok > Krookodile`, `Krookodile ability: Intimidate`, `Roserade nature: Modest`, `Togedemaru ivs: 31/31/31/31/31/31` (HP/Atk/Def/SpA/SpD/Spe; one number sets all six), `Togedemaru spe iv: 31`.',
  turns: 'Turns per fight the checker follows, 1 to 200 (default 40). A fight still going after that is counted as "still going".',
  live: 'Start from a live board (same flags as the stepper).'
};

const isKnown = (text, names) => names.some(name => toId(name) === toId(text) || speciesId(name) === speciesId(text));

/** Start column and text of the last `separator`-separated piece of text[from..], with leading blanks skipped. */
const lastPiece = (text, from, separator) => {
  let start = from;
  const index = text.slice(from).lastIndexOf(separator);
  if (index >= 0) start = from + index + separator.length;
  const raw = text.slice(start);
  const lead = raw.length - raw.trimStart().length;
  return { start: start + lead, partial: raw.slice(lead) };
};

/** Box mons not in the party yet (data.outsideParty, while it has room): offered after the party's own, picking one adds it to the party line. */
const boxExtras = (data, toName, except = []) =>
  uniqueBy(
    (data.outsideParty || []).filter(mon => !except.some(name => toId(name) === toId(toName(mon)))),
    mon => toId(toName(mon))
  ).map(mon => item(toName(mon), ItemKind.Mon, { detail: 'box: adds it to the party', addsToParty: mon.handle }));

/** Names of every mon the plan may talk about on our side: the party line, or the box when there is no party yet. */
const ourNames = data => (data.partyNames && data.partyNames.length ? data.partyNames : (data.boxMons || []).map(mon => mon.handle));

/** The moves of the mons named (handles), from the box: what `<move> left` (PP left on the active mon) can be about. */
const movesOf = (handles, data) => {
  const seen = new Set();
  const moves = [];
  for (const handle of handles) {
    const mon = boxMonFor(handle, data);
    for (const move of mon ? mon.moves : []) {
      if (seen.has(toId(move))) continue;
      seen.add(toId(move));
      moves.push(move);
    }
  }
  return moves;
};

/** A party handle (nickname or species) -> the species the checker wants in cases. */
const speciesForHandle = (handle, data) => {
  const mon = (data.boxMons || []).find(entry => toId(entry.handle) === toId(handle) || toId(entry.species) === toId(handle));
  return mon ? mon.species : handle;
};

const boxMonFor = (name, data) =>
  (data.boxMons || []).find(entry => toId(entry.handle) === toId(name) || toId(entry.species) === toId(name) || speciesId(entry.species) === speciesId(name));

/** The party mon a `save:` value starts with ("Togedemaru Fake Out for ..."): the longest name that is followed by a space. */
const monAtStart = (value, data) => {
  const names = [...ourNames(data), ...ourNames(data).map(name => speciesForHandle(name, data))].sort((left, right) => right.length - left.length);
  return names.find(name => value.toLowerCase().startsWith(`${name.toLowerCase()} `)) || null;
};

/** `save: <party mon> <move> for <foe>, <foe>`: the mon, then its move, then `for`, then the foes (a comma or `and` between them). */
const saveContext = (prefix, valueStart, value, data) => {
  const lead = value.length - value.trimStart().length;
  const written = value.trimStart();
  const at = /\sfor\s/i.exec(written);
  if (at) {
    const foesFrom = valueStart + lead + at.index + at[0].length;
    const piece = lastConditionPiece(prefix, foesFrom);
    return { kind: Kind.SaveFoe, partial: piece.partial, start: piece.start };
  }
  const mon = monAtStart(written, data);
  if (!mon) return { kind: Kind.SaveMon, partial: written, start: valueStart + lead };
  const rest = written.slice(mon.length + 1);
  const move = rest.trimStart();
  const moves = movesOf([mon], data);
  // a move that is written out and followed by a space: `for` comes next
  if (/\s$/.test(rest) && isKnown(rest.trim(), moves)) return { kind: Kind.SaveFor, partial: '', start: prefix.length };
  return { kind: Kind.SaveMove, partial: move, start: prefix.length - move.length, mon };
};

/** `edit:` changes, split by commas (a block's lines arrive joined that way): the mon, then what changes; after `<move> >` the move it replaces. */
const editContext = (prefix, valueStart, data) => {
  const piece = lastPiece(prefix, valueStart, ',');
  const written = piece.partial;
  const mon = monAtStart(written, data);
  if (!mon) return { kind: Kind.EditMon, partial: written, start: piece.start };
  const rest = written.slice(mon.length + 1);
  if (/^\s*(?:lvl|level|ability|nature|ivs?|(?:hp|atk|def|spa|spd|spe)\s+ivs?)\b/i.test(rest) || /^\s*>/.test(rest)) return { kind: Kind.None };
  const over = /^\s*[^>/]+?\s*>\s*(.*)$/.exec(rest);
  if (over) return { kind: Kind.EditMove, partial: over[1], start: prefix.length - over[1].length, mon };
  const move = /([^/]*)$/.exec(rest)[1].trimStart();
  return { kind: Kind.EditVerb, partial: move, start: prefix.length - move.length, mon, first: !rest.includes('/') };
};

const headerContext = (match, data) => {
  const [, indent, written, colon, value] = match;
  // Line is case-insensitive: TRAINER: and Party: are headers too
  const key = written.toLowerCase();
  const valueStart = indent.length + key.length + colon.length;
  const prefix = match[0];

  if (key === 'live' || key === 'turns') return { kind: Kind.None };
  if (key === 'save') return saveContext(prefix, valueStart, value, data);
  if (key === 'edit') return editContext(prefix, valueStart, data);
  if (key === 'trainer') return { kind: Kind.TrainerName, partial: value, start: valueStart };
  if (key === 'box') return { kind: Kind.BoxPath, partial: value, start: valueStart };

  const piece = lastPiece(prefix, valueStart, ',');
  if (key === 'party') {
    const at = piece.partial.indexOf('@');
    if (piece.partial.includes('{')) return { kind: Kind.None };
    if (at >= 0) {
      const afterAt = piece.partial.slice(at + 1);
      const lead = afterAt.length - afterAt.trimStart().length;
      return { kind: Kind.Item, partial: afterAt.trimStart(), start: piece.start + at + 1 + lead };
    }
    return { kind: Kind.BoxMon, partial: piece.partial, start: piece.start };
  }
  if (key === 'start') {
    const named = /^(.+?)\s+\S*$/.exec(piece.partial);
    if (named && isKnown(named[1], ourNames(data))) return { kind: Kind.None };
    return { kind: Kind.PartyMon, partial: piece.partial, start: piece.start };
  }
  return { kind: Kind.PartyMon, partial: piece.partial, start: piece.start };
};

/** What the checker would take as our mons on the left of `vs` (names only, HP words dropped). */
const ourMonsBeforeVs = prefix => {
  const vs = /\svs\s/i.exec(prefix);
  const left = vs ? prefix.slice(0, vs.index) : prefix;
  return left.split(/\s\+\s/).map(part => {
    const match = /^\s*(.+?)\s+\S+\s*$/.exec(part);
    return match ? match[1] : part.trim();
  });
};

const sideContext = (prefix, from, names, side) => {
  const piece = lastPiece(prefix, from, ' + ');
  const hpDone = /^(.+?)\s+(?:full|any|fainted|\d+(?:-\d+)?\+?)\s+$/i.exec(piece.partial);
  if (hpDone && isKnown(hpDone[1], names)) {
    return { kind: side === 'our' ? Kind.AfterOurHp : Kind.AfterFoeHp, partial: '', start: prefix.length };
  }
  const named = /^(.+?)\s+(\S*)$/.exec(piece.partial);
  if (named && isKnown(named[1], names)) {
    return { kind: Kind.Hp, partial: named[2], start: prefix.length - named[2].length };
  }
  return { kind: side === 'our' ? Kind.OurMon : Kind.FoeMon, partial: piece.partial, start: piece.start };
};

/**
 * @param {{leading?: boolean}} options  leading: the list right after an if / then keyword, where a mon can also start a matchup (`if A vs B -> ...`)
 */
/** Our mons in the case being typed: the names left of `vs`, or the matchup an if line without one continues. */
const monsOfCase = (prefix, data) => {
  const withoutKeyword = prefix.replace(/^\s*(?:if|then)\s+/i, '');
  if (/\svs\s/i.test(withoutKeyword)) return ourMonsBeforeVs(withoutKeyword).filter(Boolean);
  return data.inheritedOur || [];
};

/** Like lastPiece, for a list of conditions: they are separated by a comma or by the word `and` ("first turn and Fake Out left"). */
const lastConditionPiece = (text, from) => {
  const rest = text.slice(from);
  let start = from;
  let match;
  const separator = /,|\sand\s/gi;
  while ((match = separator.exec(rest))) start = from + match.index + match[0].length;
  const raw = text.slice(start);
  const lead = raw.length - raw.trimStart().length;
  return { start: start + lead, partial: raw.slice(lead) };
};

/** The moves a condition on the foe's PP can be about: of the foe named, or for `foe` of the foes the case names after `vs` (all of them when it names none). */
const foeMovesFor = (subject, prefix, data) => {
  const table = Object.entries(data.foeMoves || {});
  if (toId(subject) !== 'foe') return table.filter(([name]) => toId(name) === toId(subject)).flatMap(([, moves]) => moves);
  const vs = /\svs\s(.*?)(?:\sif\s|$)/i.exec(prefix);
  const named = vs ? table.filter(([name]) => vs[1].split(/\s\+\s/).some(part => part.trim().toLowerCase().startsWith(name.toLowerCase()))) : [];
  return uniqueBy((named.length ? named : table).flatMap(([, moves]) => moves), toId);
};

const conditionContext = (prefix, from, data, options = {}) => {
  const raw = lastConditionPiece(prefix, from);
  // "not flinched", "no web": what comes after the negation is the condition being typed
  const negation = /^(?:not|no)\s+/i.exec(raw.partial);
  const piece = negation ? { start: raw.start + negation[0].length, partial: raw.partial.slice(negation[0].length) } : raw;
  const subjects = ['me', 'foe', ...ourNames(data).map(name => speciesForHandle(name, data)), ...(data.foes || [])];
  const ate = /^(.+?)\s+ate\s+(.*)$/i.exec(piece.partial);
  if (ate && isKnown(ate[1], subjects)) return { kind: Kind.Item, partial: ate[2], start: prefix.length - ate[2].length };
  let named = /^(.+?)\s+(\S*)$/.exec(piece.partial);
  if (named && isKnown(named[1], subjects)) {
    return { kind: Kind.ConditionSuffix, subject: named[1], ours: isKnown(named[1], ourNames(data)), partial: named[2], start: prefix.length - named[2].length, leading: Boolean(options.leading) && !negation && raw.start === from, foeMoves: foeMovesFor(named[1], prefix, data) };
  }
  // the foe's PP: "foe Bolt Beak left", "Dracozolt Bolt Beak 1-2 left"
  const foe = ['foe', ...(data.foes || [])].filter(name => piece.partial.toLowerCase().startsWith(`${name.toLowerCase()} `)).sort((left, right) => right.length - left.length)[0];
  if (foe) {
    const after = /^(.+?)\s+(?:(\d+(?:-\d+|\+)?)\s+)?(\S*)$/.exec(piece.partial.slice(foe.length).trimStart());
    if (after && isKnown(after[1], foeMovesFor(foe, prefix, data))) {
      return { kind: Kind.ConditionSuffix, subject: after[1], partial: after[3], start: prefix.length - after[3].length, move: true, foeMove: true, counted: Boolean(after[2]), negated: Boolean(negation) };
    }
  }
  // PP: "<move> left", "<move> 2+ left" (a count in the style of an HP: 1, 1-2, 2+) and "no <move> left" are about a move of the mon that
  // is in, so the moves are those of the case's own mons; the negated form takes no count
  const ourMons = monsOfCase(prefix, data);
  // doubles: "<our mon> <move> left", the move with the mon that has it named before it
  const owner = ourMons.find(name => piece.partial.toLowerCase().startsWith(`${name.toLowerCase()} `));
  const moves = movesOf(owner ? [owner] : ourMons, data);
  const rest = owner ? piece.partial.slice(owner.length).trimStart() : piece.partial;
  if (owner) named = /^(.+?)\s+(\S*)$/.exec(rest);
  const counted = /^(.+?)\s+(\d+(?:-\d+|\+)?)\s+(\S*)$/.exec(rest);
  if (counted && isKnown(counted[1], moves)) {
    return { kind: Kind.ConditionSuffix, subject: counted[1], partial: counted[3], start: prefix.length - counted[3].length, move: true, counted: true, negated: Boolean(negation) };
  }
  if (named && isKnown(named[1], moves)) {
    return { kind: Kind.ConditionSuffix, subject: named[1], partial: named[2], start: prefix.length - named[2].length, move: true, counted: false, negated: Boolean(negation) };
  }
  return { kind: Kind.Condition, partial: piece.partial, start: piece.start, ourMons };
};

const actionContext = (prefix, arrowIndex, data = {}) => {
  const afterArrow = prefix.slice(arrowIndex + 2);
  const actionIndex = (afterArrow.match(/\|/g) || []).length;
  const current = afterArrow.slice(afterArrow.lastIndexOf('|') + 1);
  const trimmed = current.trimStart();
  const currentStart = prefix.length - trimmed.length;
  const beforeArrow = prefix.slice(0, arrowIndex);
  const inherits = !/\svs\s/i.test(beforeArrow) && data.inheritedOur && data.inheritedOur.length;
  const ours = inherits ? data.inheritedOur : ourMonsBeforeVs(beforeArrow);
  const ourMon = ours[Math.min(actionIndex, ours.length - 1)] || '';

  const verb = /^(switch|send)\s+(.*)$/i.exec(trimmed);
  if (verb) return { kind: Kind.SwitchTarget, partial: verb[2], start: prefix.length - verb[2].length, actionIndex, ourMon };
  // `<move> m`, `<move> > <foe> m`: the word mega, for a mon that has a mega stone
  const megaWord = /^([^>]+?)(?:\s*>\s*(.+?))?\s+(m|me|meg)$/i.exec(trimmed);
  if (megaWord && isKnown(megaWord[1], movesOf([ourMon], data)) && (!megaWord[2] || isKnown(megaWord[2], [...(data.foes || []), 'ally']))) {
    const stones = megaStonesOf(speciesForHandle(ourMon, data));
    if (stones.length) return { kind: Kind.MegaWord, partial: megaWord[3], start: prefix.length - megaWord[3].length, actionIndex, ourMon, stones };
  }
  // `mega` can stand before the target or after it ("U-turn mega > Meowstic to Roserade", "U-turn > Meowstic mega to Roserade")
  const plain = text => text.replace(/\s+mega$/i, '');
  // `<switching move> > <foe> to <mon>` (doubles)
  const targeted = /^(.*?)\s*>\s*(.*)$/.exec(trimmed);
  if (targeted && isPivotMove(plain(targeted[1]))) {
    const toMon = /^(.+?)\s+to\s+(.*)$/i.exec(targeted[2]);
    if (toMon) return { kind: Kind.PivotTarget, partial: toMon[2], start: prefix.length - toMon[2].length, actionIndex, ourMon };
    const word = /^(.+?)\s+(\S*)$/.exec(targeted[2]);
    if (word && 'to'.startsWith(word[2].toLowerCase()) && isKnown(plain(word[1]), data.foes || [])) return { kind: Kind.PivotWord, partial: word[2], start: prefix.length - word[2].length, actionIndex, ourMon };
  }
  if (targeted) return { kind: Kind.MoveTarget, partial: targeted[2], start: prefix.length - targeted[2].length, actionIndex, ourMon };
  // a switching move takes `to <mon>` ("U-turn to Linoone-Galar": the mon that comes in at the prompt the move causes)
  const toMon = /^(.+?)\s+to\s+(.*)$/i.exec(trimmed);
  if (toMon && isPivotMove(plain(toMon[1]))) return { kind: Kind.PivotTarget, partial: toMon[2], start: prefix.length - toMon[2].length, actionIndex, ourMon };
  const afterPivot = /^(.+?)\s+(\S*)$/.exec(trimmed);
  if (afterPivot && isPivotMove(plain(afterPivot[1])) && 'to'.startsWith(afterPivot[2].toLowerCase())) {
    return { kind: Kind.PivotWord, partial: afterPivot[2], start: prefix.length - afterPivot[2].length, actionIndex, ourMon };
  }
  return { kind: Kind.Action, partial: trimmed, start: currentStart, actionIndex, ourMon, ourCount: ours.length };
};

/**
 * @param {string} lineText  the whole line
 * @param {number} character cursor column
 * @param {object} data      see the file header
 */
const completionContext = (lineText, character, data = {}) => {
  const prefix = lineText.slice(0, character);
  if (/^\s*live\s*:/i.test(prefix)) return { kind: Kind.None };
  if (stripComment(prefix) !== prefix) return { kind: Kind.None };

  const header = /^(\s*)(trainer|box|party|start|sacks|save|turns|edit|live)(\s*:\s*)(.*)$/i.exec(prefix);
  if (header) return headerContext(header, data);

  const lineStart = /^(\s*)([A-Za-z]*)$/.exec(prefix);
  if (lineStart) return { kind: Kind.LineStart, partial: lineStart[2], start: lineStart[1].length, indent: lineStart[1].length };

  const arrow = prefix.indexOf('->');
  if (arrow >= 0) return actionContext(prefix, arrow, data);

  // an if / then line under a case: the keyword is not part of what follows it
  const lead = /^\s*(then|if)(?=\s)\s*/i.exec(prefix);
  const bodyStart = lead ? lead[0].length : 0;
  const body = prefix.slice(bodyStart);

  const condition = /\sif\s/i.exec(body);
  if (condition) return conditionContext(prefix, bodyStart + condition.index + condition[0].length, data);

  const vs = /\svs\s/i.exec(body);
  if (vs) return sideContext(prefix, bodyStart + vs.index + vs[0].length, data.foes || [], 'foe');

  // "if <conditions> -> action": no matchup of its own unless a mon is followed by vs
  if (lead && lead[1].toLowerCase() === 'if') return conditionContext(prefix, bodyStart, data, { leading: true });

  return sideContext(prefix, bodyStart, ourNames(data).concat((data.boxMons || []).map(mon => mon.species)), 'our');
};

const item = (label, kind, extra = {}) => ({ label, kind, ...extra });

const monItem = (name, detail, extra = {}) => item(name, ItemKind.Mon, { detail, insertText: `${name} `, retrigger: true, ...extra });

const uniqueBy = (list, keyOf) => {
  const seen = new Set();
  return list.filter(entry => {
    const key = keyOf(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const boxMonDetail = mon => {
  const parts = [];
  if (mon.level) parts.push(`Lv ${mon.level}`);
  if (mon.nickname) parts.push(`${mon.nickname} (${mon.species})`);
  if (mon.item) parts.push(`@ ${mon.item}`);
  return parts.join(' · ') || 'box';
};

const eventItem = entry => item(entry.label, ItemKind.Event, { detail: entry.detail, ...(entry.insertText ? { insertText: entry.insertText } : {}), ...(entry.retrigger ? { retrigger: true } : {}) });

const conditionSuffixItems = (subject, leading, ours) => {
  const isSide = toId(subject) === 'me' || toId(subject) === 'foe';
  const items = [
    // "<mon> fainted" is a state: the mon is down at this decision (it fainted earlier in the fight); "alive" is its opposite
    item('fainted', ItemKind.Condition, { detail: 'down now: this mon has fainted' }),
    item('alive', ItemKind.Condition, { detail: 'up: this mon has not fainted' }),
    ...['healthy', ...STATUSES].map(word => item(word, ItemKind.Condition)),
    ...['not ' + STATUSES[0], 'confused', 'encore', 'substitute', 'destiny bond', 'loafing', 'no item'].map(word => item(word, ItemKind.Condition)),
    ...HP_WORDS.filter(word => word !== 'fainted').map(word => item(word, ItemKind.Condition, { detail: 'HP of this mon' })),
    ...MON_EVENTS.map(eventItem)
  ];
  if (isSide) items.push(eventItem({ label: 'crit', detail: 'that side landed a crit last turn' }));
  if (ours) items.push(item('first turn', ItemKind.Condition, { detail: 'this mon just came in: its first turn out' }));
  for (const stat of STATS) {
    items.push(item(`${stat} +N`, ItemKind.Condition, { insertText: `${stat} \${1|+1,+2,+3,+4,+5,+6,-1,-2,-3,-4,-5,-6,!0|}`, snippet: true, detail: 'exact stat stage' }));
  }
  if (leading) items.push(item('vs', ItemKind.Keyword, { insertText: 'vs ', retrigger: true, detail: 'give this if line its own matchup: if A vs B -> action' }));
  return items;
};

/**
 * After a move name in a condition: `left` (PP the mon that is in has) or `spare` (the PP beyond what a `save:` line keeps back), and the counts
 * that can come before either (not after `no`: "no Fake Out left" has none).
 */
const ppSuffixItems = context => {
  const left = item('left', ItemKind.Condition, { detail: 'PP: the mon that is in can still use this move' });
  if (context.foeMove) {
    const has = item('left', ItemKind.Condition, { detail: 'PP: the foe still has PP for this move (with no: it has run out)' });
    return context.counted || context.negated ? [has] : [has, item('1-2 left', ItemKind.Condition, { detail: 'PP of the foe: from 1 to 2 left' }), item('0 left', ItemKind.Condition, { detail: 'PP of the foe: run out' })];
  }
  const spare = item('spare', ItemKind.Condition, { detail: 'PP beyond what save: keeps back for foes still to come' });
  const ready = isProtectMove(context.subject) ? [item('ready', ItemKind.Condition, { detail: READY_DETAIL })] : [];
  if (context.counted) return [left, spare];
  if (context.negated) return [...ready, left, spare];
  return [
    ...ready,
    left,
    spare,
    item('1 left', ItemKind.Condition, { detail: 'PP: exactly 1 left' }),
    item('2+ left', ItemKind.Condition, { detail: 'PP: 2 or more left' }),
    item('1-2 left', ItemKind.Condition, { detail: 'PP: from 1 to 2 left' }),
    item('1 spare', ItemKind.Condition, { detail: 'PP beyond the save: exactly 1' }),
    item('2+ spare', ItemKind.Condition, { detail: 'PP beyond the save: 2 or more' }),
    item('1-2 spare', ItemKind.Condition, { detail: 'PP beyond the save: from 1 to 2' })
  ];
};

/** The moves a `save:` line keeps PP of for the mons of this case: what `<move> spare` is about. */
const savedMovesOf = (ourMons, data) => {
  const mine = new Set(ourMons.flatMap(name => [toId(name), speciesId(name), toId(speciesForHandle(name, data))]));
  const seen = new Set();
  const moves = [];
  for (const save of data.saves || []) {
    if (!mine.has(toId(save.mon)) && !mine.has(speciesId(save.mon))) continue;
    if (seen.has(toId(save.move))) continue;
    seen.add(toId(save.move));
    moves.push(save.move);
  }
  return moves;
};

/** Everything that can start a condition: the situation words, the events of the last turn, and mons (me, foe, party, trainer). */
const conditionItems = (ours, foes, data) => {
  const keywords = [...SIMPLE_CONDITIONS, ...fieldConditions()].map(word => item(word, ItemKind.Condition));
  const events = EVENT_CONDITIONS.map(eventItem);
  const subjects = ['me', 'foe', ...ours.map(name => speciesForHandle(name, data)), ...foes];
  const mons = uniqueBy(subjects, name => toId(name)).map(name => monItem(name, 'condition on a mon'));
  return [...keywords, ...events, ...mons];
};

/**
 * @param {ReturnType<typeof completionContext>} context
 * @param {object} data
 */
const completionItems = (context, data = {}) => {
  const boxMons = data.boxMons || [];
  const foes = data.foes || [];
  const ours = ourNames(data);

  switch (context.kind) {
    case Kind.LineStart: {
      const cases = ours.map(name => monItem(speciesForHandle(name, data), 'start a case'));
      const anyMon = item('any', ItemKind.Keyword, { insertText: 'any ', retrigger: true, detail: 'any mon in that slot: any vs Kartana -> steer' });
      if (context.indent > 0) {
        // under a case, in a matchup block or in a def: if / then lines, block lines (they start with a condition), or a full case
        const keywords = [
          item('if', ItemKind.Keyword, { insertText: 'if ', retrigger: true, detail: 'only on branches that came out of the case above: if <conditions> -> <action>' }),
          item('then', ItemKind.Keyword, { insertText: 'then ', retrigger: true, detail: 'like if; then Mon vs Foe -> action is a full case' }),
          item('then ->', ItemKind.Keyword, { insertText: 'then -> ', retrigger: true, detail: 'the next turn; stack several to play one per turn' }),
          item('then:', ItemKind.Keyword, { insertText: 'then:', detail: 'a block of cases under the case above' })
        ];
        return [...keywords, ...cases, anyMon, ...conditionItems(ours, foes, data)];
      }
      const headers = Object.keys(headerKeyDocs).map(key =>
        item(`${key}:`, ItemKind.Keyword, { insertText: `${key}: `, detail: 'header', documentation: headerKeyDocs[key], retrigger: key !== 'live' })
      );
      const def = item('def', ItemKind.Keyword, { insertText: 'def ', detail: 'a helper: def name: and its cases below; call it with -> name' });
      return [...cases, anyMon, ...headers, def];
    }
    case Kind.TrainerName:
      return (data.trainers || []).map(trainer => item(trainer.name, ItemKind.Value, { detail: trainer.note, filterText: trainer.name }));
    case Kind.BoxPath:
      return (data.boxFiles || []).map(file => item(file, ItemKind.File));
    case Kind.BoxMon: {
      const names = boxMons.flatMap(mon => (mon.nickname ? [monName(mon.nickname, mon), monName(mon.species, mon)] : [monName(mon.species, mon)]));
      return uniqueBy(names, entry => toId(entry.label)).map(entry => ({ ...entry, insertText: entry.label, retrigger: false }));
    }
    case Kind.Item:
      return itemChoices(data.items).map(choice => item(choice.name, ItemKind.Value, { detail: choice.detail }));
    case Kind.PartyMon:
      return [...ours.map(name => item(name, ItemKind.Mon, { detail: 'party' })), ...boxExtras(data, mon => mon.handle, ours)];
    case Kind.OurMon:
      return [
        ...uniqueBy(
          ours.map(name => speciesForHandle(name, data)),
          name => toId(name)
        ).map(name => monItem(name, 'party')),
        ...boxExtras(data, mon => mon.species, ours.map(name => speciesForHandle(name, data))).map(entry => ({ ...monItem(entry.label, entry.detail), addsToParty: entry.addsToParty })),
        ...((data.tag && data.tag.mons) || []).map(name => monItem(ours.some(own => toId(speciesForHandle(own, data)) === toId(name)) ? `${data.tag.partner}-${name}` : name, `${data.tag.partner}'s`)),
        monItem('any', 'any mon in that slot')
      ];
    case Kind.FoeMon:
      return [...foes.map(name => monItem(name, 'foe')), monItem('any', 'any mon in that slot')];
    case Kind.Hp:
      return HP_WORDS.map(word => item(word, ItemKind.Value, { detail: 'HP', insertText: `${word} `, retrigger: false }));
    case Kind.AfterOurHp:
      return [item('vs', ItemKind.Keyword, { insertText: 'vs ', retrigger: true }), item('+', ItemKind.Keyword, { insertText: '+ ', retrigger: true, detail: 'doubles partner' })];
    case Kind.AfterFoeHp:
      return [
        item('->', ItemKind.Keyword, { insertText: '-> ', retrigger: true }),
        item('if', ItemKind.Keyword, { insertText: 'if ', retrigger: true }),
        item('+', ItemKind.Keyword, { insertText: '+ ', retrigger: true, detail: 'doubles foe' })
      ];
    case Kind.Condition:
      return [
        ...conditionItems(ours, foes, data),
        ...movesOf(context.ourMons || [], data).map(move => item(`${move} left`, ItemKind.Condition, { detail: 'PP: the mon that is in can still use this move (no ... left: it cannot)' })),
        ...movesOf(context.ourMons || [], data).filter(isProtectMove).map(move => item(`${move} ready`, ItemKind.Condition, { detail: READY_DETAIL })),
        ...savedMovesOf(context.ourMons || [], data).map(move => item(`${move} spare`, ItemKind.Condition, { detail: 'PP beyond what save: keeps back (no ... spare: none)' }))
      ];
    case Kind.SaveMon:
      return [...uniqueBy(ours, name => toId(name)).map(name => monItem(name, 'party mon')), ...boxExtras(data, mon => mon.handle, ours).map(entry => ({ ...monItem(entry.label, entry.detail), addsToParty: entry.addsToParty }))];
    case Kind.SaveMove: {
      const mon = boxMonFor(context.mon, data);
      return (mon ? mon.moves : []).map(move => item(move, ItemKind.Move, { detail: `${mon.species} move`, insertText: `${move} `, retrigger: true }));
    }
    case Kind.EditMon:
      return uniqueBy(ours, name => toId(name)).map(name => ({ ...monItem(name, 'party mon'), insertText: `${name} `, retrigger: true }));
    case Kind.EditVerb: {
      // a move to teach (then > and the move it replaces, or nothing with fewer than 4 moves), or the moves of a whole set split by /
      const mon = boxMonFor(context.mon, data);
      const words = context.first ? [
        item('lvl:', ItemKind.Keyword, { insertText: 'lvl: ', detail: 'Torterra lvl: 40' }),
        item('ability:', ItemKind.Keyword, { insertText: 'ability: ', detail: 'Krookodile ability: Intimidate' }),
        item('nature:', ItemKind.Keyword, { insertText: 'nature: ', detail: 'Roserade nature: Modest' }),
        item('ivs:', ItemKind.Keyword, { insertText: 'ivs: ', detail: 'Togedemaru ivs: 31/31/31/31/31/31 (HP/Atk/Def/SpA/SpD/Spe; one number sets all six)' }),
        item('spe iv:', ItemKind.Keyword, { insertText: 'spe iv: ', detail: 'Togedemaru spe iv: 31 (one stat: hp atk def spa spd spe)' }),
        item('>', ItemKind.Keyword, { insertText: '> ', detail: 'evolves: Krokorok > Krookodile' })
      ] : [];
      return [...words, ...(mon ? mon.moves : []).map(move => item(move, ItemKind.Move, { detail: `${mon.species} move (Earthquake > ${move} teaches over it; A / B / C / D is a whole set)` }))];
    }
    case Kind.EditMove: {
      const mon = boxMonFor(context.mon, data);
      return (mon ? mon.moves : []).map(move => item(move, ItemKind.Move, { detail: `${mon.species} move it forgets` }));
    }
    case Kind.SaveFor:
      return [item('for', ItemKind.Keyword, { insertText: 'for ', retrigger: true, detail: 'save: <mon> <move> for <foe>, <foe>' })];
    case Kind.SaveFoe:
      return uniqueBy(foes, name => toId(name)).map(name => item(name, ItemKind.Mon, { detail: 'foe: one PP is kept back for each listed foe still alive' }));
    case Kind.ConditionSuffix:
      if (context.move) return ppSuffixItems(context);
      return [
        ...conditionSuffixItems(context.subject, context.leading, context.ours),
        ...(context.foeMoves || []).map(move => item(`${move} left`, ItemKind.Condition, { detail: "PP of the foe's move (no foe ... left: it has run out)" }))
      ];
    case Kind.Action: {
      const mon = boxMonFor(context.ourMon, data);
      const moves = mon ? mon.moves.map(move => item(move, ItemKind.Move, { detail: moveDetail(mon, move) })) : [];
      // a helper (def block) takes the whole turn: the first and only action of a case, in doubles too
      const callable = context.actionIndex === 0;
      const helpers = callable ? (data.helpers || []).map(helper => item(helper.name, ItemKind.Helper, { detail: `helper: its cases decide from here (def, line ${helper.line + 1})` })) : [];
      return [
        ...moves,
        item('switch', ItemKind.Keyword, { insertText: 'switch ', retrigger: true, detail: 'switch out instead of attacking' }),
        item('send', ItemKind.Keyword, { insertText: 'send ', retrigger: true, detail: 'who comes in after a faint or pivot' }),
        ...helpers,
        item('steer', ItemKind.Keyword, { detail: 'a planned steer: you play this situation by hand (a situation no case covers is an unplanned steer)' }),
        item('-', ItemKind.Keyword, { detail: 'nothing to choose in this slot (doubles)' })
      ];
    }
    case Kind.PivotWord:
      return [item('to', ItemKind.Keyword, { insertText: 'to ', retrigger: true, detail: 'who comes in at the prompt this move causes: U-turn to Linoone-Galar' })];
    case Kind.MegaWord:
      return [item('mega', ItemKind.Keyword, { detail: `mega evolve this turn (${context.stones.join(' or ')})` })];
    case Kind.PivotTarget:
    case Kind.SwitchTarget:
      return uniqueBy(
        ours.map(name => speciesForHandle(name, data)).filter(name => toId(name) !== toId(context.ourMon)),
        name => toId(name)
      )
        .map(name => item(name, ItemKind.Mon, { detail: 'party' }))
        .concat(boxExtras(data, mon => mon.species, [...ours.map(name => speciesForHandle(name, data)), context.ourMon || '']));
    case Kind.MoveTarget:
      return [...foes.map(name => item(name, ItemKind.Mon, { detail: 'foe' })), item('ally', ItemKind.Keyword, { detail: 'your partner (doubles)' })];
    default:
      return [];
  }
};

/** What a move of a box mon says about itself in the list: a switching move says what it takes. */
const moveDetail = (mon, move) => {
  if (isPivotMove(move)) return `${mon.species} move (it switches out: add "to <mon>" to say who comes in)`;
  return `${mon.species} move`;
};

const monName = (label, mon) => item(label, ItemKind.Mon, { detail: boxMonDetail(mon) });

module.exports = { Kind, ItemKind, completionContext, completionItems, ourMonsBeforeVs, speciesForHandle, boxMonFor, headerKeyDocs };
