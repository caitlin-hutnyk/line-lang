// Line at the table: which case covers the live board?   tool/checker/next x.line            reads the live battle (read-only), prints the case and what to press
//   --json   machine form      --capture f.jsonl   replay a capture.jsonl (or a romline --dump file) and print the case per decision
'use strict';
const fs = require('fs'), path = require('path'), {parse, id, ordered, nextScope, helperCases, evParse, foeNames, nameKey, plainName} = require('./line'), ROOT = path.join(__dirname, '../..');
// the live game comes through the RunAndBun mGBA bridge (autonomous/bridge, not part of line-lang): found from the current folder, then the checkout
const BRIDGE = () => { const d = [process.cwd(), ROOT].map(r => path.join(r, 'autonomous', 'bridge')).find(d => fs.existsSync(path.join(d, 'capture.js')));
  if (!d) { console.error('next: reading the live game needs the mGBA bridge (autonomous/bridge/ in the RunAndBun repo); run this from a checkout that has it'); process.exit(2); } return d; };
const bare = s => id(String(s).replace(/\{.*/, '').replace(/@.*/, '')), FIRST = 0x19, ENC = 0x11;   // gDisableStructs: isFirstTurn, encoreTimer (low nibble)
// sp may be a tagged name ("Luvdisc Lv80", one of several Luvdisc): a plan's plain Luvdisc is any of them, a tagged one only itself
const like = (n, sp) => { if (plainName(n) !== String(n)) return nameKey(n) === nameKey(sp); sp = plainName(sp); const a = bare(n), b = bare(sp); return a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a))); };
// snap = capture.js decodeSnap(); -> {forced, mes: [mon|null], foes, need, ours, theirs, fld}
function board(s, forceSend) {
  const dbl = s.doubles, B = s.battlers, side = (idx, pt, en) => { const act = dbl ? (en ? [1, 3] : [0, 2]) : [en ? 1 : 0];
    const list = pt.map(p => ({n: p.toolSpecies || p.species, nick: p.nick, hp: p.hp, mx: p.maxHP, st: p.status || '', item: p.itemId, pid: p.pid, slot: p.slot, boosts: null}));
    if (en) foeNames(pt.map(p => ({species: p.toolSpecies || p.species, level: p.level}))).forEach((n, i) => { if (n !== list[i].n) list[i].n = list[i].tag = n; });
    return {list, act: act.map(b => { const m = B.find(q => q.b === b); if (!m) return null; const e = list.find(p => p.pid === m.pid); if (!e) return null; if (m.hp > 0 || e.hp <= 0) { e.hp = m.hp; e.st = m.status || ''; e.item = m.itemId; }
      e.boosts = m.stages || {}; e.s2 = m.status2; e.b = b; e.n = e.tag || (m.hp > 0 ? (m.toolSpecies || m.species) : e.n); e.moves = m.moves; e.pp = m.pp; const dis = Buffer.from(s.raw.dis, 'hex'); e.first = dis[0x28 * b + FIRST] !== 0; e.prot = dis[0x28 * b + 8]; e.enc = dis[0x28 * b + ENC] & 15; return e; })}; };
  const us = side(0, s.party, false), th = side(1, s.enemyParty, true), benchAlive = us.list.filter(p => p.hp > 0 && !us.act.includes(p)).length;
  const menu = us.act.map((e, i) => s.ctrl[dbl ? i * 2 : 0] === '0x8071bd9'), fainted = us.act.map(e => !!e && e.hp <= 0);
  const forced = forceSend || menu.some(Boolean) || (fainted.some(Boolean) && benchAlive > 0 && (!dbl || !us.act.some((e, i) => e && e.hp > 0 && s.ctrl[i * 2] === 'action')));
  const need = us.act.map((e, i) => (!e ? false : forced ? (menu.some(Boolean) ? menu[i] || fainted[i] : fainted[i]) : e.hp > 0));
  const live = L => L.map(e => (e && e.hp > 0 ? e : null));
  return {dbl, forced, need, ours: us.list, theirs: th.list, mes: us.act, foes: th.act, foeAct: th.act, f: s.field}; }
