#!/usr/bin/env node
// Look up Run & Bun trainers and moves from the same data the checker uses.
//   ./dex trainer <name>     a trainer's party: levels, items, natures, abilities, stats, moves
//   ./dex find <text>        trainers whose name, location or party matches (trainer names for a .line file's trainer: header)
//   ./dex move <name>        a move as R&B has it (type, BP, accuracy, PP, priority, R&B changes)
// The Line editor extension calls `trainer` and `find` for completion.
'use strict';
const D = require('./lib/data');
const M = require('./lib/mons');
const E = require('./lib/engine');
const {toID} = D;

const statLine = p => { const s = p.stats; return `${s.hp} HP / ${s.atk} Atk / ${s.def} Def / ${s.spa} SpA / ${s.spd} SpD / ${E.speed(p, {})} Spe`; };

const COMMANDS = {
  trainer(args) {
    const name = D.findTrainer(args.join(' '));
    const party = D.TRAINERS[name], doc = D.docEntryFor(name), kind = D.battleType(name);
    console.log(`== ${name} ==${doc ? `  [${doc.location}]` : ''} ${kind.tags.map(t => '[' + t + ']').join(' ')}  -> ${kind.kind.toUpperCase()}`);
    if (kind.kind === 'two-trainer double') console.log(`Two-trainer double: leads are #0 and #${doc && doc.split ? doc.split : '?'}; each side sends in only its own mons.`);
    if (kind.kind === 'true double') console.log('Double battle: one shared party, leads are #0 and #1.');
    // a tag battle: the foe's second trainer is listed with the first (one numbering, as the checker has them); the NPC partner's mons follow
    const S2 = kind.kind === 'tag' ? require('./sim/sim2') : null, second = S2 && S2.TAG_ENEMY2[name], ally = S2 && S2.TAG_PARTNER[name];
    if (ally) console.log(`Tag battle: you bring at most 3; ${ally} has your second slot and picks their own moves.${second ? ` ${second} is the foe's second trainer (from #${party.length}); each trainer sends in only their own mons.` : ''}`);
    else if (S2) console.log(`Tag battle: look up ${S2.TAG_LEAD[name] || 'the other trainer'} for the whole fight.`);
    const list = (name, party, doc, from, mark) => party.forEach((entry, i) => {
      const mon = M.trainerMon(name, i), docMon = doc && doc.mons[i], moves = docMon ? docMon.moves : entry.set.moves;
      console.log(`${mark}${from + i} ${entry.species} Lv${entry.set.level} @${entry.set.item || '-'} [${entry.set.nature}|${entry.set.ability}]`);
      console.log(`    ${statLine(mon)}`);
      console.log(`    moves: ${moves.map(m => { const info = D.moveInfo(m); return `${m}${info ? ` [${info.pp}pp]` : ''}`; }).join(', ')}`);
    });
    list(name, party, doc, 0, '#');
    if (second) list(second, D.TRAINERS[second], D.docEntryFor(second), party.length, '#');
    if (ally) { console.log(`-- your partner, ${ally}:`); list(ally, D.TRAINERS[ally], D.docEntryFor(ally), 0, 'partner '); }   // not '#': the editor reads those as foes
    if (doc && doc.tags.includes('Boss')) console.log('Boss fight.' + (/gym/i.test(doc.location || '') ? ' Gym leader: your party is healed before the fight.' : ''));
  },

  find(args) {
    const query = toID(args.join(' '));
    if (!query) throw new Error('find needs some text: ./dex find brawly');
    for (const name of D.TRAINER_ORDER) {
      const doc = D.docEntryFor(name), party = D.TRAINERS[name];
      if (toID(name).includes(query) || (doc && toID(doc.location || '').includes(query)) || party.some(p => toID(p.species) === query))
        console.log(`${String(party[0].index).padStart(4)}  ${name}  -- ${doc ? doc.location + ' ' + doc.tags.join(' ') : ''}  (${party.map(p => p.species).join(', ')})`);
    }
  },

  move(args) {
    const info = D.moveInfo(args.join(' '));
    if (!info) throw new Error('no move called ' + args.join(' '));
    const acc = info.neverMiss ? 'never misses' : `acc ${info.accuracy === true ? 100 : info.accuracy}%`;
    const fields = [info.name, info.type, info.category, `BP ${info.bp || '-'}`, acc, `${info.pp} PP`];
    if (info.priority) fields.push(`priority ${info.priority > 0 ? '+' : ''}${info.priority}`);
    if (info.secondary && info.secondary.chance) fields.push(`${info.secondary.chance}% ${info.secondary.volatileStatus || info.secondary.status || 'effect'}`);
    console.log(fields.join('  '));
    if (info.rnbChanged) console.log('R&B change vs vanilla: ' + info.rnbChanged);
  }
};

const [command, ...args] = process.argv.slice(2);
if (!command || !COMMANDS[command]) {
  console.log('usage: ./dex trainer <name> | ./dex find <text> | ./dex move <name>');
  process.exit(command ? 2 : 0);
}
try {
  COMMANDS[command](args);
} catch (error) {
  console.error('ERROR: ' + error.message);
  process.exit(1);
}
