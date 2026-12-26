// `live:` header: start a Line file from a board in the middle of a fight (steer). Same flags as the stepper's --start / --start-foe / --foe-active / --start-pside / --start-aside, plus --weather x[=turns] --terrain x[=turns] --tr n
'use strict';
const SP = require('../sim/startparse'), SF = require('../sim/startfoe'), SS = require('../sim/sidestart');
const WX = {sun: 'sunnyday', rain: 'raindance', sand: 'sandstorm', hail: 'hail', snow: 'snow'}, TX = {electric: 'electricterrain', grassy: 'grassyterrain', misty: 'mistyterrain', psychic: 'psychicterrain'};
function read(str) {
  const g = k => { const m = new RegExp('--' + k + '\\s+(?:"([^"]*)"|(\\S+))').exec(str); return m ? (m[1] !== undefined ? m[1] : m[2]) : ''; }, kv = s => { const [k, v] = String(s).split('='); return [k.toLowerCase(), v ? +v : 0]; };
  const st = SP.parseStart(g('start')), foe = g('start-foe'), p = SS.parse(g('start-pside')), a = SS.parse(g('start-aside')), out = {start: st.map, ours: Object.keys(st.extras).length ? st.extras : null, foe: foe || g('foe-active') ? {entries: SF.parse(foe), active: g('foe-active')} : null, sides: p.length || a.length ? {p1: p, p2: a} : null};
  if (g('weather')) { const [k, n] = kv(g('weather')); if (!WX[k]) throw new Error('weather ' + k); out.weather = [WX[k], n]; } if (g('terrain')) { const [k, n] = kv(g('terrain')); if (!TX[k]) throw new Error('terrain ' + k); out.terrain = [TX[k], n]; } if (g('tr')) out.tr = +g('tr'); out.first = /--first\b/.test(str);
  return out; }
// after the sim applied line.startState / startFoe / startSides: field, and our actives are past their first turn
function field(b, L) {
  if (L.weather) { b.field.weather = L.weather[0]; b.field.weatherState = b.initEffectState({id: L.weather[0], duration: L.weather[1] || undefined}); } if (L.terrain) { b.field.terrain = L.terrain[0]; b.field.terrainState = b.initEffectState({id: L.terrain[0], duration: L.terrain[1] || undefined}); }
  if (L.tr) { b.field.addPseudoWeather('trickroom', b.p1.active[0]); if (b.field.pseudoWeather.trickroom) b.field.pseudoWeather.trickroom.duration = L.tr; }
  if (!L.first) for (const p of b.p1.active) if (p) { p.activeTurns = Math.max(2, p.activeTurns); p.activeMoveActions = Math.max(1, p.activeMoveActions || 0); } for (const s of b.sides) for (const p of s.active) if (p) p.updateSpeed(); }
// decoded capture snap -> header lines
const form = n => String(n).replace(/-Alolan$/, '-Alola').replace(/-Galarian$/, '-Galar').replace(/-Hisuian$/, '-Hisui').replace(/-Paldean$/, '-Paldea');
function header(s, D) {
  const STAT = {atk: 'atk', def: 'def', spe: 'spe', spa: 'spa', spd: 'spd', accuracy: 'acc', evasion: 'eva', acc: 'acc', eva: 'eva'}, notes = [];
  const bl = e => s.battlers.find(m => m.pid === e.pid && m.hp > 0), one = (p, foe) => { const m = bl(p), hp = m ? m.hp : p.hp, st1 = m ? m.status1 : p.status1; let t = `${form(p.toolSpecies || p.species)}=${hp}`; if (!hp) return t;
    const sl = st1 & 7, st = sl ? (foe ? 'slp' : 'slp' + Math.min(3, sl)) : st1 & 8 ? 'psn' : st1 & 16 ? 'brn' : st1 & 32 ? 'frz' : st1 & 64 ? 'par' : st1 & 128 ? 'tox' : '', bs = m ? Object.entries(m.stages || {}).filter(x => x[1]) : [];
    if (st1 & 128) notes.push(`${p.species}: the toxic counter restarts at 1`); if (bs.length || st) t += ':' + st; if (bs.length) t += ':' + bs.map(([k, v]) => `${STAT[k] || k}${v > 0 ? '+' : ''}${v}`).join('/');
    t += '@' + (m ? m.item : p.item); const mv = p.moves || [], used = mv.map((n, i) => { const q = (p.pp || [])[i]; const cur = m && m.pp ? m.pp[i] : q && q[0]; return q && q[1] > cur ? `${n}:${q[1] - cur}` : null; }).filter(Boolean); if (used.length) t += '#' + used.join('/');
    if (m) { if (m.status2 & 7) t += '!confusion'; if (m.status2 & (1 << 24)) notes.push(`${p.species} has a Substitute: not carried into the live board`); if (s.raw && s.raw.dis && Buffer.from(s.raw.dis, 'hex')[0x28 * m.b + 0x11] & 15) notes.push(`${p.species} is under Encore: not carried into the live board`); if (m.abilityId === 54 && s.raw && s.raw.dis && Buffer.from(s.raw.dis, 'hex')[0x28 * m.b + 0x1a] & 1) notes.push(`${p.species} loafs this turn (Truant): not carried into the live board`); if (m.status2 & 0x0e000) notes.push(`${p.species} is trapped (wrap/bind): not carried`); } return t; };
  const act = D.mes.filter(e => e && e.hp > 0), ord = [...act.map(e => s.party.find(p => p.pid === e.pid)), ...s.party.filter(p => !act.some(e => e.pid === p.pid) && p.hp > 0), ...s.party.filter(p => !act.some(e => e.pid === p.pid) && p.hp <= 0)].filter(Boolean);
  const SD = o => { const r = []; if (o.sr !== undefined) r.push('sr'); for (const k of ['spikes', 'tspikes']) if (o[k] !== undefined) r.push(k + (o[k] ? '=' + o[k] : '')); if (o.web !== undefined) r.push('web'); for (const [k, n] of [['reflect', 'reflect'], ['ls', 'ls'], ['veil', 'veil'], ['tailwind', 'tailwind']]) if (o[k] !== undefined) r.push(n + (o[k] ? '=' + o[k] : '')); return r.join(','); };
  const f = s.field, L = [`--start "${ord.map(p => one(p)).join(', ')}"`, `--start-foe "${s.enemyParty.filter(p => p.species && p.maxHP).map(p => one(p, 1)).join(', ')}"`, `--foe-active "${D.foes.filter(e => e && e.hp > 0).map(e => form(e.n)).join(',')}"`];
  if (SD(f.sides[0])) L.push(`--start-pside "${SD(f.sides[0])}"`); if (SD(f.sides[1])) L.push(`--start-aside "${SD(f.sides[1])}"`); if (f.weather) L.push(`--weather ${f.weather.toLowerCase()}${f.weatherPerm || !f.weatherTimer ? '' : '=' + f.weatherTimer}`); if (f.terrain) L.push(`--terrain ${String(f.terrain).toLowerCase()}${f.terrainPerm || !f.terrainTimer ? '' : '=' + f.terrainTimer}`); if (f.trickRoom) L.push('--tr ' + f.trTimer);
  if (act.length < (s.doubles ? 2 : 1) && D.forced) notes.push('a send-in is due: make one file per candidate (that mon first in party and in --start)');
  return {party: ord.map(p => form(p.toolSpecies || p.species)).join(', '), live: L.join(' '), notes}; }
module.exports = {read, field, header};