const WX = {sun: 'Sun', rain: 'Rain', sand: 'Sand', hail: 'Hail'}, SD = {tailwind: 'tailwind', reflect: 'reflect', 'light screen': 'ls', 'aurora veil': 'veil', safeguard: 'safeguard'};
function fieldOn(f, x) { if (WX[x]) return f.weather === WX[x]; let m; if ((m = /^(\w+) terrain$/.exec(x))) return id(f.terrain || '') === m[1]; if (x === 'trick room') return f.trickRoom; m = /^(our|foe) (.+)$/.exec(x); return f.sides[m[1] === 'our' ? 0 : 1][SD[m[2]]] !== undefined; }
const inR = (e, r) => { if (!e) return r[1] === 0; const [a, b] = r[0] === 'full' ? [e.mx, e.mx] : r; return e.hp >= a && e.hp <= b; };
function find(D, n, me, foe) { if (n === 'me') return me; if (n === 'foe') return foe; if (foe && foe.tag && !D.ours.some(e => like(n, e.n)) && like(n, foe.n)) return foe; return D.ours.find(e => bare(e.n) === bare(n)) || D.theirs.find(e => bare(e.n) === bare(n)) || D.ours.find(e => like(n, e.n)) || D.theirs.find(e => like(n, e.n)); }
const evSaid = (x, D, me, foe, said) => (said || []).some(e => e.ev && e.ev === x.ev && (x.ev === 'c' ? e.side === x.side : find(D, e.n, me, foe) === find(D, x.n, me, foe) && (x.ev !== 'a' || !x.item || (e.item || '').startsWith(x.item))));
// "<move> ready" on the live board: PP left and the game's Protect counter (gDisableStructs.protectUses) at 0. Other moves do not clear that counter
// (the next Protect does), so above 0 it only says a Protect worked at some point since the mon came in: counted as not ready unless --events says "Protect ready"
const readyNow = (e, x, said) => { if (!e) return false; const i = (e.moves || []).findIndex(m => id(m) === x.rd), pp = e.pp && e.pp[i]; if (i < 0 || (Array.isArray(pp) ? pp[0] : pp) === 0) return false; return !e.prot || (said || []).some(s => s.rd === x.rd && !s.not); };
function conds(D, c, me, foe, said) {
  for (const x of c.conds) {
    if (x.ev) { if (!!evSaid(x, D, me, foe, said) === !!x.not) return false; }
    else if (x.fx) { if (fieldOn(D.f, x.fx) === !!x.not) return false; }
    else if (x.rd) { const k = c.our.findIndex((q, i) => (x.on ? like(q.n, x.on) : true) && [me, ...D.mes].some(e => e && like(e.n, q.n === '*' ? e.n : q.n) && (e.moves || []).some(m => id(m) === x.rd))), e = [me, ...D.mes].find(m => m && k >= 0 && (c.our[k].n === '*' || like(c.our[k].n, m.n)) && (m.moves || []).some(z => id(z) === x.rd));
      if (readyNow(e, x, said) === !!x.not) return false; }
    else if (x.mk) { const e = find(D, x.n, me, foe); const on = e && (x.mk === 'confused' ? (e.s2 & 7) > 0 : x.mk === 'encore' ? !!e.enc : x.mk === 'substitute' ? (e.s2 & (1 << 24)) !== 0 : x.mk === 'destiny bond' ? (e.s2 & (1 << 25)) !== 0 : !e.item); if (!!on === !!x.not) return false; }
    else if (x.hz) { if (((D.f.sides[0][x.hz] || 0) >= x.lv) === !!x.not) return false; }
    else if (x.f) { const k = x.f.replace(/^no(t)? /, ''), v = k === 'web' ? !!D.f.sides[0].web : k === 'foe web' ? !!D.f.sides[1].web : k === 'rocks' ? !!D.f.sides[0].sr : !!(me && me.first); if (v === /^no/.test(x.f)) return false; }
    else if (x.ft) { const e = D.mes.find(m => m && like(x.n, m.n)); if (!!(e && e.first) === !!x.not) return false; }
    else if (x.foe) { const e = find(D, x.n, me, foe), i = e ? (e.moves || []).findIndex(z => id(z) === x.pp) : -1, pp = i >= 0 && e.pp ? e.pp[i] : 0, v = (Array.isArray(pp) ? pp[0] : pp) || 0, r = x.r || [1, 1e9]; if ((v >= r[0] && v <= r[1]) === !!x.not) return false; }
    else if (x.pp || x.spare) { const m = x.pp || x.spare, e = [me, ...D.mes].find(q => q && (!x.on || like(x.on, q.n)) && (q.moves || []).some(z => id(z) === m)), i = e ? e.moves.findIndex(z => id(z) === m) : -1, pp = e && e.pp ? e.pp[i] : 0, v = (Array.isArray(pp) ? pp[0] : pp) || 0, r = x.r || [1, 1e9]; if (x.spare) return false; if ((v >= r[0] && v <= r[1]) === !!x.not) return false; }
    else if (x.b) { const e = x.n ? D.mes.concat(D.foes).find(q => q && like(x.n, q.n)) : x.who === 'me' ? me : foe; if ((((e && e.boosts || {})[x.b] || 0) === x.v) === x.not) return false; }
    else { const e = find(D, x.n, me, foe); if (((e ? (e.hp > 0 ? e.st : 'fnt') : null) !== x.s) !== !!x.not) return false; } }
  return c.mons.every(m => { const e = find(D, m.n, me, foe); return e && inR(e, m.r); }); }
