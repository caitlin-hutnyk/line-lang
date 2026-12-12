#!/usr/bin/env node
// Per-fight capability check: can the C++ engine run this fight, or must the checker fall back to the JS simulator?
//   capability.js <trainer> [--box file] [--party "A@Item,B,..."]   one fight: OK or the list of missing mechanics
//   capability.js --survey [--box file]                              every R&B trainer vs the box: how many fights pass, which mechanics block most
// A fight passes when every ability / item / move (and the conditions they create) on both sides has all its dex callbacks implemented
// (engine/src/effects.cpp) and uses no feature the engine flags (doubles, megas, recoil, field/side moves...).
'use strict';
const path = require('path');
const F = require('./fixture');
const ENG = require(path.join(__dirname, '..', 'build', 'rnb_engine.node'));
ENG.load(path.join(__dirname, '..', 'data', 'dex.json'));
const D = F.D, toID = D.toID;
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
function setsOfTrainer(t) { return D.TRAINERS[t].map(e => ({species: e.species, ability: toID(e.set.ability), item: toID(e.set.item || ''), moves: (e.set.moves || []).map(toID)})); }
function setsOfBox(file) {
  process.env.RNB_BOX = file; const M = require(F.ROOT + '/lib/mons'); const box = M.loadBox();
  return Object.values(box).map(s => ({species: s.species, ability: toID(s.ability), item: '', moves: s.moves.map(toID)}));
}
const CC = require('./capcore'), CORE = CC.CORE, checkSets = (t, o, k) => CC.checkSets(t, o, k, D, ENG);
function check(trainer, ours) { return checkSets(setsOfTrainer(trainer), ours, D.battleType(trainer).kind); }
module.exports = {check, checkSets, CORE};
if (require.main !== module) return;
if (process.argv.includes('--survey')) {
  const ours = setsOfBox(path.resolve(arg('box', path.join(F.FIX, 'box.txt'))));
  const T = Object.keys(D.TRAINERS); let ok = 0; const block = new Map(), only = new Map(), singles = T.filter(t => !/double/i.test(D.battleType(t).kind));
  for (const t of T) { const p = check(t, []); if (!p.length) ok++; for (const x of p) block.set(x, (block.get(x) || 0) + 1); if (p.length === 1) only.set(p[0], (only.get(p[0]) || 0) + 1); }
  const withBox = T.filter(t => !check(t, ours).length).length;
  if (process.argv.includes('--curve')) {   // greedy port order: each step adds the effect that completes the most remaining fights (ties: most fights touched)
    const eff = x => { const m = /^(m|mc|a|i|c):([a-z0-9]+)/.exec(x); return m ? (m[1] === 'mc' ? 'm' : m[1]) + ':' + m[2] : x.replace(/ .*/, ''); };
    const need = new Map(T.map(t => [t, new Set(check(t, []).map(eff))]));
    const done = new Set(); let full = [...need.values()].filter(s => !s.size).length; const pts = [[0, full]];
    const marks = [10, 25, 50, 75, 100, 150, 200, 300, 400, 600];
    while (true) {
      const cnt = new Map(), touch = new Map();
      for (const s of need.values()) { if (!s.size) continue; const rest = [...s].filter(x => !done.has(x)); if (rest.length === 1) cnt.set(rest[0], (cnt.get(rest[0]) || 0) + 1); for (const x of rest) touch.set(x, (touch.get(x) || 0) + 1); }
      if (!touch.size) break;
      const best = [...touch.keys()].sort((a, b) => ((cnt.get(b) || 0) - (cnt.get(a) || 0)) || (touch.get(b) - touch.get(a)))[0];
      done.add(best); full = [...need.values()].filter(s => [...s].every(x => done.has(x))).length; pts.push([done.size, full]);
    }
    console.log('greedy port order (trainer side only): effects ported -> trainers fully supported');
    for (const m of marks) { const p = pts.find(q => q[0] >= m) || pts[pts.length - 1]; console.log(`  ${String(p[0]).padStart(4)} effects -> ${p[1]}/${T.length} (${(100 * p[1] / T.length).toFixed(0)}%)`); if (p === pts[pts.length - 1]) break; }
    console.log('  first 30 in that order: ' + [...done].slice(0, 30).join(', '));
  }
  console.log(`${T.length} trainers (${singles.length} singles): ${ok} pass on their own side, ${withBox} pass together with the box (${ours.length} box mons)`);
  console.log('mechanics blocking the most trainers (trainer side only): count | count where it is the ONLY blocker');
  for (const [k, v] of [...block.entries()].sort((a, b) => b[1] - a[1]).slice(0, +arg('top', 40))) console.log(`  ${String(v).padStart(4)} ${String(only.get(k) || 0).padStart(4)}  ${k}`);
  process.exit(0);
}
const t = D.findTrainer(process.argv[2] || 'brawly');
let ours;
if (arg('party')) { const S = F.S; ours = S.playerSets(arg('party').split(',')).map(s => ({species: s.species, ability: toID(s.ability), item: toID(s.item || ''), moves: s.moves.map(toID)})); }
else ours = setsOfBox(path.resolve(arg('box', path.join(F.FIX, 'box.txt'))));
const p = check(t, ours);
console.log(p.length ? `${t}: JS FALLBACK (${p.length} missing):\n  ` + p.join('\n  ') : `${t}: OK, the engine can run this fight`);
