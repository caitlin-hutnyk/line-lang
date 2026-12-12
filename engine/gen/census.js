#!/usr/bin/env node
// What the fights use: moves / abilities / items across every R&B trainer and every box export in the repo, plus the long-tail coverage curve.
// usage: tools/node/bin/node engine/gen/census.js
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const D = require(ROOT + '/tool/lib/data');
const T = D.TRAINERS, names = Object.keys(T);
const cnt = {moves: new Map(), abilities: new Map(), items: new Map(), species: new Map()};
const add = (m, k, t) => { if (!k) return; k = String(k).trim(); if (!m.has(k)) m.set(k, new Set()); m.get(k).add(t); };
let mons = 0, doubles = 0;
for (const t of names) { for (const e of T[t]) { mons++; add(cnt.species, e.species, t); add(cnt.abilities, e.set.ability, t); add(cnt.items, e.set.item, t); for (const m of e.set.moves || []) add(cnt.moves, m, t); }
  if (/double/i.test(D.battleType(t).kind)) doubles++; }
const top = m => [...m.entries()].map(([k, v]) => [k, v.size]).sort((a, b) => b[1] - a[1]);
console.log(`${names.length} trainers (${doubles} doubles), ${mons} trainer mons, ${cnt.species.size} species; enemy side: ${cnt.moves.size} moves, ${cnt.abilities.size} abilities, ${cnt.items.size} items`);
for (const k of ['moves', 'abilities', 'items']) console.log(`top ${k} (trainers using): ` + top(cnt[k]).slice(0, 25).map(x => x[0] + ' ' + x[1]).join(', '));
const rank = {}; for (const k of ['moves', 'abilities', 'items']) top(cnt[k]).forEach(([n], i) => { rank[k + ':' + n] = i; });
const need = names.map(t => { const mx = {moves: 0, abilities: 0, items: 0}; for (const e of T[t]) { mx.abilities = Math.max(mx.abilities, rank['abilities:' + e.set.ability] || 0); if (e.set.item) mx.items = Math.max(mx.items, rank['items:' + e.set.item]); for (const m of e.set.moves || []) mx.moves = Math.max(mx.moves, rank['moves:' + m]); } return mx; });
for (const N of [100, 200, 300, 400]) console.log(`top ${N} moves + ${N / 2} abilities + ${N / 4} items fully cover ${need.filter(x => x.moves < N && x.abilities < N / 2 && x.items < N / 4).length}/${names.length} trainers (enemy side)`);
const files = require('child_process').execSync(`cd ${ROOT} && (ls box/*.txt; find v2 autonomous -name 'box*.txt' 2>/dev/null) | sort -u`).toString().trim().split('\n');
const pm = new Map(), pa = new Map(), pi = new Map();
for (const f of files) { const txt = fs.readFileSync(path.join(ROOT, f), 'utf8'); for (const l of txt.split('\n')) { if (/^Ability:/.test(l)) add(pa, l.slice(8), f); else if (/^- /.test(l)) add(pm, l.slice(2), f); else if (/@/.test(l) && !/^[-A-Z][a-z]+:/.test(l)) add(pi, l.split('@')[1], f); } }
console.log(`${files.length} box files: ${pm.size} moves (${[...pm.keys()].filter(m => !cnt.moves.has(m)).length} used by no trainer), ${pa.size} abilities, ${pi.size} items; union moves ${new Set([...cnt.moves.keys(), ...pm.keys()]).size}`);