// a case whose action cannot be done (no PP, not a known move, fainted or active replacement) is a steer, as in the checker
function usable(D, q) { if (!q || q.steer) return q || null; const ok = q.acts.every((a, k) => { if (!a || a.kind === '-' || a.kind === 'trust') return true; const e = q.me[k];
    if (a.kind === 'move') { if (!e || !e.moves) return true; const i = e.moves.findIndex(m => id(m) === id(a.move)); return i < 0 ? false : !(e.pp && e.pp[i] !== undefined && (Array.isArray(e.pp[i]) ? e.pp[i][0] : e.pp[i]) === 0); }
    const t = D.ours.find(m => like(a.to, m.n)); return !!t && t.hp > 0 && !D.mes.some(m => m && m.hp > 0 && m.pid === t.pid); }); return ok ? q : null; }
// while the party menu is open one party entry can be unreadable (#12345): if it is the only one, it is the party member nobody else is
function nameUnknown(plan, D) { const bad = D.ours.filter(e => /^#/.test(e.n)), left = (plan.party || []).map(p => String(p).replace(/@.*/, '').replace(/\{.*/, '')).filter(p => !D.ours.some(e => like(p, e.n))); if (bad.length === 1 && left.length === 1) bad[0].n = left[0]; }
function pick(plan, D, scope, said) { nameUnknown(plan, D); return usable(D, pick0(plan, D, scope, said)); }
function pick0(plan, D, scope, said, list, via) {   // scope: then-parents / helpers played earlier this fight (line.js); said: last turn's events; list, via: inside a helper
  via = via || []; for (const c of list || ordered(plan, scope)) { const hit = r => { if (c.acts.some(a => a.kind === 'steer')) return Object.assign(r, {via, steer: true}); if (c.act.kind !== 'def') return Object.assign(r, {via}); if (via.includes(c) || via.length > 8) return null; return pick0(plan, D, scope, said, helperCases(plan, c.act.line), [...via, c]); };
    if (!D.dbl) { const me = D.mes[0], foe = D.foes[0] || D.foeAct[0]; if (!me || !foe || (c.me !== '*' && !like(c.me, me.n)) || (c.foe !== '*' && !like(c.foe, foe.n))) continue; if (c.act.kind !== 'def' && c.act.kind !== 'steer' && (c.act.kind === 'send') !== D.forced) continue; if (!inR(me, c.mh) || !inR(foe, c.fh) || !conds(D, c, me, foe, said)) continue; const r = hit({c, me: [me], acts: [c.act]}); if (r) return r; continue; }
    const perms = (L, A) => { const eq = (q, e) => (q.n === 'none' ? !e || e.hp <= 0 : !!e && (q.n === '*' || like(q.n, e.n))), gone = e => !e || e.hp <= 0; return L.length < 2 ? (eq(L[0], A[0]) && gone(A[1]) ? [0] : eq(L[0], A[1]) && gone(A[0]) ? [1] : null) : eq(L[0], A[0]) && eq(L[1], A[1]) ? [0, 1] : eq(L[0], A[1]) && eq(L[1], A[0]) ? [1, 0] : null; };
    if (c.pivot) { const s = D.forced ? D.mes.findIndex((e, i) => e && e.hp > 0 && (D.need || [])[i] && (c.our[0].n === '*' || like(c.our[0].n, e.n))) : -1; if (s < 0) continue; const acts = [], me = []; acts[s] = c.act; me[s] = D.mes[s]; const r = hit({c, me, acts}); if (r) return r; continue; }
    const A = D.mes, F = D.foes, pm = perms(c.our, A), pf = perms(c.foes, F); if (!pm || !pf) continue; let ok = true;
    c.our.forEach((q, k) => { const a = c.acts[k], s = pm[k]; if (a.kind === 'trust' ? D.forced : a.kind !== 'steer' && a.kind !== 'def' && (D.forced ? (a.kind === 'send') !== !!D.need[s] : (a.kind === '-') === !!D.need[s] || a.kind === 'send')) ok = false; if (q.n !== 'none' && !inR(A[s], q.r)) ok = false; });
    if (c.our.length < 2 && D.need[1 - pm[0]]) ok = false; c.foes.forEach((q, k) => { if (q.n !== 'none' && !inR(F[pf[k]], q.r)) ok = false; });
    if (!ok || !conds(D, c, A[pm[0]], F[pf[0]], said)) continue; const acts = [], me = []; c.our.forEach((q, k) => { acts[pm[k]] = c.acts[k]; me[pm[k]] = A[pm[k]]; }); const r = hit({c, me, acts}); if (r) return r; }
  return null; }
// what to press, as a bridge (gr) command
function press(D, r) {
  const mon = t => String(t).replace(/@.*/, '').replace(/\{.*/, '');
  { const a = r.acts[0]; if (a && a.kind === 'trust') return `TRUSTED (not checked): play trust ${a.name} by hand: ${a.trust.plan}; it ends at: ${a.trust.endsText}. Then ask next again.`; }
  if (!D.dbl) { const a = r.acts[0]; return a.kind === 'send' ? `gr send ${mon(a.to)}` : a.kind === 'switch' ? `gr switch ${mon(a.to)}` : `gr "fight ${a.move}${a.mega ? ' mega' : ''}"`; }
  if (D.forced) return r.acts.map(a => a && a.kind === 'send' ? `gr send ${mon(a.to)}` : null).filter(Boolean).join('   then   ');
  const S = ['L', 'R'], part = r.acts.map((a, s) => { if (!a || a.kind === '-') return null; if (a.kind === 'switch') return `${S[s]}:switch:${mon(a.to)}`; let t = a.target; if (t && id(t) === 'ally') t = s ? 'PL' : 'PR'; else if (t && D.mes.some((e, q) => q !== s && e && e.hp > 0 && like(t, e.n)) && !D.foes.some(e => e && e.hp > 0 && like(t, e.n))) t = s ? 'PL' : 'PR'; return `${S[s]}:move:${a.move.replace(/ /g, '_')}${t ? ':' + t : ''}${a.mega ? ':mega' : ''}`; }).filter(Boolean); return `gr turn "${part.join(' ')}"`; }
const bd = D => { const f = (L, en) => L.map(e => (e && e.hp > 0 ? `${e.n} ${e.hp}/${e.mx}${e.st ? ' ' + e.st : ''}${Object.entries(e.boosts || {}).map(([k, v]) => ` ${k}${v > 0 ? '+' : ''}${v}`).join('')}` : 'none')).join(' + '); return `${f(D.mes)} vs ${f(D.foes)}${D.forced ? '  (send in)' : ''}`; };
// then cases (line.js) apply only after their parent case was played earlier this fight: next remembers its answers per .line file (a file in tmpdir).
// An answer counts as played once the board changes; another trainer party or --new starts a fresh fight; --after 12,15 names the played parents by hand.
const histFile = f => path.join(require('os').tmpdir(), 'rnbnext-' + require('crypto').createHash('md5').update(path.resolve(f)).digest('hex').slice(0, 10) + '.json');
function scopeFor(plan, f, D, A) { const g = k => { const i = A.indexOf('--' + k); return i < 0 ? null : A[i + 1]; }; if (g('after')) return {scope: g('after').split(',').map(Number).filter(Boolean), save: () => {}};
  if (!plan.thens) return {scope: [], save: () => {}}; const fight = D.theirs.map(e => e.n + ':' + e.pid).join(), here = bd(D) + JSON.stringify(D.mes.map(e => e && e.pp)); let H = null; try { H = JSON.parse(fs.readFileSync(histFile(f), 'utf8')); } catch (e) {}
  if (!H || H.fight !== fight || A.includes('--new')) H = {fight, scope: [], last: null}; if (H.last && H.last.board !== here) { H.scope = nextScope(H.scope, plan.cases.find(c => c.line === H.last.line), (H.last.via || []).map(l => plan.cases.find(c => c.line === l))); H.last = null; }
  return {scope: H.scope, save: q => { H.last = q ? {board: here, line: q.c.line, via: (q.via || []).map(c => c.line)} : null; try { fs.writeFileSync(histFile(f), JSON.stringify(H)); } catch (e) {} }}; }
// --events "flinched, me crit, Kubfu ate Iapapa, Lopunny came in, Kubfu fainted": what happened last turn, for cases that ask (line.js events)
const saidOf = t => (t || '').split(',').map(x => x.trim()).filter(Boolean).map(x => evParse(x) || ((y => y && {rd: id(y[2]), not: !!y[1]})(/^(not )?(.+?) ready$/i.exec(x))) || (console.log(`# --events: "${x}" is not an event (flinched, me|foe crit, <mon> ate <item>, <mon> came in, <mon> fainted)`), null)).filter(Boolean);
module.exports = {board, pick, press, bd, scopeFor, histFile, saidOf};
const hdr = (s, D) => { const h = require('./live').header(s, D); console.log(`party: ${h.party}\nlive: ${h.live}${h.notes.map(x => '\n# ' + x).join('')}`); };
if (require.main === module) (async () => {
  const A = process.argv.slice(2), g = k => { const i = A.indexOf('--' + k); return i < 0 ? null : A[i + 1]; }; if (!A[0]) { console.log('usage: tool/checker/next x.line [--json] [--send] [--header = print the live board as party: + live: lines for a steer file] [--capture f.jsonl] [--new = a fresh fight for then cases] [--after 12,15 = then-parents played] [--events "flinched, Kubfu ate Iapapa" = what happened last turn]'); process.exit(2); }
  const plan = parse(fs.readFileSync(A[0], 'utf8')); if (plan.errors.length) { console.log(plan.errors.join('\n')); process.exit(2); }
  if (g('capture')) { const C = require(path.join(BRIDGE(), 'capture.js')); let n = 0, bad = 0, scope = [], fight = null; for (const l of fs.readFileSync(g('capture'), 'utf8').trim().split('\n')) { const r = JSON.parse(l), s = r.hex ? C.decodeSnap(r.hex) : r.pre; if (!s || !s.inBattle) continue; const D = board(s, r.forced), fg = D.theirs.map(e => e.n + ':' + e.pid).join(); if (fg !== fight) { fight = fg; scope = []; } const q = pick(plan, D, scope); n++; { const played = r.hex ? plan.cases.find(c => c.line === r.line) : q && q.c; scope = nextScope(scope, played); } if (g('header') !== null || A.includes('--header')) { hdr(s, D); console.log(`   (${bd(D)}; played: ${r.verb})`); continue; }
      if (r.hex) { const want = r.line || 0, got = q && !q.steer ? q.c.line : 0; if (want !== got) { bad++; console.log(`DIFFERENT: rom ${want} next ${got}  ${bd(D)}`); } } else console.log(`${bd(D)}\n   ${q ? `line ${q.c.line}: ${q.c.text}\n   ${press(D, q)}` : 'STEER'}   (played: ${r.verb})`); } if (n && bad >= 0) console.log(`${n} boards, ${bad} different`); return; }
  const {connect} = require(path.join(BRIDGE(), 'client.js')), C = require(path.join(BRIDGE(), 'capture.js')), B = await connect();
  const s = C.decodeSnap(await B.cmd(C.snapLine(), 4000)); if (!s.inBattle) { console.log('not in a battle'); process.exit(3); } const D = board(s, A.includes('--send')); if (A.includes('--header')) { hdr(s, D); await B.close(); return setTimeout(() => process.exit(0), 60); } const said = saidOf(g('events')), sc = scopeFor(plan, A[0], D, A), q = pick(plan, D, sc.scope, said); sc.save(q);
  const rdNote = plan.cases.some(c => c.conds.some(x => x.rd)) && D.mes.some(e => e && e.prot) && !said.some(x => x.rd) ? 'our mon used Protect since it came in: counted as not ready; if it did anything else last turn, rerun with --events "<move> ready"' : '';
  const evNote = rdNote ? rdNote : plan.events && g('events') === null ? 'this line asks about last turn\'s events: rerun with --events "flinched, Kubfu ate Iapapa, Lopunny came in" (what happened; "" = nothing)' : '';
  if (A.includes('--json')) console.log(JSON.stringify({board: bd(D), line: q ? q.c.line : 0, text: q ? q.c.text : 'steer', press: q && !q.steer ? press(D, q) : null, steer: !!(q && q.steer) || undefined, via: q ? (q.via || []).map(c => c.line) : [], note: evNote || undefined})); else console.log(`board: ${bd(D)}\n${q && q.steer ? `STEER by case ${q.c.line}: ${q.c.text} (a deliberate steer: press nothing; freeze)` : q ? `case ${q.c.line}${(q.via || []).length ? ` (helper ${q.c.helper}, called by line ${q.via[0].line})` : ''}: ${q.c.text}\npress: ${press(D, q)}` : 'STEER: no case covers this board. Press nothing; freeze.'}${evNote ? '\n# ' + evNote : ''}`);
  await B.close(); setTimeout(() => process.exit(q ? 0 : 4), 60); })().catch(e => { console.error('next: ' + e.message + ' (press nothing; read the card by hand or freeze)'); process.exit(3); });
