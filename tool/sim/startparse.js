'use strict';
// --start (our side) / --start-ai parser shared by step1.js and step2.js (BUG-10, 2026-11-10).
//   "Mon=HP[:status][:atk-1/spe+2], Mon2=HP..."  boosts joined by '/', same syntax as --start-foe (startfoe.js).
//   Legacy "Mon=HP::spe=1/atk=-1" is accepted too. Mons are separated by ','; a ',' inside a boost list ("spe-1,atk+1")
//   used to be split off as a fake mon called "atk" (silently dropped). Now a ','-piece that is a bare stat change is
//   re-attached to the previous mon with a NOTE, and anything else malformed is a hard error.
// Output: {Mon: "HP:status:atk=-1,spe=2"} (the string sim.js / sim2.js apply).
const STATS = ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'];
const STATUS = ['', 'par', 'brn', 'psn', 'tox', 'slp', 'frz'];
const SLP_N = /^slp([1-3])$/;   // BUG-889: slp1..slp3 = the live status1&7 counter (battle.js statusName)
const boostRe = /^(atk|def|spa|spd|spe|accuracy|evasion)\s*(?:([+-]\d)|=\s*(-?\d))$/i;
function parseBoosts(s, where) {
  const out = [];
  for (const b of String(s).split('/').map(x => x.trim()).filter(Boolean)) {
    const m = boostRe.exec(b);
    if (!m) throw new Error(`bad boost "${b}" in ${where} (write stat+n / stat-n joined by '/', e.g. spe-1/atk+1; stats ${STATS.join(' ')})`);
    const v = +(m[2] != null ? m[2] : m[3]);
    if (v < -6 || v > 6) throw new Error(`boost ${b} out of range -6..+6 in ${where}`);
    out.push([m[1].toLowerCase(), v]);
  }
  return out;
}
function parseStart(str, flag = '--start') {
  const ents = [], notes = [];
  for (let raw of String(str || '').split(',').map(s => s.trim()).filter(Boolean)) {
    if (boostRe.test(raw.replace(/^:/, ''))) {   // "spe-1,atk+1": the ',' split a boost list
      if (!ents.length) throw new Error(`${flag}: "${raw}" is a stat change with no mon before it`);
      const last = ents[ents.length - 1];
      last.boosts.push(...parseBoosts(raw.replace(/^:/, ''), `${flag} ${last.name}`));
      notes.push(`NOTE ${flag}: "${raw}" re-attached to ${last.name}'s boosts (separate boosts with '/', not ',')`);
      continue;
    }
    // BUG-496/500: our moves' PP used and last move / live volatiles, same suffixes as --start-foe: Mon=60#Will-O-Wisp:15/Toxic:2!last=Will-O-Wisp!encore
    const sx = raw.search(/[#!]/); let extra = null;
    if (sx > 0) { const SF = require('./startfoe'); const suf = raw.slice(sx); raw = raw.slice(0, sx).trim();
      const m = /^(?:#([^!]+))?((?:!.+)?)$/.exec(suf); if (!m) throw new Error(`bad ${flag} suffix "${suf}" (#Move:used/Move:used then !last=Move or !volatile)`);
      extra = { pp: (m[1] || '').split('/').filter(Boolean).map(x => { const k = x.lastIndexOf(':'); if (k < 0) throw new Error(`bad PP "${x}" in ${flag} (Move:used)`); return [x.slice(0, k).trim(), +x.slice(k + 1)]; }), flags: SF.parseFlags(m[2] || '') }; }
    // BUG-687: "@Item" / "@none" after the boosts, as --start-foe takes it (the item the mon holds from here on)
    let item = null; { const ai = raw.indexOf('@'); if (ai > 0) { item = raw.slice(ai + 1).trim(); raw = raw.slice(0, ai).trim(); if (!item) throw new Error(`empty @item in ${flag} entry "${raw}" (@Item or @none)`); } }
    if (item != null) { extra = extra || { pp: [], flags: require('./startfoe').parseFlags('') }; extra.item = item; }
    const i = raw.indexOf('=');
    if (i <= 0) throw new Error(`bad ${flag} entry "${raw}" (Mon=HP[:status][:atk-1/spe+2])`);
    const name = raw.slice(0, i).trim(), parts = raw.slice(i + 1).split(':').map(x => x.trim());
    if (!/^\d+$/.test(parts[0])) throw new Error(`bad HP "${parts[0]}" in ${flag} entry "${raw}" (whole number)`);
    if (parts.length > 3) throw new Error(`bad ${flag} entry "${raw}": too many ':' (Mon=HP[:status][:atk-1/spe+2])`);
    let status = (parts[1] || '').toLowerCase(), bst = parts[2] || ''; if (status === 'none' || status === 'ok') status = '';   // BUG-397: "Mon=103:none:def-1"
    if (status && !STATUS.includes(status) && !SLP_N.test(status)) {
      if (parts.length === 2 && boostRe.test(status.split('/')[0])) { bst = parts[1]; status = ''; }   // "Mon=30:spe-1" (status omitted)
      else throw new Error(`bad status "${parts[1]}" in ${flag} entry "${raw}" (${STATUS.filter(Boolean).join('/')}, slp1-slp3)`);
    }
    ents.push({ name, hp: +parts[0], status, boosts: parseBoosts(bst, `${flag} ${name}`), extra });
  }
  const map = {};
  for (const e of ents) map[e.name] = [e.hp, e.status, e.boosts.map(([k, v]) => `${k}=${v}`).join(',')].join(':').replace(/:+$/, '');
  const extras = {}; for (const e of ents) if (e.extra) extras[e.name] = e.extra;
  return { map, ents, notes, extras };
}
// apply into line.startState[side]; print NOTEs and the parsed state so the tester sees what the sim got
function fromArgs(arg, line, flag, side) {
  let r; try { r = parseStart(arg(flag, ''), '--' + flag); } catch (e) { console.log('ERROR ' + e.message); process.exit(2); }
  for (const n of r.notes) console.log(n);
  if (r.ents.length) {
    line.startState[side] = Object.assign(line.startState[side] || {}, r.map);
    if (Object.keys(r.extras).length) line.startOurs = Object.assign(line.startOurs || {}, r.extras);   // applied by applyOurs() after startState (sim.js / sim2.js)
    console.log(`start (${side}): ` + r.ents.map(e => `${e.name} ${e.hp}${e.status ? ' ' + e.status : ''}${e.boosts.length ? ' ' + e.boosts.map(([k, v]) => require('./statnames').board(k) + (v > 0 ? '+' : '') + v).join('/') : ''}${e.extra ? (e.extra.item != null ? ' @' + e.extra.item : '') + (e.extra.pp.length ? ' PP used ' + e.extra.pp.map(p => p.join(':')).join('/') : '') + (e.extra.flags.last ? ' last=' + e.extra.flags.last : '') + (e.extra.flags.volatiles.length ? ' !' + e.extra.flags.volatiles.join('!') : '') : ''}`).join(', '));
  }
}
// BUG-496/500: apply line.startOurs ({Handle: {pp: [[Move, used]], flags: {last, volatiles}}}) to side p1 after startState
function applyOurs(battle, ours) {
  const SF = require('./startfoe'), log = [];
  for (const [n, x] of Object.entries(ours || {})) {
    const lc = v => String(v).toLowerCase(), pk = battle.p1.pokemon.find(p => lc(p.set.handle || p.species.name) === lc(n) || lc(p.species.name) === lc(n));
    if (!pk) { log.push(`WARNING start: no ${n} on side p1`); continue; }
    if (x.item != null) { const id = SF.norm(x.item) === 'none' ? '' : SF.norm(x.item);   // BUG-687: direct set, like --start-foe
      if (id && !battle.dex.items.get(id).exists) throw new Error(`--start: unknown item ${x.item}`);
      pk.item = id; pk.itemState = battle.initEffectState({ id, target: pk }); log.push(`start (p1): ${pk.species.name} @${pk.item || 'none'}`); }
    for (const [mv, used] of x.pp) { const sl = pk.moveSlots.find(s => SF.norm(s.move) === SF.norm(mv) || SF.norm(s.id) === SF.norm(mv));
      if (!sl) throw new Error(`--start: ${pk.species.name} has no ${mv} (${pk.moveSlots.map(s => s.move).join(', ')})`); sl.pp = Math.max(0, sl.maxpp - used); }
    SF.applyFlags(battle, pk, x.flags, log, `--start ${pk.species.name}`);
    log.push(`start (p1): ${pk.species.name}${x.pp.length ? ' PP ' + pk.moveSlots.map(s => `${s.move} ${s.pp}/${s.maxpp}`).join(', ') : ''}${x.flags.last ? ' last=' + x.flags.last : ''}`);
  }
  return log;
}
// BUG-888: --start "Mon=0" on OUR side = fainted (same as --start-foe X=0): hp 0, fainted, status cleared, not switchable. The lead can't be fainted.
function faintOurs(battle, pk, name) {
  if (pk.isActive) throw new Error(`--start: ${name}=0 is the lead/active mon; a fainted mon can only be on the bench (put a live mon first in --party)`);
  if (!pk.fainted) { pk.hp = 0; pk.fainted = true; pk.status = ''; pk.side.pokemonLeft--; }
  pk.isStarted = false; pk.__startFainted = true;
  return `start (p1): ${pk.species.name}: fainted`;
}
// rebuild our request after faints so the switch list excludes them
function refreshRequest(battle) { if (battle.makeRequest && battle.requestState) battle.makeRequest(battle.requestState); }
module.exports = { faintOurs, refreshRequest, parseStart, parseBoosts, fromArgs, applyOurs };
