// --tree: the checker's case graph as a branch tree: every decision point (node), what can happen there (edges), what no case covers yet (goals),
// and the likeliest concrete path to each death (traces). Text, or JSON with --json (schema line-tree/1: docs/design/line_tree_schema.md).
// Loaded by prove.js (treeRun) with x = prove()'s result plus its context; it only reads the graph and replays single steps to describe them.
'use strict';
const crypto = require('crypto'), LIN = require('./line');
const BAR = 0.001;   // coverage bar: an uncovered branch at 0.1% of fights or more is an error (CLAUDE.md "no STOPs on cards")

module.exports = async function tree(x, print, opt) {
  const T0 = Date.now(), {NAMES, N1, PLAN, MODE} = x, MAXHP = x.MAXHP, json = !!opt.json, file = opt.file || null;
  if (x.DBL) { print(json ? JSON.stringify({schema: 'line-tree/1', error: 'DOUBLES', errors: ['--tree is singles only for now (line-tree/1)']}) : '--tree is singles only for now'); return; }
  const pc = x.pc, isFoe = i => i >= N1, nm = i => NAMES[i], OA = x.OUT;   // OA: the outs' accessors (prove.js outrec.js: an out may be a record)
  const idxOf = n => { const i = NAMES.slice(0, N1).indexOf(n); return i >= 0 ? i : NAMES.length; };
  const fidxOf = n => { const i = NAMES.slice(N1).indexOf(n); return i >= 0 ? N1 + i : -1; };
  const hull = (a, b) => (a ? [Math.min(a[0], b[0]), Math.max(a[1], b[1])] : b.slice());
  const hpOfCase = c => c.box.map((b, i) => { let lo = 1e9, hi = -1; for (const q of c.parts || []) if (q.w > 0) { lo = Math.min(lo, q.h[i]); hi = Math.max(hi, q.h[i]); } return hi >= 0 ? [lo, hi] : b.slice(); });
  const rg = (r, i) => (r[1] === 0 ? 'fainted' : r[0] === r[1] ? '' + r[0] : r[0] + '-' + r[1]);
  const rgCase = (r, i) => (r[1] === 0 ? 'fainted' : r[0] === MAXHP[i] ? 'full' : r[0] === r[1] ? '' + r[0] : r[0] + '-' + r[1]);   // HP the way a case writes it
  const inBox = (h, b) => b.every((z, i) => h[i] >= z[0] && h[i] <= z[1]);
  // the dex (names of items, abilities, move effects) from any restored battle
  const restore = snap => { if (x.SN.restoreFast) return x.SN.restoreFast(snap); const ps = x.PARSED.get(snap) || JSON.parse(snap); return x.SN.restore(Object.assign({}, ps, {log: ps.log.slice()})); };   // restoreFast: a copy of the snapshot's cached template, the same battle
  const levels = x.LEVELS, steps = x.steps, root = levels[1] && levels[1][0];
  if (!root) { print(json ? JSON.stringify({schema: 'line-tree/1', error: 'EMPTY', errors: ['nothing to show']}) : 'nothing to show'); return; }
  const dex = restore(root.snap).dex, moveName = m => { const q = dex.moves.get(m); return q && q.exists ? q.name : m; };
  const evWords = t => ({f: t.n === 'me' ? 'flinched' : `${t.n} flinched`, c: `${t.side} crit`, a: `${t.n} ate${t.item ? ' ' + t.item : ''}`, i: `${t.n} came in`, k: `${t.n} fainted`})[t.ev];
  // which line decides at a node: an if / then line, a helper's line (and the line that called it), a top-level case; repeat = the same case as the step
  // before, or the parent case repeating because none of its if lines matched
  const decided = (n, from) => { const c = n.c, cl = c.cl; if (!c.fact || !cl) return {kind: 'goal', line: cl && cl.acts.some(a => a.kind === 'steer') ? cl.line : null, helper: null, via: (c.via || [])[0] ? c.via[0].line : null, goal: n.goal ? n.goal.id : null, repeat: false};
    const via = (c.via || [])[0], repeat = !!(from && (from.c.cl === cl || (c.scope || []).includes(cl.line))); if (cl.helper) return {kind: 'helper', line: cl.line, helper: cl.helper, via: via ? via.line : null, goal: null, repeat};
    return {kind: cl.then != null ? 'if' : repeat ? 'repeat' : 'case', line: cl.line, helper: null, via: via ? via.line : null, goal: null, repeat}; };
  const decidedText = q => (!q ? '' : q.kind === 'goal' ? `GOAL ${q.goal}${q.line ? ` (planned steer, line ${q.line})` : ''}` : q.kind === 'helper' ? `helper ${q.helper}: ${q.line}${q.via ? ` (called by ${q.via})` : ''}` : q.kind === 'if' ? `if ${q.line}${q.repeat ? ' again' : ''}` : q.kind === 'repeat' ? `line ${q.line} again` : `line ${q.line}`);
  const actText = n => { const a = n.c.fact; if (!a) return null; const m = /^(move|switch) (.*?)( mega)?$/.exec(a); return !m ? a : m[1] === 'switch' ? (n.c.d.forced ? 'send ' : 'switch ') + m[2] : (m[2] === 'recharge' ? 'Recharge' : moveName(m[2])) + (m[3] ? ' mega' : '') + (n.c.auto ? ' (automatic)' : ''); };   // automatic: the game plays the turn (prove.js autoAct)

  // ---------- nodes: one per decision point (a case of the checker after its split by the plan's cases) ----------
  const nodes = [], byCase = new Map(), piecesOf = new Map();
  for (let s = 1; s <= steps; s++) for (const c of levels[s] || []) { const pre = c.src || c; if (!piecesOf.has(pre)) piecesOf.set(pre, []); piecesOf.get(pre).push(c); }
  for (let s = 1; s <= steps; s++) {
    const L = (levels[s] || []).slice().sort((a, b) => b.p - a.p);
    for (const c of L) { const n = {c, step: s, p: c.p, hp: hpOfCase(c), out: [], in: []}; byCase.set(c, n); nodes.push(n); } }
  nodes.forEach((n, k) => { n.id = 'n' + (k + 1); });
  const openSet = new Set(x.cases || []);

  // ---------- labels on a path -> events ----------
  const SEC = (move, chance) => { const m = dex.moves.get(move); const s = m && m.exists ? [...(m.secondaries || []), ...(m.secondary ? [m.secondary] : [])].find(q => q.chance === chance) || (m.self && m.self.chance === chance ? {self: m.self} : null) : null;
    if (!s) return 'effect'; if (s.volatileStatus) return s.volatileStatus; if (s.status) return {par: 'paralysis', brn: 'burn', psn: 'poison', tox: 'bad poison', slp: 'sleep', frz: 'freeze'}[s.status] || s.status;
    const b = s.boosts || (s.self && s.self.boosts); if (b) return Object.entries(b).map(([k, v]) => `${s.self ? 'own ' : ''}${k} ${v > 0 ? '+' : ''}${v}`).join(' '); return 'effect'; };
  const aiPick = o => { for (const l of o.why || []) { const m = /^AI (?!sends |coin )(.+?)(?: \d+(?:\.\d+)?%)?$/.exec(l); if (m) return m[1]; } return null; };
  const evOf = (o, foeName) => (o.why || []).map(l => { let m;
    if ((m = /^AI sends (.+)$/.exec(l))) return `${PLAN.trainer.split(' ').pop()} sends ${m[1]}`;
    if ((m = /^AI (?!coin )(.+?)(?: \d+(?:\.\d+)?%)?$/.exec(l))) return `${foeName} ${m[1]}`;
    if ((m = /^(.+) secondary (\d+)%$/.exec(l))) return `${m[1]} ${SEC(m[1], +m[2])} (${m[2]}%)`;
    if ((m = /^(.+) crit$/.exec(l))) return `${m[1]} crit`;
    if ((m = /^(.+) misses$/.exec(l))) return `${m[1]} missed`;
    if (/^AI coin|^die |^roll /.test(l)) return null; return l; }).filter(Boolean);

  // ---------- one replayed step -> what happened, in order ----------
  // what the fight's perish counts come from (a replay has the mons' names only: read off the fight's first position, once)
  let PERISH = ''; const perishBy = () => { if (!PERISH) { try { PERISH = LIN.perishCause(x.mons(x.SN.restore(nodes[0].c.snap))); } catch (e) { PERISH = 'perish count'; } } return PERISH; };
  function readLog(r, hp0) {
    const lines = []; for (let i = 0; i < r.log.length; i++) { const l = r.log[i]; if (l.startsWith('|split|')) { if (r.log[i + 1] !== undefined) lines.push(r.log[i + 1]); i += 2; continue; } lines.push(l); }
    const all = x.mons(r.bat), who = s => { const m = /^(p[12])[a-z]?: (.*)$/.exec(s || ''); if (!m) return -1; return all.findIndex(p => p.side.id === m[1] && p.name === m[2]); };
    const hp = hp0.slice(), beats = []; let cur = null, crit = false;
    // what the game says on screen that is not a hit (user, 2026-12-20: "Tailwind petered out", confusion): whose side a side condition is on, the weather
    const ourSide = isFoe(all.findIndex(p => p.side.id === 'p1')) ? 'p2' : 'p1', sideOf = s => (/^(p[12])/.exec(s || '') || [])[1] === ourSide ? 'our' : 'their';
    const plain = s => String(s || '').replace(/^(move|ability|item): /, ''), fromOf = from => (from || '').replace(/^\[from\]\s*(item: |ability: |move: )?/, '');
    let wx = '';
    for (const l of lines) { const p = l.split('|'), t = p[1], from = p.find(q => q && q.startsWith('[from]')), hv = s => { const m = /^(\d+)/.exec(s || ''); return m ? +m[1] : null; };
      if (t === 'move') { cur = {by: who(p[2]), move: p[3]}; crit = false; beats.push({k: 'move', by: cur.by, move: p[3], target: who(p[4]), miss: p.includes('[miss]')}); }
      else if (t === 'cant') { beats.push({k: 'cant', who: who(p[2]), why: p[3]}); cur = null; }
      else if (t === '-crit') crit = true;
      else if (t === '-miss') beats.push({k: 'miss', by: who(p[2])});
      else if (t === '-damage') { const i = who(p[2]), h = hv(p[3]); if (i < 0 || h === null) continue; const d = hp[i] - h; hp[i] = h;
        if (!from && cur) beats.push({k: 'hit', by: cur.by, move: cur.move, target: i, dmg: d, hp: h, crit}); else beats.push({k: 'chip', target: i, dmg: d, hp: h, from: (from || '').replace(/^\[from\]\s*(item: |ability: )?/, '')}); crit = false; }
      else if (t === '-heal') { const i = who(p[2]), h = hv(p[3]); if (i < 0 || h === null) continue; beats.push({k: 'heal', target: i, amt: h - hp[i], hp: h, from: (from || '').replace(/^\[from\]\s*(item: |ability: )?/, '')}); hp[i] = h; }
      else if (t === 'faint') beats.push({k: 'faint', who: who(p[2])});
      else if (t === 'switch' || t === 'drag') { const i = who(p[2]); if (i >= 0) { const h = hv(p[4]); if (h !== null) hp[i] = h; beats.push({k: 'in', who: i}); } }
      else if (t === '-status') beats.push({k: 'status', who: who(p[2]), s: p[3]});
      else if (t === '-curestatus') beats.push({k: 'cure', who: who(p[2]), s: p[3]});
      else if (t === '-boost' || t === '-unboost') beats.push({k: 'boost', who: who(p[2]), stat: p[3], n: (t === '-boost' ? 1 : -1) * +p[4]});
      else if (t === '-enditem') beats.push({k: 'item', who: who(p[2]), item: p[3], eaten: p.includes('[eat]'), lost: from && /Knock Off|Thief|Covet|Incinerate|Bug Bite|Pluck/.test(from) ? fromOf(from) : ''});
      else if (t === '-start' && /^perish\d$/.test(p[3]) && !p.includes('[silent]')) beats.push({k: 'perish', who: who(p[2]), n: +p[3].slice(6), by: perishBy()});
      else if (t === '-start' && p[3] !== 'typechange' && !p.includes('[silent]')) beats.push({k: 'start', who: who(p[2]), what: plain(p[3]), fatigue: p.includes('[fatigue]')});
      else if (t === '-end' && who(p[2]) >= 0 && !p.includes('[silent]')) beats.push({k: 'end', who: who(p[2]), what: plain(p[3])});
      else if (t === '-activate' && who(p[2]) >= 0 && /^(confusion|move: (Protect|Endure)|ability: (Disguise|Ice Face)|item: (Focus Band|Quick Claw))$/.test(p[3] || '')) beats.push({k: 'act', who: who(p[2]), what: plain(p[3])});
      else if (t === '-ability' && p[3] === 'Sturdy' && who(p[2]) >= 0) beats.push({k: 'act', who: who(p[2]), what: 'Sturdy'});   // (Sturdy's hold is an -ability line)
      else if (t === '-sideend') beats.push({k: 'side', side: sideOf(p[2]), what: plain(p[3]), from: fromOf(from)});
      else if (t === '-weather') { const w = {RainDance: 'rain', SunnyDay: 'sun', Sandstorm: 'sandstorm', Hail: 'hail', Snow: 'snow', DesolateLand: 'harsh sun', PrimordialSea: 'heavy rain', DeltaStream: 'strong winds'}[p[2]] || p[2];
        if (p.includes('[upkeep]')) wx = w; else if (p[2] === 'none') { beats.push({k: 'weather', what: wx || 'the weather', end: true}); wx = ''; } else { beats.push({k: 'weather', what: w, from: fromOf(from)}); wx = w; } }
      else if (t === '-fieldend') beats.push({k: 'field', what: plain(p[2]), end: true});
      else if (t === '-fieldstart' && from) beats.push({k: 'field', what: plain(p[2]), from: fromOf(from)});
      else if (t === '-mega') beats.push({k: 'mega', who: who(p[2])});
      else if (t === '-clearallboost') beats.push({k: 'haze'});
      else if (t === '-fail' || t === '-immune') beats.push({k: 'fail', who: who(p[2])}); }
    const rolls = (r.ev || []).filter(e => e.roll !== undefined); let k = 0;   // damage rolls, in the order of the hits
    for (const b of beats) if (b.k === 'hit' && rolls[k] && rolls[k].roll === b.target && rolls[k].by === b.by) { b.lo = rolls[k].lo; b.hi = rolls[k].hi; k++; }
    const acts = beats.filter(b => b.k === 'move' || b.k === 'cant'), sides = new Set(acts.map(b => (isFoe(b.by >= 0 ? b.by : b.who) ? 'foe' : 'me')));
    return {beats, hp, first: sides.size > 1 ? (isFoe(acts[0].by >= 0 ? acts[0].by : acts[0].who) ? 'foe' : 'me') : null}; }
  // beats -> one line; exact = the replayed numbers (traces), else damage ranges over the rolls of the path (edges)
  function sayBeats(L, exact) { const out = []; let i = 0;
    while (i < L.length) { const b = L[i];
      if (b.k === 'move') {   // the move with what belongs to it: its hits, a miss or failure, items it set off (Focus Sash), stat changes it made
        const hits = [], notes = [], bs = []; let j = i + 1, miss = b.miss, fail = false;
        for (; j < L.length; j++) { const q = L[j];
          if (q.k === 'hit' && q.by === b.by && q.move === b.move) hits.push(q); else if (q.k === 'miss') miss = true; else if (q.k === 'fail') fail = true;
          else if (q.k === 'item') { if (q.lost) notes.push(`${nm(q.who)} ${q.item} lost`); else if (!q.eaten) notes.push(`${nm(q.who)} ${q.item}`); } else if (q.k === 'boost' && (q.who === b.by || q.who === b.target)) bs.push(`${q.who === b.by ? '' : nm(q.who) + ' '}${q.stat} ${q.n > 0 ? '+' : ''}${q.n}`); else break; }
        let s = `${nm(b.by)} ${b.move}`;
        if (miss) s += ' misses'; else if (fail && !hits.length) s += ' fails';
        else if (hits.length) { const dm = h => (exact || h.lo === undefined ? '' + h.dmg : h.lo === h.hi ? '' + h.lo : h.lo + '-' + h.hi) + (h.crit ? ' crit' : '');
          const same = hits.every(h => dm(h) === dm(hits[0])); s += ' ' + (same && hits.length > 1 ? dm(hits[0]) + ' x' + hits.length : hits.map(dm).join(', ')); if (exact) s += ` (${nm(hits[0].target)} ${hits[hits.length - 1].hp})`; }
        if (bs.length) s += ` (${bs.join(', ')})`; if (notes.length) s += ` [${notes.join(', ')}]`;
        out.push(s); i = j; continue; }
      if (b.k === 'cant') out.push(`${nm(b.who)} ${b.why === 'flinch' ? 'flinches' : b.why === 'slp' ? 'is asleep' : b.why === 'par' ? 'is fully paralyzed' : b.why === 'frz' ? 'is frozen' : b.why === 'recharge' ? 'must recharge' : "can't move (" + b.why + ')'}`);
      else if (b.k === 'hit') out.push(`${nm(b.target)} takes ${b.dmg}`);
      else if (b.k === 'chip') out.push(`${nm(b.target)} ${b.dmg > 0 ? '-' + b.dmg : '+' + -b.dmg} ${b.from ? '(' + b.from + ')' : ''}${exact ? ' -> ' + b.hp : ''}`.trim());
      else if (b.k === 'heal') out.push(`${nm(b.target)} ${b.from || 'heals'} +${b.amt}${exact ? ' -> ' + b.hp : ''}`);
      else if (b.k === 'faint') out.push(`${nm(b.who)} faints`);
      else if (b.k === 'in') out.push(`${nm(b.who)} comes in`);
      else if (b.k === 'status') out.push(`${nm(b.who)} ${{par: 'paralyzed', brn: 'burned', psn: 'poisoned', tox: 'badly poisoned', slp: 'asleep', frz: 'frozen'}[b.s] || b.s}`);
      else if (b.k === 'cure') out.push(`${nm(b.who)} ${b.s === 'slp' ? 'wakes up' : 'cured of ' + b.s}`);
      else if (b.k === 'boost') out.push(`${nm(b.who)} ${b.stat} ${b.n > 0 ? '+' : ''}${b.n}`);
      else if (b.k === 'perish') out.push(`${nm(b.who)} ${b.n === 3 ? b.by.replace('perish count', 'perish count 3') : 'perish count ' + b.n}`);
      else if (b.k === 'start') out.push(`${nm(b.who)} ${b.what === 'confusion' ? 'confused' + (b.fatigue ? ' (fatigue)' : '') : b.what + ' starts'}`);
      else if (b.k === 'end') out.push(`${nm(b.who)} ${b.what === 'confusion' ? 'snaps out of confusion' : b.what + ' ends'}`);
      else if (b.k === 'act') out.push(`${nm(b.who)} ${{confusion: 'is confused', Protect: 'protects itself', Endure: 'endures the hit', Sturdy: 'hangs on (Sturdy)', 'Focus Band': 'hangs on (Focus Band)', 'Quick Claw': 'moves first (Quick Claw)', Disguise: 'Disguise busted', 'Ice Face': 'Ice Face breaks'}[b.what] || b.what}`);
      else if (b.k === 'side') out.push(`${b.side} ${b.what} ${/^(Stealth Rock|Spikes|Toxic Spikes|Sticky Web)$/.test(b.what) ? 'cleared' + (b.from ? ' (' + b.from + ')' : '') : 'ends'}`);
      else if (b.k === 'weather') out.push(b.end ? `${b.what} ends` : `${b.what} starts${b.from ? ' (' + b.from + ')' : ''}`);
      else if (b.k === 'field') out.push(b.end ? `${b.what} ends` : `${b.what} starts${b.from ? ' (' + b.from + ')' : ''}`);
      else if (b.k === 'mega') out.push(`${nm(b.who)} mega evolves`);
      else if (b.k === 'haze') out.push('all stat changes are gone');
      else if (b.k === 'item' && b.lost) out.push(`${nm(b.who)} ${b.item} lost`);
      else if (b.k === 'fail') out.push(`${b.who >= 0 ? nm(b.who) + ': ' : ''}it failed`);
      else if (b.k === 'miss') out.push('miss');
      // 'item' beats: the heal or the switch they cause says it already
      i++; }
    return out.join('; '); }

  // ---------- edges: the outcomes of each node, grouped by where they lead ----------
  const edges = [], ENT = new Map(), entryId = e => { if (!ENT.has(e)) ENT.set(e, ENT.size + 1); return ENT.get(e); };
  for (const n of nodes) { const c = n.c; if (!c.fact || !c.outs) continue; const G = new Map();
    const add = (end, to, o, p) => { const k = end + '|' + (to ? to.id : end === 'cut' && o.to ? 'x' + entryId(o.to) : ''); let e = G.get(k); if (!e) G.set(k, e = {from: n, to, end, p: 0, outs: []}); e.p += p; e.outs.push([o, p]); };
    for (const o of c.outs) { const p = MODE === 'any' ? 1 : o.p; if (!(p > 0)) continue;
      if (o.end === 'WIN') { add('win', null, o, p); continue; } if (o.end === 'LOSS') { add('loss', null, o, p); continue; }
      const kid = o.to && o.to.kid; if (!kid) { add('cut', null, o, p); continue; } const ps = piecesOf.get(kid);
      if (!ps || !ps.length) { add(openSet.has(kid) ? 'open' : 'cut', null, o, p); continue; }
      if (ps.length === 1) { add('turn', byCase.get(ps[0]), o, p); continue; }
      const pts = (x.ptsOf ? x.ptsOf(o.parts) : o.parts) || [], tot = pts.reduce((a, q) => a + q.w, 0);
      for (const q of ps) { const sh = tot > 0 ? pts.reduce((a, z) => a + (inBox(z.h, q.box) ? z.w : 0), 0) / tot : q.p / ps.reduce((a, z) => a + z.p, 0); if (sh > 0) add('turn', byCase.get(q), o, p * sh); } }
    const cut = MODE === 'model' && x.cutOf ? x.cutOf(c) : 0; if (cut > 0) { const e = {from: n, to: null, end: 'cut', p: cut, outs: [], rare: true}; G.set('rare', e); }
    for (const e of [...G.values()].sort((a, b) => b.p - a.p)) { e.id = 'e' + (edges.length + 1); edges.push(e); n.out.push(e); if (e.to) e.to.in.push(e); }
    n.lost = n.p - n.out.reduce((a, e) => a + e.p, 0); }

  // ---------- what each edge says: its ways (paths by events), the likeliest replayed ----------
  for (const e of edges) { const n = e.from, c = n.c, foeName = nm(c.d.foe);
    const W = new Map(); for (const [o, p] of e.outs) { const ev = evOf(o, foeName), k = ev.join('|'); let w = W.get(k); if (!w) W.set(k, w = {p: 0, events: ev, best: null, bp: -1, outs: []}); w.p += p; w.outs.push(o); if (p > w.bp) { w.bp = p; w.best = o; } }
    e.paths = [...W.values()].sort((a, b) => b.p - a.p); e.events = e.paths.length ? e.paths[0].events : [];
    { const A = new Map(); for (const [o, p] of e.outs) { const a = aiPick(o); if (a) A.set(a, (A.get(a) || 0) + p); } e.picks = [...A].map(([move, p]) => ({move, p: p / e.p})).sort((a, b) => b.p - a.p); }
    e.sends = []; { const S = new Map(); for (const [o, p] of e.outs) for (const l of o.why || []) { const m = /^AI sends (.+)$/.exec(l); if (m) S.set(m[1], (S.get(m[1]) || 0) + p); } for (const [k, p] of S) e.sends.push({mon: fidxOf(k), name: k, p: p / e.p}); e.sends.sort((a, b) => b.p - a.p); }
    const dead = new Map(); for (const [o, p] of e.outs) for (const d of o.nd || []) if (d !== 'LOSS') dead.set(d, (dead.get(d) || 0) + p); e.dead = dead; e.reads = []; }
  // the node facts below (the turn; Speed, item and ability of the two mons in) come from the worker pool too, asked now so that they run alongside
  const FXP = x.factsMany(nodes.filter(n => n.c.d).map(n => [n.c.snap, n.c.cid, [n.c.d.me, n.c.d.foe]]));
  // replay the likeliest way of each of the (at most 4) likeliest path kinds: the text, the damage, who moved first; then, for an edge with a death
  // none of them shows, its likeliest death. Every edge's replays go to x.replayMany at once (the worker pool), in the order of the edges
  const rq = (e, o) => [e.from.c.snap, OA.FROMLO(o), OA.PT(o), e.from.c.fact, null, false, e.from.c.cid], h0Of = o => OA.FROMLO(o);
  { const ask = []; for (const e of edges) for (const w of e.paths.slice(0, 4)) ask.push([e, w.best, w]); const got = await x.replayMany(ask.map(([e, o]) => rq(e, o))); ask.forEach(([e, o, w], i) => { if (got[i]) e.reads.push(Object.assign(readLog(got[i], h0Of(o)), {o, w})); }); }
  { const ask = []; for (const e of edges) if (e.dead.size && !e.reads.some(rd => rd.beats.some(b => b.k === 'faint' && !isFoe(b.who)))) { const o = e.outs.filter(([q]) => q.nd && q.nd.length).reduce((a, b) => (b[1] > a[1] ? b : a), [null, -1])[0]; if (o) ask.push([e, o]); }
    const got = await x.replayMany(ask.map(([e, o]) => rq(e, o))); ask.forEach(([e, o], i) => { if (got[i]) e.reads.push(Object.assign(readLog(got[i], h0Of(o)), {o, w: null})); }); }
  for (const e of edges) { const dead = e.dead;
    const R = e.reads[0]; e.text = R ? sayBeats(R.beats, false) : e.rare ? 'branches too rare to follow' : e.events.join('; '); e.first = R ? R.first : null;
    e.hits = R ? R.beats.filter(b => b.k === 'hit').map(b => ({by: b.by, target: b.target, move: b.move, dmg: b.lo === undefined ? [b.dmg, b.dmg] : [b.lo, b.hi], crit: !!b.crit, ko: b.hp === 0})) : [];
    e.deaths = [...dead.keys()].map(d => { const i = idxOf(d); let by = null, crit = false; for (const rd of e.reads) { const f = rd.beats.findIndex(b => b.k === 'faint' && b.who === i); if (f < 0) continue; for (let k = f - 1; k >= 0; k--) { const b = rd.beats[k]; if (b.k === 'perish' && b.n === 0 && b.who === i) { by = b.by; break; } if (b.k === 'hit' && b.target === i) { by = `${nm(b.by)} ${b.move}`; crit = !!b.crit; break; } if (b.k === 'chip' && b.target === i) { by = b.from || 'chip damage'; break; } } if (by) break; }
      return {mon: i, name: d, by: by || 'unknown', crit, sack: x.isSack(d), p: dead.get(d)}; });
    const o0 = e.outs.length ? e.outs.reduce((a, b) => (b[1] > a[1] ? b : a))[0] : null;
    if (o0 && o0.me) { const mi = idxOf(o0.me.split(' + ')[0]), fi = fidxOf(o0.foe.split(' + ')[0]); let hm = null, hf = null; for (const [o] of e.outs) { if (mi < NAMES.length) hm = hull(hm, [OA.BXL(o, mi), OA.BXH(o, mi)]); if (fi >= 0) hf = hull(hf, [OA.BXL(o, fi), OA.BXH(o, fi)]); }
      const clip = (r, i) => (r && e.to ? [Math.max(r[0], e.to.c.box[i][0]), Math.min(r[1], e.to.c.box[i][1])] : r);   // an outcome split between nodes: this node's part
      e.after = {me: mi < NAMES.length ? {mon: mi, name: nm(mi), hp: clip(hm, mi)} : null, foe: fi >= 0 ? {mon: fi, name: nm(fi), hp: clip(hf, fi)} : null}; } else e.after = null;
    // each replayed way on its own (2026-12-20): its text, and the HP it starts from and ends at for the two mons of each end, so that "how you
    // get here" can tell the ways of an edge apart (a crit on this turn may be the only way the next turn's death happens: then the route shows the crit)
    const ends = [e.from.c.d ? [e.from.c.d.me, e.from.c.d.foe] : [], e.to && e.to.c.d ? [e.to.c.d.me, e.to.c.d.foe] : []];
    for (const w of e.paths) { const rd = e.reads.find(r => r.w === w); if (rd) { w.text = sayBeats(rd.beats, false); }
      const span = (ids, lo, hi, clipTo) => ids.filter(i => i >= 0 && i < NAMES.length).map(i => { let r = null; for (const o of w.outs) r = hull(r, [lo(o, i), hi(o, i)]); if (r && clipTo) r = [Math.max(r[0], clipTo[i][0]), Math.min(r[1], clipTo[i][1])]; return r ? [i, r[0], r[1]] : null; }).filter(Boolean);
      w.from = span(ends[0], OA.FRL, OA.FRH, null); w.hp = e.to ? span(ends[1], OA.BXL, OA.BXH, e.to.c.box) : []; } }

  // ---------- node facts: Speed order, items, the AI's picks ----------
  const FX = await FXP; let fk = 0;   // per node with a situation: {turn, mons: [me, foe] as {spe, item, ability} | null} | null (no battle)
  for (const n of nodes) { const c = n.c, d = c.d; if (!d) continue; const F = FX[fk++];
    n.turn = F ? F.turn : null;
    const mon = i => { const p = F ? F.mons[i === d.me ? 0 : 1] : null, st = d.status[i] && d.status[i] !== 'fnt' ? d.status[i] : '', B = i === d.me ? d.boosts.me : i === d.foe ? d.boosts.foe : {}, spe = p ? p.spe : null;
      return {mon: i, name: nm(i), hp: n.hp[i], max: MAXHP[i], status: st, boosts: Object.fromEntries(Object.entries(B || {}).filter(z => z[1])), spe, item: p && p.item ? dex.items.get(p.item).name : null, ability: p ? dex.abilities.get(p.ability).name : null}; };
    n.me = mon(d.me); n.foe = mon(d.foe); n.mons = NAMES.map((_, i) => ({mon: i, name: nm(i), hp: n.hp[i], status: d.status[i] && d.status[i] !== 'fnt' ? d.status[i] : ''}));
    const fx = (d.fx || []).map(f => { const m = /^(\d+):(.*)$/.exec(f); return m ? `${nm(+m[1])} ${m[2]}` : f; }); if (d.web) fx.push('web'); if (d.fweb) fx.push('foe web'); if (d.rocks) fx.push('rocks'); fx.push(...require('./line').hzTags(d)); n.field = fx;
    // the AI's picks: the paths' AI labels, weighted
    const A = new Map(); let tot = 0; for (const e of n.out) for (const [o, p] of e.outs) { const a = aiPick(o); if (!a) continue; A.set(a, (A.get(a) || 0) + p); tot += p; }
    n.ai = [...A].map(([move, p]) => ({move, p: p / tot})).sort((a, b) => b.p - a.p);
    // who acts first
    const tr = (d.fx || []).includes('trick room'), act = c.fact || '', mm = /^move (.*?)( mega)?$/.exec(act), ours = mm ? dex.moves.get(mm[1]) : null, op = ours && ours.exists ? ours.priority : 0;
    const why = []; let w = null;
    if (d.forced) w = null; else if (/^switch/.test(act)) { w = 'me'; why.push('a switch goes first'); }
    else if (n.me.spe !== null && n.foe.spe !== null) { const a = n.me.spe, b = n.foe.spe; w = a === b ? 'tie' : (a > b) !== tr ? 'me' : 'foe'; if (op > 0) w = 'me'; if (op < 0) w = 'foe';
      why.push(`${n.foe.name} ${b} ${a === b ? '=' : a > b ? '<' : '>'} ${n.me.name} ${a}${tr ? ' (Trick Room: slower first)' : ''}`); if (op) why.push(`${moveName(mm[1])} ${op > 0 ? '+' : ''}${op}`);
      for (const q of n.ai) { const m = dex.moves.get(q.move); if (m && m.exists && m.priority !== op && m.priority !== 0) why.push(`${m.name} ${m.priority > 0 ? '+' : ''}${m.priority}`); } }
    n.first = {who: w, why: why.join('; ')};
    // the last-turn events that some case here asks about, and which of them held (they are the same for every fight in the node)
    if (PLAN.events) { const ix = q => x.monIx(d, q, true); n.events = LIN.evTests(PLAN, c.scope).filter(t => LIN.evHolds(t, c.evt, ix, N1)).map(evWords); } else n.events = null;
    // damage seen here, per attacker and move (non-crit), and hits to KO at this node's HP
    const H = new Map(); for (const e of n.out) for (const rd of e.reads || []) for (const b of rd.beats) if (b.k === 'hit' && !b.crit && b.lo !== undefined) { const k = b.by + '|' + b.move + '|' + b.target; H.set(k, hull(H.get(k), [b.lo, b.hi])); }
    n.dmg = [...H].map(([k, r]) => { const [by, move, t] = k.split('|'); return {by: +by, move, target: +t, dmg: r}; }); }

  // ---------- goals: the STEER rows (same grouping as the report) ----------
  const G = x.steerGroups();   // the report's own STEER rows (prove.js), so goals and STEER always match
  for (const g of G.values()) { g.nodes = [...new Set(g.fs.map(f => byCase.get(f.cs)).filter(Boolean))]; g.reason = g.fs[0].why[0] === 'steer' ? null : g.fs[0].why[0]; }
  const goals = [...G.values()].filter(g => g.nodes.length).sort((a, b) => b.p - a.p); goals.forEach((g, k) => { g.id = 'g' + (k + 1); for (const n of g.nodes) n.goal = g; });
  const gask = []; for (const g of goals) { const n0 = g.nodes.reduce((a, b) => (b.p > a.p ? b : a)), d = n0.c.d; g.d = d; g.n0 = n0; g.forced = !!d.forced; g.afterDeath = !x.alive(n0.c);
    g.conds = g.st.split(', ').filter(s => s && s !== 'send' && !/^!! /.test(s) && !/^steer by line /.test(s) && !/ fnt$/.test(s));
    { const cu = /cannot use (.+) here$/.exec(g.reason || ''); if (cu) g.conds.push('no ' + cu[1] + ' left'); }   // out of PP: the suggested case says so
    const fx = (d.fx || []).filter(f => !/^\d+:no item$/.test(f) && g.nodes.every(q => (q.c.d.fx || []).includes(f))).map(f => { const m = /^(\d+):(.*)$/.exec(f); return m ? `${+m[1] === d.me ? 'me' : +m[1] === d.foe ? 'foe' : nm(+m[1])} ${m[2]}` : f; }); g.conds.push(...fx);   // field facts true in every node of the goal
    const pin = n0.in.slice().sort((a, b) => b.p - a.p)[0]; g.parentCase = pin && pin.from.c.cl ? pin.from.c.cl.line : null;
    g.stub = `${nm(d.me)} ${rgCase(g.box[d.me], d.me)} vs ${nm(d.foe)} ${rgCase(g.box[d.foe], d.foe)}${g.conds.length ? ' if ' + g.conds.join(', ') : ''} -> ${d.forced ? 'send ' : ''}`;
    g.ai = null; if (d.forced) g.ai = []; else if (d.moves && d.moves.length) { const pts = (n0.c.parts || []).slice().sort((a, b) => b.w - a.w).slice(0, 4); for (const q of pts.length ? pts : [{h: n0.c.box.map(b => b[0]), w: 1}]) gask.push([g, q]); } }
  // the AI's odds there: the goal's likeliest HP points replayed with our first move (every goal's at once, x.replayMany)
  { const got = await x.replayMany(gask.map(([g, q]) => [g.n0.c.snap, q.h, [], 'move ' + g.d.moves[0], null, false, g.n0.c.cid])), GA = new Map();
    gask.forEach(([g, q], i) => { const r = got[i], a = r && r.rec.find(z => z.kind === 'ai' && z.mv && z.mv.m && z.w); if (!a) return; let s = GA.get(g); if (!s) GA.set(g, s = {A: new Map(), tot: 0}); a.mv.m.forEach((m, j) => { if (a.w[j] > 0) s.A.set(m, (s.A.get(m) || 0) + q.w * a.w[j]); }); s.tot += q.w; });
    for (const [g, s] of GA) if (s.tot > 0) g.ai = [...s.A].map(([move, p]) => ({move, p: p / s.tot})).sort((a, b) => b.p - a.p); }
  // the AI's odds across OUR HP at the spot (user 2026-12-01: "Crawdaunt 21-97 vs Blaziken" said Close Combat 100%, true at full only; low,
  // Blaziken sees a kill with every move): the likeliest version replayed at up to 16 of our HPs over the goal's range; HPs where the AI weighs the
  // same moves (10% or more each) merge into one band, its odds the band's average. g.aiByHp = [{hp: [lo, hi], ai: [{move, p}]}], only when the odds change over the range.
  { const probes = []; for (const g of goals.slice(0, 12)) { const d = g.d, r = g.box && g.box[d.me]; if (d.forced || !d.moves || !d.moves.length || !r || r[1] <= r[0]) continue;
      const part = (g.n0.c.parts || []).slice().sort((a, b) => b.w - a.w)[0], base = part ? part.h : g.n0.c.box.map(b => b[0]);
      const hs = [...new Set(Array.from({length: 16}, (_, k) => Math.round(r[0] + (r[1] - r[0]) * k / 15)))];
      for (const h of hs) { const v = base.slice(); v[d.me] = h; probes.push([g, h, v]); } }
    const got = probes.length ? await x.replayMany(probes.map(([g, , v]) => [g.n0.c.snap, v, [], 'move ' + g.d.moves[0], null, false, g.n0.c.cid])) : [], per = new Map();
    probes.forEach(([g, h], i) => { const r = got[i], a = r && r.rec.find(z => z.kind === 'ai' && z.mv && z.mv.m && z.w); if (!a) return; const tot = a.w.reduce((s, w) => s + w, 0); if (!(tot > 0)) return;
      const ai = a.mv.m.map((m, j) => ({move: m, p: a.w[j] / tot})).filter(z => z.p > 0).sort((p, q) => q.p - p.p);
      if (!per.has(g)) per.set(g, []); per.get(g).push({h, ai, key: ai.filter(z => z.p >= 0.1).map(z => z.move).sort().join(',')}); });
    for (const [g, list] of per) { list.sort((p, q) => p.h - q.h); const bands = [];
      for (const e of list) { const b = bands[bands.length - 1]; if (b && b.key === e.key) { b.hp[1] = e.h; b.n++; e.ai.forEach(z => b.A.set(z.move, (b.A.get(z.move) || 0) + z.p)); } else bands.push({key: e.key, hp: [e.h, e.h], n: 1, A: new Map(e.ai.map(z => [z.move, z.p]))}); }
      bands.forEach((b, k) => { b.hp = [k ? b.hp[0] : g.box[g.d.me][0], k < bands.length - 1 ? bands[k + 1].hp[0] - 1 : g.box[g.d.me][1]]; });   // probes are every few HP: a band runs up to the next one
      if (bands.length > 1) g.aiByHp = bands.map(b => ({hp: b.hp, ai: [...b.A].map(([move, p]) => ({move, p: p / b.n})).sort((p, q) => q.p - p.p)})); } }

  // ---------- traces: for each top death cause, its likeliest path through the tree, replayed with concrete dice ----------
  // the causes 4 at a time (-v: up to 99), each on the worker pool through x.replayMany
  const causes = (x.top || []).slice(0, opt.v ? 99 : 4), byCause = new Array(causes.length); let nextCause = 0;
  const traceOf = async ([what, v]) => { const f = v.top, n = byCase.get(f.cs); if (!n) return null; const tk = JSON.stringify(f.tape);
    const last = n.out.find(e => e.outs.some(([o]) => JSON.stringify(OA.PT(o)) === tk)); if (!last) return null;
    const chain = [last]; for (let m = n; m.in.length;) { const e = m.in.reduce((a, b) => (b.p > a.p ? b : a)); chain.unshift(e); m = e.from; }
    const deadMon = idxOf(f.dead[0]); let got = null;
    let beatsOf = [];
    // attempt t: a walk down the chain with its own dice (t = 0: the likeliest outcome and middle rolls), one replay a step
    const attempt = t => { let s = (t + 1) * 2654435761 >>> 0; return {t, k: 0, hp: null, snap: null, ok: true, done: false, out: [], bs: [], rnd: () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; }}; };
    const ask = A => { const t = A.t, k = A.k, e = chain[k], c = e.from.c, rnd = A.rnd; if (!A.snap) { A.snap = c.snap; A.hp = x.startHP.slice(); } const hp = A.hp;
        let cands = k === chain.length - 1 ? e.outs.filter(([o]) => JSON.stringify(OA.PT(o)) === tk) : e.outs.filter(([o]) => OA.INFROM(o, hp)); if (!cands.length) cands = e.outs.slice();
        let o; if (t === 0) o = cands.reduce((a, b) => (b[1] > a[1] ? b : a))[0]; else { const tot = cands.reduce((a, z) => a + z[1], 0); let u = rnd() * tot; o = cands.find(z => (u -= z[1]) <= 0) || cands[cands.length - 1]; o = o[0]; }
        const rv = new Map(); OA.PT(o).forEach((q, j) => { if (q < 0) { const lo = q === -1 ? 0 : q <= -300 ? (-q - 300) >> 12 : (-q - 2) >> 4, hi = q === -1 ? 15 : q <= -300 ? (-q - 300) & 4095 : (-q - 2) & 15;   /* prove.js rlo / rhi (wide: a multi-hit total) */ rv.set(j, t === 0 ? (lo + hi) >> 1 : lo + Math.floor(rnd() * (hi - lo + 1))); } });
        A.o = o; return [A.snap, hp, OA.PT(o), c.fact, rv, true, k === 0 ? c.cid : null]; };
    const step = (A, r) => { const k = A.k, e = chain[k], c = e.from.c, o = A.o, hp = A.hp, out = A.out, bs = A.bs, fail = () => { A.ok = false; A.done = true; };
        if (!r || !r.feasible || (k < chain.length - 1 && r.key !== o.key) || (k === chain.length - 1 && !(r.dead.includes(f.dead[0]) || f.dead[0] === 'LOSS'))) return fail();
        const lg = readLog(r, hp); bs.push(...lg.beats.map(b => Object.assign({step: e.from.step}, b))); out.push({node: e.from.id, edge: e.id, step: e.from.step, turn: e.from.turn, case: c.cl ? c.cl.line : null,
          text: `${nm(c.d.me)} ${hp[c.d.me]} vs ${nm(c.d.foe)} ${hp[c.d.foe]}, ${actText(e.from)}: ${sayBeats(lg.beats, true)}`});
        out[out.length - 1].key = lg.beats.filter(b => (b.k === 'cant' && !isFoe(b.who)) || (b.k === 'hit' && b.crit && isFoe(b.by)) || (b.k === 'miss' && !isFoe(b.by)) || (b.k === 'status' && !isFoe(b.who)) || (b.k === 'move' && b.miss && !isFoe(b.by))).map(b => b.k === 'cant' ? `${nm(b.who)} ${b.why === 'flinch' ? 'flinched' : b.why === 'slp' ? 'slept' : b.why === 'par' ? 'fully paralyzed' : b.why}` : b.k === 'status' ? `${nm(b.who)} ${b.s}` : b.k === 'hit' ? `${nm(b.by)} ${b.move} crit` : `${nm(b.by)} missed`).map(t => `step ${e.from.step} ${t}`);
        A.snap = r.snap; A.hp = r.hp; if (!A.snap && k < chain.length - 1) return fail(); if (++A.k === chain.length) A.done = true; };
    // the attempts, started in order: one at first, then up to 12 side by side once one has failed (each a walk of x.replayMany calls: the worker
    // pool). The lowest that works is the one trying them one by one found: none after it starts, the ones after it in flight stop, the ones before it finish
    { let best = null, next = 0, live = 0, cap = 1; const walk = async A => { while (!A.done) { if (best && A.t > best.t) { A.ok = false; return; } const q = ask(A); let rs = []; try { rs = await x.replayMany([q]); } catch (err) { rs = []; } step(A, rs[0] || null); } };
      await new Promise((ok, no) => { const go = () => { while (live < cap && next < 120 && (!best || next < best.t)) { const A = attempt(next++); live++; walk(A).then(() => { live--; if (A.ok) { if (!best || A.t < best.t) best = A; } else cap = 12; go(); }, no); } if (!live) ok(); }; go(); });
      if (best) { got = best.out; beatsOf = best.bs; } }
    const dm = deadMon, B = beatsOf, taken = B.filter(b => b.k === 'hit' && b.target === dm), made = B.filter(b => b.k === 'hit' && b.by === dm), healed = B.filter(b => b.k === 'heal' && b.target === dm).reduce((a, b) => a + b.amt, 0), lostT = B.filter(b => b.k === 'cant' && b.who === dm);
    const summary = !got ? '' : `${nm(dm)} took ${taken.length} hit${taken.length === 1 ? '' : 's'} (${taken.map(b => `${b.move} ${b.dmg}${b.crit ? ' crit' : ''}`).join(', ')}${healed ? `; healed ${healed}` : ''}) and landed ${made.length} (${made.map(b => `${b.move} ${b.dmg}${b.crit ? ' crit' : ''}`).join(', ') || 'none'})${lostT.length ? `; lost ${lostT.length} turn${lostT.length > 1 ? 's' : ''} (${lostT.map(b => `${b.why === 'flinch' ? 'flinched' : b.why} at step ${b.step}`).join(', ')})` : ''}`;
    return {cause: what, p: v.p, mon: f.dead[0], summary, key: got ? [].concat(...got.map(z => z.key || [])) : [], steps: got ? got.map(({key, ...z}) => z) : chain.map(e => ({node: e.from.id, edge: e.id, step: e.from.step, turn: e.from.turn, case: e.from.c.cl ? e.from.c.cl.line : null, text: `${rg(e.from.hp[e.from.c.d.me])} vs ${rg(e.from.hp[e.from.c.d.foe])}: ${e.text}`})), concrete: !!got, deadMon}; };
  await Promise.all(Array.from({length: Math.min(4, causes.length)}, async () => { while (nextCause < causes.length) { const i = nextCause++; byCause[i] = await traceOf(causes[i]); } }));
  const traces = byCause.filter(Boolean);

  // ---------- output ----------
  const steer = goals.reduce((a, g) => a + g.p, 0), open = (x.cases || []).reduce((a, c) => a + c.p, 0), errors = goals.filter(g => g.p >= BAR).length;
  // planned steers (a case says -> steer) apart from unplanned ones (no case matches, or the one that matches can't act); steer = planned + unplanned
  const PG = goals.filter(g => g.planned), UG = goals.filter(g => !g.planned), planned = PG.reduce((a, g) => a + g.p, 0), unplanned = UG.reduce((a, g) => a + g.p, 0), errP = PG.filter(g => g.p >= BAR).length;
  const plannedBy = [...PG.reduce((m, g) => m.set(g.planned.line, (m.get(g.planned.line) || 0) + g.p), new Map())].map(([line, p]) => ({line, p})).sort((a, b) => b.p - a.p);
  const caseDeath = new Map(); for (const f of x.risk) if (x.hurt(f) && f.cs.cl) caseDeath.set(f.cs.cl, (caseDeath.get(f.cs.cl) || 0) + f.p);
  // blocked: how often the case matched a spot but couldn't act there, by reason; caughtBy: the line that matched first where this case fits (the biggest)
  const cases = (PLAN.cases || []).filter(c => c.line).map(c => ({line: c.line, text: c.text, then: c.then == null || c.helper ? null : c.then, helper: c.helper || null, kw: c.kw || null, uses: c.used ? c.p || 0 : 0, death: caseDeath.get(c) || 0, nodes: nodes.filter(n => n.c.cl === c).map(n => n.id),
    blocked: c.bp ? {p: c.bp, why: Object.entries(c.bwhy || {}).map(([why, p]) => ({why, p})).sort((a, b) => b.p - a.p)} : null, caughtBy: c.cp ? Object.entries(c.cby || {}).map(([line, p]) => ({line: +line, p})).sort((a, b) => b.p - a.p)[0] : null, note: LIN.caseNote(c, MODE === 'any' ? null : pc)}));
  const blockedOf = c => (c.blk ? {line: c.cl.line, why: c.ferr, fits: c.fit ? c.fit.line : null} : null);   // a goal node where the case that matched can't act
  const nodeKey = n => crypto.createHash('sha1').update([n.step, n.c.key || 'start', (n.c.scope || []).join(), n.c.cl ? n.c.cl.line : '', n.c.me, n.c.foe].join('|')).digest('hex').slice(0, 10);
  if (json) { const seen = new Map(), key = n => { let k = nodeKey(n); const q = (seen.get(k) || 0) + 1; seen.set(k, q); return q > 1 ? k + '#' + q : k; };
    const J = {schema: 'line-tree/1', trainer: PLAN.trainer, file, ai: MODE, eps: x.EPS, bar: BAR, names: NAMES, ours: N1, maxhp: MAXHP,
      warnings: [...(x.warn || []).map(text => ({kind: 'check', text})), ...LIN.warnJson(PLAN)],
      summary: {verdict: x.verdict, anyDeath: x.anyDeath, win: x.wins, loss: x.losses, steer, planned, plannedBy, unplanned, cut: x.pruned, open, unaccounted: 1 - x.wins - x.losses - steer - x.pruned - open, deaths: x.perMon, sacks: PLAN.sacks || [], causes: (x.top || []).map(([k, v]) => ({what: k, p: v.p})), errors, seconds: x.seconds + (Date.now() - T0) / 1000},
      cases: cases.map(({note, ...c}) => c),
      nodes: nodes.map(n => ({id: n.id, key: key(n), step: n.step, turn: n.turn, p: n.p, case: n.c.fact && n.c.cl ? n.c.cl.line : null, action: actText(n), forced: !!(n.c.d && n.c.d.forced), goal: n.goal ? n.goal.id : null, blocked: blockedOf(n.c), scope: n.c.scope || [], decided: decided(n, null), helper: n.c.cl && n.c.fact ? n.c.cl.helper || null : null, via: (n.c.via || [])[0] ? n.c.via[0].line : null, events: n.events === undefined ? null : n.events,
        me: n.me || null, foe: n.foe || null, mons: n.mons || [], field: n.field || [], first: n.first || {who: null, why: ''}, ai: n.ai || [], dmg: n.dmg || [], out: n.out.map(e => e.id), in: n.in.map(e => e.id), lost: n.lost || 0})),
      helpers: Object.values(PLAN.defs || {}).map(h => ({name: h.name, line: h.line, cases: (PLAN.cases || []).filter(c => c.then === h.line && c.helper).map(c => c.line)})),
      edges: edges.map(e => ({id: e.id, from: e.from.id, to: e.to ? e.to.id : null, end: e.end, decidedBy: e.to ? decided(e.to, e.from) : null, p: e.p, share: e.p / e.from.p, text: e.text, first: e.first, hits: e.hits, events: e.events, paths: e.paths.map(w => ({p: w.p, events: w.events, ...(w.text !== undefined ? {text: w.text} : {}), from: w.from, hp: w.hp})), after: e.after, deaths: e.deaths.map(({p, ...d}) => d), sends: e.sends})),
      goals: goals.map(g => ({id: g.id, p: g.p, error: g.p >= BAR, nodes: g.nodes.map(n => n.id), steps: g.t, me: {mon: g.d.me, name: nm(g.d.me), hp: g.box[g.d.me], status: g.n0.mons[g.d.me].status}, foe: {mon: g.d.foe, name: nm(g.d.foe), hp: g.box[g.d.foe], status: g.n0.mons[g.d.foe].status},
        mons: NAMES.map((_, i) => ({mon: i, name: nm(i), hp: g.box[i], status: g.n0.mons[i].status})), forced: g.forced, afterDeath: g.afterDeath, conds: g.conds, reason: g.reason, blocked: g.blocked || null, planned: g.planned || null, parentCase: g.parentCase, ai: g.ai, aiByHp: g.aiByHp || null, stub: g.stub})),
      traces: traces.map(t => ({cause: t.cause, p: t.p, mon: t.mon, summary: t.summary, events: t.key, concrete: t.concrete, steps: t.steps}))};
    print(JSON.stringify(J)); return; }

  // ---------- text ----------
  const P = s => print(s), pcs = v => (v >= 1 - 1e-9 ? '100%' : v >= 0.9995 ? '>99.9%' : pc(v)).padStart(6), when = n => `step ${n.step}${n.turn ? ', turn ' + n.turn : ''}`;
  const state = (hp, me, foe, n) => { const ex = (i, side) => { const m = n && n.mons ? n.mons[i] : null, B = n && (i === n.c.d.me ? n.me : i === n.c.d.foe ? n.foe : null), b = B ? Object.entries(B.boosts).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`) : []; const s = [m && m.status, ...b].filter(Boolean); return s.length ? ` (${s.join(', ')})` : ''; };
    return `${nm(me)} ${rg(hp[me], me)}${ex(me)} vs ${nm(foe)} ${rg(hp[foe], foe)}${ex(foe)}`; };
  P(`${PLAN.trainer}: branch tree${file ? ' of ' + file : ''}  (${MODE === 'any' ? 'AI may click anything' : 'AI model'}; branches under ${pc(x.EPS)} not followed)`);
  P(`unplanned death ${pc(x.anyDeath)}   win ${pc(x.wins)}   planned steer ${pc(planned)}   unplanned steer ${pc(unplanned)}${open ? '   still going ' + pc(open) : ''}   too rare to follow ${pc(x.pruned)}   ${errors ? `${errors} COVERAGE ERROR${errors > 1 ? 'S' : ''} (steers at ${pc(BAR)} or more${errP ? `, ${errP} of them planned` : ''}: goals below)` : 'no coverage errors'}`);
  for (const w of x.warn || []) P('WARNING ' + w); for (const w of LIN.warnText(PLAN)) P('WARNING ' + w);
  let lastStep = 0;
  for (const n of nodes) { if (n.p < (opt.v ? 0 : x.EPS)) continue; const c = n.c, d = c.d; if (!d) continue;
    if (n.step !== lastStep) { lastStep = n.step; P(`\n=== step ${n.step} ===`); }
    const head = `${n.id.padEnd(4)} ${pcs(n.p)}  ${state(n.hp, d.me, d.foe, n)}   ${when(n)}`;
    if (!c.fact) { const st = /^steer by line /.test(c.ferr || ''), bl = blockedOf(c), er = n.goal && n.goal.p >= BAR; P(`${head}   -> GOAL ${n.goal ? n.goal.id : '?'}${bl ? `${er ? ' (ERROR)' : ''}: ${LIN.blockedText(PLAN, bl)}` : st ? ` (planned ${c.ferr}${er ? ', over the bar for a card' : ''})` : er ? ' (ERROR: no case)' : ' (no case)'}${c.ferr && !st && !bl ? '  !! ' + c.ferr : ''}`); continue; }
    P(`${head}   line ${c.cl.line}${c.cl.helper ? ` (helper ${c.cl.helper}${(c.via || [])[0] ? ', called by line ' + c.via[0].line : ''})` : c.cl.then != null ? ` (${c.cl.kw || 'then'}, after line ${c.cl.then})` : ''}: ${actText(n)}`);
    const sub = [];
    if (n.first && n.first.who) sub.push(`${n.first.who === 'tie' ? 'speed tie' : (n.first.who === 'me' ? nm(d.me) : nm(d.foe)) + ' moves first'}: ${n.first.why}`);
    if (n.ai && n.ai.length) sub.push('AI: ' + n.ai.map(a => `${a.move} ${pc(a.p)}`).join(', '));
    const hitsTo = (q, t) => { const h = n.hp[t], a = Math.ceil(h[0] / q.dmg[1]), b = Math.ceil(h[1] / Math.max(1, q.dmg[0])); return `${a === b ? a : a + '-' + b} hit${b > 1 ? 's' : ''}`; };
    const byT = t => n.dmg.filter(q => q.target === t).map(q => `${nm(q.by)} ${q.move} ${q.dmg[0] === q.dmg[1] ? q.dmg[0] : q.dmg[0] + '-' + q.dmg[1]} (${hitsTo(q, t)})`).join(', ');
    if (n.dmg.length) sub.push('damage: ' + [...new Set(n.dmg.map(q => q.target))].sort((a, b) => b - a).map(t => `${byT(t)} on ${nm(t)} ${rg(n.hp[t], t)}`).join('; '));
    if (n.field.length) sub.push('field: ' + n.field.join(', ')); if (n.events && n.events.length) sub.push('last turn: ' + n.events.join(', '));
    for (const s of sub) P('       ' + s);
    for (const e of n.out) { if (!opt.v && (e.rare ? e.p < 0.01 * n.p : e.p < x.EPS / 10)) continue; const dst = e.to ? `-> ${e.to.id} [${decidedText(decided(e.to, n))}]` : e.end === 'win' ? '-> WIN' : e.end === 'loss' ? '-> LOSS' : e.end === 'open' ? '-> still going' : e.rare ? '-> (rarer, cut)' : `-> (${pc(e.p)}, stops)`;
      const deaths = e.deaths.length ? '  DEATH ' + e.deaths.map(z => `${z.name}${z.sack ? ' (planned)' : ''}: ${z.by}${z.crit ? ' crit' : ''}`).join(', ') : '', aft = e.after && e.after.me && e.after.foe ? `   [${e.after.me.name} ${rg(e.after.me.hp, e.after.me.mon)} vs ${e.after.foe.name} ${rg(e.after.foe.hp, e.after.foe.mon)}]` : '';
      const ev = e.events.filter(s => !new RegExp('^' + nm(d.foe) + ' ').test(s)), evs = ev.length ? `  {${ev.join(', ')}}` : '', pk = e.picks && e.picks.length > 1 ? `  (AI: ${e.picks.map(q => q.move + ' ' + pc(q.p)).join(', ')})` : '';
      const base = new Set(e.events), isPick = v => v.startsWith(nm(d.foe) + ' ') && !/ crit$| missed$|\(\d+%\)$/.test(v), A = new Map(); for (const w of e.paths.slice(1)) { const k = w.events.filter(v => !base.has(v) && !isPick(v) && !/ sends /.test(v)).join(', '); if (k) A.set(k, (A.get(k) || 0) + w.p); }
      const alt = [...A].filter(([, p]) => p >= 0.01 * e.p).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, p]) => `${k} ${pc(p / e.p)}`), also = alt.length ? `  (also: ${alt.join('; ')})` : '';
      P(`         ${pcs(e.p / n.p)} ${dst.padEnd(26)} ${e.text}${evs}${also}${pk}${deaths}${aft}`); }
    if (n.lost > 0.01 * n.p && n.lost > 1e-5) P(`         !! ${pcs(n.lost / n.p)} of this node's fights reach no next state: the checker lost them (a checker bug; its odds here are not trustworthy)`); }
  const goalText = g => { const d = g.d;
      P(`${g.id.padEnd(4)} ${pcs(g.p)}  ${g.planned ? `planned, line ${g.planned.line}  ` : g.p >= BAR ? 'ERROR ' : ''}${nm(d.me)} ${rgCase(g.box[d.me], d.me)} vs ${nm(d.foe)} ${rgCase(g.box[d.foe], d.foe)}${g.st ? '  [' + g.st + ']' : ''}   step ${g.t[0] === g.t[1] ? g.t[0] : g.t.join('-')}${g.afterDeath ? '   (after a death)' : ''}${g.parentCase ? '   after line ' + g.parentCase : ''}   nodes ${g.nodes.map(n => n.id).join(' ')}`);
      if (g.p > 0.2 * steer || opt.v) P('       party: ' + NAMES.slice(0, N1).map((z, i) => z + ' ' + rgCase(g.box[i], i)).join(', '));
      if (g.blocked) P(`       why: ${LIN.blockedText(PLAN, g.blocked)}`); else if (g.reason && !g.planned) P(`       why: ${g.reason}`);
      if (g.ai && g.ai.length) P('       AI there: ' + g.ai.map(a => `${a.move} ${pc(a.p)}`).join(', '));
      P(`       paste: ${g.stub}`); };
  const section = (L, head) => { if (!L.length) return; P(head); for (const g of L.slice(0, opt.v ? 999 : 12)) goalText(g); if (L.length > 12 && !opt.v) P(`  and ${L.length - 12} more (-v)`); };
  section(PG, `\n=== planned steers: ${LIN.PLANNED_WHAT} (at ${pc(BAR)} of fights or more a card still needs a case there) ===`);
  section(UG, `\n=== unplanned steers: ${LIN.UNPLANNED_WHAT} (ERROR = ${pc(BAR)} of fights or more; under that a steer is fine) ===`);
  if (traces.length) { P('\n=== deaths: the likeliest way to each, replayed with concrete dice ==='); for (const t of traces) { P(`${pc(t.p)}  ${t.cause}${t.concrete ? '' : '   (no concrete replay found: tree path)'}${t.key.length ? '   key: ' + t.key.join(', ') : ''}`); if (t.summary) P(`   ${t.summary}`); t.steps.forEach((s, k) => P(`   ${k + 1}. ${s.node} ${s.case ? 'line ' + s.case : 'no case'}: ${s.text}`)); } }
  P('\n=== cases ==='); for (const c of cases) P(`${String(c.line).padStart(3)}  ${(c.then != null ? '  then ' : '') + c.text}`.padEnd(70) + ` ${c.uses ? (c.uses > 1.02 ? ('x' + c.uses.toFixed(1)).padStart(7) : pcs(Math.min(1, c.uses)).padStart(7)) : ' unused'}${c.death ? '  death ' + pc(c.death) : ''}${c.note}   ${c.nodes.slice(0, 6).join(' ')}${c.nodes.length > 6 ? ' ...' : ''}`);
  P(`${nodes.length} nodes, ${edges.length} edges, ${goals.length} goals; checker ${x.seconds.toFixed(1)} s + tree ${((Date.now() - T0) / 1000).toFixed(1)} s`);
};
