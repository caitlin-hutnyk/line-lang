// The branch tree's words and its two outputs (text, JSON line-tree/1: docs/design/line_tree_schema.md), for both trees: the exact check's (tree.js)
// and the fight player's (poptree.js). Both hand over the same shapes:
//   node {id, c, step, turn, p, hp, out, in, me, foe, mons, field, first, ai, dmg, events, lost, goal}, c = {d, fact, cl, via, scope, auto, ferr, blk, fit, key, me, foe}
//   edge {id, from, to, end, p, text, first, hits, events, paths, after, deaths, sends, picks, rare}, goal and trace as the schema has them
// x: NAMES, N1, PLAN, MODE, MAXHP, EPS, pc and the sums (output() reads them); dex(): the battle's dex.
'use strict';
const crypto = require('crypto'), LIN = require('./line');
const BAR = 0.001;   // coverage bar: an uncovered branch at 0.1% of fights or more is an error (CLAUDE.md "no STOPs on cards")

module.exports = (x, dex0) => {
  const {NAMES, N1, PLAN, MODE} = x, MAXHP = x.MAXHP, pc = x.pc, nm = i => NAMES[i]; let DX = null; const dex = {get moves() { return (DX || (DX = dex0())).moves; }}, moveName = m => { const q = dex.moves.get(m); return q && q.exists ? q.name : m; };
  const hull = (a, b) => (a ? [Math.min(a[0], b[0]), Math.max(a[1], b[1])] : b.slice());
  const rg = (r, i) => (r[1] === 0 ? 'fainted' : r[0] === r[1] ? '' + r[0] : r[0] + '-' + r[1]);
  const rgCase = (r, i) => (r[1] === 0 ? 'fainted' : r[0] === MAXHP[i] ? 'full' : r[0] === r[1] ? '' + r[0] : r[0] + '-' + r[1]);   // HP the way a case writes it
  const evWords = t => ({f: t.n === 'me' ? 'flinched' : `${t.n} flinched`, c: `${t.side} crit`, a: `${t.n} ate${t.item ? ' ' + t.item : ''}`, i: `${t.n} came in`, k: `${t.n} fainted`})[t.ev];
  // which line decides at a node: an if / then line, a helper's line (and the line that called it), a top-level case; repeat = the same case as the step
  // before, or the parent case repeating because none of its if lines matched
  const decided = (n, from) => { const c = n.c, cl = c.cl; if (!c.fact || !cl) return {kind: 'goal', line: cl && cl.acts.some(a => a.kind === 'steer') ? cl.line : null, helper: null, via: (c.via || [])[0] ? c.via[0].line : null, goal: n.goal ? n.goal.id : null, repeat: false};
    const via = (c.via || [])[0], repeat = !!(from && (from.c.cl === cl || (c.scope || []).includes(cl.line))); if (cl.helper) return {kind: 'helper', line: cl.line, helper: cl.helper, via: via ? via.line : null, goal: null, repeat};
    return {kind: cl.then != null ? 'if' : repeat ? 'repeat' : 'case', line: cl.line, helper: null, via: via ? via.line : null, goal: null, repeat}; };
  const decidedText = q => (!q ? '' : q.kind === 'goal' ? `GOAL ${q.goal}${q.line ? ` (planned steer, line ${q.line})` : ''}` : q.kind === 'helper' ? `helper ${q.helper}: ${q.line}${q.via ? ` (called by ${q.via})` : ''}` : q.kind === 'if' ? `if ${q.line}${q.repeat ? ' again' : ''}` : q.kind === 'repeat' ? `line ${q.line} again` : `line ${q.line}`);
  // a double's turn, a part per slot: "U-turn mega > Meowstic | Detect" (- : nothing asked of it)
  const act2Text = (a, d) => { const v = JSON.parse(a); if (v[0] && v[0].trust) return 'trust ' + v[0].trust; return v.map(q => !q ? '-' : q.switch ? (d.forced ? 'send ' : 'switch ') + q.switch : moveName(q.move) + (q.mega ? ' mega' : '') + (q.target === undefined || q.target === null ? '' : ' > ' + (typeof q.target === 'number' ? nm(d.foes[q.target]) : q.target))).join(' | '); };
  const actText = n => { const a = n.c.fact; if (!a) return null; if (a.startsWith('D:')) return act2Text(a.slice(2), n.c.d) + (n.c.auto ? ' (automatic)' : ''); const m = /^(move|switch) (.*?)( mega)?$/.exec(a); return !m ? a : m[1] === 'switch' ? (n.c.d.forced ? 'send ' : 'switch ') + m[2] : (m[2] === 'recharge' ? 'Recharge' : moveName(m[2])) + (m[3] ? ' mega' : '') + (n.c.auto ? ' (automatic)' : ''); };   // automatic: the game plays the turn (prove.js autoAct)

  const blockedOf = c => (c.blk ? {line: c.cl.line, why: c.ferr, fits: c.fit ? c.fit.line : null} : null);   // a goal node where the case that matched can't act
  // a chance of a move's added effect as words: "flinch", "paralysis", "spd -1"
  const SEC = (move, chance) => { const m = dex.moves.get(move); const s = m && m.exists ? [...(m.secondaries || []), ...(m.secondary ? [m.secondary] : [])].find(q => q.chance === chance) || (m.self && m.self.chance === chance ? {self: m.self} : null) : null;
    if (!s) return 'effect'; if (s.volatileStatus) return s.volatileStatus; if (s.status) return {par: 'paralysis', brn: 'burn', psn: 'poison', tox: 'bad poison', slp: 'sleep', frz: 'freeze'}[s.status] || s.status;
    const b = s.boosts || (s.self && s.self.boosts); if (b) return Object.entries(b).map(([k, v]) => `${s.self ? 'own ' : ''}${k} ${v > 0 ? '+' : ''}${v}`).join(' '); return 'effect'; };
  // who acts first at a node with the AI's picks n.ai (an ordinary-priority move), and why
  const firstOf = n => { const c = n.c, d = c.d, tr = (d.fx || []).includes('trick room'), act = c.fact || '', mm = /^move (.*?)( mega)?$/.exec(act), ours = mm ? dex.moves.get(mm[1]) : null, op = ours && ours.exists ? ours.priority : 0;
    const why = []; let w = null;
    if (d.forced || d.mes) w = null; else if (/^switch/.test(act)) { w = 'me'; why.push('a switch goes first'); }
    else if (n.me.spe !== null && n.foe.spe !== null) { const a = n.me.spe, b = n.foe.spe; w = a === b ? 'tie' : (a > b) !== tr ? 'me' : 'foe'; if (op > 0) w = 'me'; if (op < 0) w = 'foe';
      why.push(`${n.foe.name} ${b} ${a === b ? '=' : a > b ? '<' : '>'} ${n.me.name} ${a}${tr ? ' (Trick Room: slower first)' : ''}`); if (op) why.push(`${moveName(mm[1])} ${op > 0 ? '+' : ''}${op}`);
      for (const q of n.ai) { const m = dex.moves.get(q.move); if (m && m.exists && m.priority !== op && m.priority !== 0) why.push(`${m.name} ${m.priority > 0 ? '+' : ''}${m.priority}`); } }
    return {who: w, why: why.join('; ')}; }
  // both sides of a spot, f(mon) each: "A vs X", doubles "A + B vs X + Y"
  const sides = (d, f) => [d.mes || [d.me], d.foes || [d.foe]].map(L => L.filter(i => i >= 0).map(f).join(' + ')).join(' vs ');
  // a goal's conditions in case syntax, the same for reading (tags), and the case line to paste. g: {st, d, reason, nodes, box, n0}
  const goalWords = g => { const d = g.d;
    g.conds = g.st.split(', ').filter(s => s && s !== 'send' && !/^!! /.test(s) && !/^steer by line /.test(s) && !/ fnt$/.test(s));
    { const cu = /cannot use (.+) here$/.exec(g.reason || ''); if (cu) g.conds.push('no ' + cu[1] + ' left'); }   // out of PP: the suggested case says so
    const fx = (d.fx || []).filter(f => !/^\d+:no item$/.test(f) && g.nodes.every(q => (q.c.d.fx || []).includes(f))).map(f => { const m = /^(\d+):(.*)$/.exec(f); return m ? `${d.mes ? nm(+m[1]) : +m[1] === d.me ? 'me' : +m[1] === d.foe ? 'foe' : nm(+m[1])} ${m[2]}` : f; }); g.conds.push(...fx);   // field facts true in every node of the goal
    g.tags = [...g.conds.slice(0, g.conds.length - fx.length), ...LIN.fieldTags(g.nodes.map(q => ({d: q.c.d, w: q.p})), (i, d1) => (d1.mes ? nm(i) : i === d1.me ? 'me' : i === d1.foe ? 'foe' : nm(i)))];   // the same for reading: with the turns left
    g.stub = `${sides(d, i => nm(i) + ' ' + rgCase(g.box[i], i))}${g.conds.length ? ' if ' + g.conds.join(', ') : ''} -> ${d.forced ? 'send ' : ''}`;
  };

  // a trace's step: what made the death happen (flinches, crits, misses, statuses); and the whole of it for the mon dm that died, beats with .step
  const isFoe = i => i >= N1, traceKeys = (beats, step) => beats.filter(b => (b.k === 'cant' && !isFoe(b.who)) || (b.k === 'hit' && b.crit && isFoe(b.by)) || (b.k === 'miss' && !isFoe(b.by)) || (b.k === 'status' && !isFoe(b.who)) || (b.k === 'move' && b.miss && !isFoe(b.by))).map(b => b.k === 'cant' ? `${nm(b.who)} ${b.why === 'flinch' ? 'flinched' : b.why === 'slp' ? 'slept' : b.why === 'par' ? 'fully paralyzed' : b.why}` : b.k === 'status' ? `${nm(b.who)} ${b.s}` : b.k === 'hit' ? `${nm(b.by)} ${b.move} crit` : `${nm(b.by)} missed`).map(t => `step ${step} ${t}`);
  const traceSummary = (dm, B) => {
    const taken = B.filter(b => b.k === 'hit' && b.target === dm), made = B.filter(b => b.k === 'hit' && b.by === dm), healed = B.filter(b => b.k === 'heal' && b.target === dm).reduce((a, b) => a + b.amt, 0), lostT = B.filter(b => b.k === 'cant' && b.who === dm);
    return `${nm(dm)} took ${taken.length} hit${taken.length === 1 ? '' : 's'} (${taken.map(b => `${b.move} ${b.dmg}${b.crit ? ' crit' : ''}`).join(', ')}${healed ? `; healed ${healed}` : ''}) and landed ${made.length} (${made.map(b => `${b.move} ${b.dmg}${b.crit ? ' crit' : ''}`).join(', ') || 'none'})${lostT.length ? `; lost ${lostT.length} turn${lostT.length > 1 ? 's' : ''} (${lostT.map(b => `${b.why === 'flinch' ? 'flinched' : b.why} at step ${b.step}`).join(', ')})` : ''}`; };

  function output({nodes, edges, goals, traces, T0}, print, opt) {
  const json = !!opt.json, file = opt.file || null;
  const steer = goals.reduce((a, g) => a + g.p, 0), open = x.open !== undefined ? x.open : (x.cases || []).reduce((a, c) => a + c.p, 0), errors = goals.filter(g => g.p >= BAR).length;
  // planned steers (a case says -> steer) apart from unplanned ones (no case matches, or the one that matches can't act); steer = planned + unplanned
  const PG = goals.filter(g => g.planned), UG = goals.filter(g => !g.planned), planned = PG.reduce((a, g) => a + g.p, 0), unplanned = UG.reduce((a, g) => a + g.p, 0), errP = PG.filter(g => g.p >= BAR).length;
  const plannedBy = [...PG.reduce((m, g) => m.set(g.planned.line, (m.get(g.planned.line) || 0) + g.p), new Map())].map(([line, p]) => ({line, p})).sort((a, b) => b.p - a.p);
  const caseDeath = x.caseDeath || new Map(); for (const f of x.risk || []) if (x.hurt(f) && f.cs.cl) caseDeath.set(f.cs.cl, (caseDeath.get(f.cs.cl) || 0) + f.p);
  // blocked: how often the case matched a spot but couldn't act there, by reason; caughtBy: the line that matched first where this case fits (the biggest)
  const cases = (PLAN.cases || []).filter(c => c.line).map(c => ({line: c.line, text: c.text, then: c.then == null || c.helper ? null : c.then, helper: c.helper || null, kw: c.kw || null, uses: c.used ? c.p || 0 : 0, death: caseDeath.get(c) || 0, nodes: nodes.filter(n => n.c.cl === c).map(n => n.id),
    blocked: c.bp ? {p: c.bp, why: Object.entries(c.bwhy || {}).map(([why, p]) => ({why, p})).sort((a, b) => b.p - a.p)} : null, caughtBy: c.cp ? Object.entries(c.cby || {}).map(([line, p]) => ({line: +line, p})).sort((a, b) => b.p - a.p)[0] : null, note: LIN.caseNote(c, MODE === 'any' ? null : pc)}));
  const nodeKey = n => crypto.createHash('sha1').update([n.step, n.c.key || 'start', (n.c.scope || []).join(), n.c.cl ? n.c.cl.line : '', n.c.me, n.c.foe].join('|')).digest('hex').slice(0, 10);
  if (json) { const seen = new Map(), key = n => { let k = nodeKey(n); const q = (seen.get(k) || 0) + 1; seen.set(k, q); return q > 1 ? k + '#' + q : k; };
    const J = {schema: 'line-tree/1', trainer: PLAN.trainer, file, ai: MODE, eps: x.EPS, bar: BAR, names: NAMES, ours: N1, maxhp: MAXHP, ...(x.fights ? {fights: x.fights} : {}),
      warnings: [...(x.warn || []).map(text => ({kind: 'check', text})), ...LIN.warnJson(PLAN)],
      summary: {verdict: x.verdict, anyDeath: x.anyDeath, win: x.wins, loss: x.losses, steer, planned, plannedBy, unplanned, cut: x.pruned, open, unaccounted: 1 - x.wins - x.losses - steer - x.pruned - open, deaths: x.perMon, sacks: PLAN.sacks || [], causes: (x.top || []).map(([k, v]) => ({what: k, p: v.p})), errors, seconds: x.seconds + (Date.now() - T0) / 1000, ...(x.more || {})},
      cases: cases.map(({note, ...c}) => c),
      nodes: nodes.map(n => ({id: n.id, key: key(n), ...(n.fight === undefined ? {} : {fight: n.fight}), step: n.step, turn: n.turn, p: n.p, case: n.c.fact && n.c.cl ? n.c.cl.line : null, action: actText(n), forced: !!(n.c.d && n.c.d.forced), goal: n.goal ? n.goal.id : null, blocked: blockedOf(n.c), scope: (n.c.scope || []).map(Math.floor), decided: decided(n, null), helper: n.c.cl && n.c.fact ? n.c.cl.helper || null : null, via: (n.c.via || [])[0] ? n.c.via[0].line : null, events: n.events === undefined ? null : n.events,
        me: n.me || null, foe: n.foe || null, ...(n.mes ? {mes: n.mes, foes: n.foes} : {}), mons: n.mons || [], field: n.field || [], first: n.first || {who: null, why: ''}, ai: n.ai || [], dmg: n.dmg || [], out: n.out.map(e => e.id), in: n.in.map(e => e.id), lost: n.lost || 0})),
      helpers: Object.values(PLAN.defs || {}).map(h => ({name: h.name, line: h.line, cases: (PLAN.cases || []).filter(c => c.then === h.line && c.helper).map(c => c.line)})),
      edges: edges.map(e => ({id: e.id, from: e.from.id, to: e.to ? e.to.id : null, end: e.end, decidedBy: e.to ? decided(e.to, e.from) : null, p: e.p, share: e.p / e.from.p, text: e.text, first: e.first, hits: e.hits, events: e.events, paths: e.paths.map(w => ({p: w.p, events: w.events, ...(w.text !== undefined ? {text: w.text} : {}), from: w.from, hp: w.hp})), after: e.after, deaths: e.deaths.map(({p, ...d}) => d), sends: e.sends})),
      goals: goals.map(g => ({id: g.id, p: g.p, error: g.p >= BAR, nodes: g.nodes.map(n => n.id), steps: g.t, me: {mon: g.d.me, name: nm(g.d.me), hp: g.box[g.d.me], status: g.n0.mons[g.d.me].status}, foe: {mon: g.d.foe, name: nm(g.d.foe), hp: g.box[g.d.foe], status: g.n0.mons[g.d.foe].status},
        ...(g.d.mes ? {mes: g.d.mes.filter(i => i >= 0), foes: g.d.foes.filter(i => i >= 0)} : {}), mons: NAMES.map((_, i) => ({mon: i, name: nm(i), hp: g.box[i], status: g.n0.mons[i].status})), forced: g.forced, afterDeath: g.afterDeath, conds: g.conds, tags: g.tags, reason: g.reason, blocked: g.blocked || null, planned: g.planned || null, parentCase: g.parentCase, ai: g.ai, aiByHp: g.aiByHp || null, stub: g.stub, ...(g.versions ? {versions: g.versions} : {})})),
      traces: traces.map(t => ({cause: t.cause, p: t.p, mon: t.mon, summary: t.summary, events: t.key, concrete: t.concrete, steps: t.steps}))};
    print(JSON.stringify(J)); return; }

  // ---------- text ----------
  const P = s => print(s), pcs = v => (v >= 1 - 1e-9 ? '100%' : v >= 0.9995 ? '>99.9%' : pc(v)).padStart(6), when = n => `step ${n.step}${n.turn ? ', turn ' + n.turn : ''}`;
  const state = (hp, me, foe, n) => { const ex = (i, side) => { const m = n && n.mons ? n.mons[i] : null, B = n && (i === n.c.d.me ? n.me : i === n.c.d.foe ? n.foe : [...(n.mes || []), ...(n.foes || [])].find(q => q.mon === i)), b = B ? Object.entries(B.boosts).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`) : []; const s = [m && m.status, ...b].filter(Boolean); return s.length ? ` (${s.join(', ')})` : ''; };
    return n && n.c.d.mes ? sides(n.c.d, i => `${nm(i)} ${rg(hp[i], i)}${ex(i)}`) : `${nm(me)} ${rg(hp[me], me)}${ex(me)} vs ${nm(foe)} ${rg(hp[foe], foe)}${ex(foe)}`; };
  P(`${PLAN.trainer}: branch tree${file ? ' of ' + file : ''}  (${MODE === 'any' ? 'AI may click anything' : 'AI model'}; branches under ${pc(x.EPS)} not ${x.more ? 'drawn' : 'followed'})`);
  P(`unplanned death ${pc(x.anyDeath)}${x.more ? ` (+-${pc(x.more.se)})` : ''}   win ${pc(x.wins)}   planned steer ${pc(planned)}   unplanned steer ${pc(unplanned)}${open ? '   still going ' + pc(open) : ''}   ${x.more ? '' : `too rare to follow ${pc(x.pruned)}   `}${errors ? `${errors} COVERAGE ERROR${errors > 1 ? 'S' : ''} (steers at ${pc(BAR)} or more${errP ? `, ${errP} of them planned` : ''}: goals below)` : 'no coverage errors'}`);
  for (const w of x.warn || []) P('WARNING ' + w); for (const w of LIN.warnText(PLAN)) P('WARNING ' + w);
  let lastStep = 0;
  for (const n of nodes) { if (n.p < (opt.v ? 0 : x.EPS)) continue; const c = n.c, d = c.d; if (!d) continue;
    if (n.step !== lastStep) { lastStep = n.step; const F = x.fights && x.fights[n.fight]; P(`\n=== step ${n.step} ===${F && F.step === n.step ? `   fight ${n.fight + 1}: ${F.trainer} (${pcs(F.p).trim()} of fights get here)` : ''}`); }
    const head = `${n.id.padEnd(4)} ${pcs(n.p)}  ${state(n.hp, d.me, d.foe, n)}   ${when(n)}`;
    if (!c.fact) { const st = /^steer by line /.test(c.ferr || ''), bl = blockedOf(c), er = n.goal && n.goal.p >= BAR; P(`${head}   -> GOAL ${n.goal ? n.goal.id : '?'}${bl ? `${er ? ' (ERROR)' : ''}: ${LIN.blockedText(PLAN, bl)}` : st ? ` (planned ${c.ferr}${er ? ', over the bar for a card' : ''})` : er ? ' (ERROR: no case)' : ' (no case)'}${c.ferr && !st && !bl ? '  !! ' + c.ferr : ''}`); continue; }
    P(`${head}   line ${c.cl.line}${c.cl.helper ? ` (helper ${c.cl.helper}${(c.via || [])[0] ? ', called by line ' + c.via[0].line : ''})` : c.cl.then != null ? ` (${c.cl.kw || 'then'}, after line ${c.cl.then})` : ''}: ${actText(n)}`);
    const sub = [];
    if (n.first && n.first.who) sub.push(`${n.first.who === 'tie' ? 'speed tie' : (n.first.who === 'me' ? nm(d.me) : nm(d.foe)) + ' moves first'}: ${n.first.why}`);
    if (n.ai && n.ai.length) sub.push('AI: ' + n.ai.map(a => `${a.mon === undefined ? '' : nm(a.mon) + ' '}${a.move} ${pc(a.p)}`).join(', '));
    const hitsTo = (q, t) => { const h = n.hp[t], a = Math.ceil(h[0] / q.dmg[1]), b = Math.ceil(h[1] / Math.max(1, q.dmg[0])); return `${a === b ? a : a + '-' + b} hit${b > 1 ? 's' : ''}`; };
    const byT = t => n.dmg.filter(q => q.target === t).map(q => `${nm(q.by)} ${q.move} ${q.dmg[0] === q.dmg[1] ? q.dmg[0] : q.dmg[0] + '-' + q.dmg[1]} (${hitsTo(q, t)})`).join(', ');
    if (n.dmg.length) sub.push('damage: ' + [...new Set(n.dmg.map(q => q.target))].sort((a, b) => b - a).map(t => `${byT(t)} on ${nm(t)} ${rg(n.hp[t], t)}`).join('; '));
    if (n.field.length) sub.push('field: ' + n.field.join(', ')); if (n.events && n.events.length) sub.push('last turn: ' + n.events.join(', '));
    for (const s of sub) P('       ' + s);
    for (const e of n.out) { if (!opt.v && (e.rare ? e.p < 0.01 * n.p : e.p < x.EPS / 10)) continue; const dst = e.to ? `-> ${e.to.id} [${decidedText(decided(e.to, n))}]` : e.end === 'win' ? '-> WIN' : e.end === 'loss' ? '-> LOSS' : e.end === 'open' ? '-> still going' : e.rare ? '-> (rarer, cut)' : `-> (${pc(e.p)}, stops)`;
      const deaths = e.deaths.length ? '  DEATH ' + e.deaths.map(z => `${z.name}${z.sack ? ' (planned)' : ''}: ${z.by}${z.crit ? ' crit' : ''}`).join(', ') : '', aft = e.after && e.after.me && e.after.foe ? `   [${[e.after.mes || [e.after.me], e.after.foes || [e.after.foe]].map(L => L.map(q => q.name + ' ' + rg(q.hp, q.mon)).join(' + ')).join(' vs ')}]` : '';
      const ev = e.events.filter(s => !new RegExp('^' + nm(d.foe) + ' ').test(s)), evs = ev.length ? `  {${ev.join(', ')}}` : '', pk = e.picks && e.picks.length > 1 ? `  (AI: ${e.picks.map(q => (q.mon === undefined ? '' : nm(q.mon) + ' ') + q.move + ' ' + pc(q.p)).join(', ')})` : '';
      const base = new Set(e.events), isPick = v => v.startsWith(nm(d.foe) + ' ') && !/ crit$| missed$|\(\d+%\)$/.test(v), A = new Map(); for (const w of e.paths.slice(1)) { const k = w.events.filter(v => !base.has(v) && !isPick(v) && !/ sends /.test(v)).join(', '); if (k) A.set(k, (A.get(k) || 0) + w.p); }
      const alt = [...A].filter(([, p]) => p >= 0.01 * e.p).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, p]) => `${k} ${pc(p / e.p)}`), also = alt.length ? `  (also: ${alt.join('; ')})` : '';
      P(`         ${pcs(e.p / n.p)} ${dst.padEnd(26)} ${e.text}${evs}${also}${pk}${deaths}${aft}`); }
    if (n.lost > 0.01 * n.p && n.lost > 1e-5) P(`         !! ${pcs(n.lost / n.p)} of this node's fights reach no next state: the checker lost them (a checker bug; its odds here are not trustworthy)`); }
  const goalText = g => { const d = g.d;
      P(`${g.id.padEnd(4)} ${pcs(g.p)}  ${g.planned ? `planned, line ${g.planned.line}  ` : g.p >= BAR ? 'ERROR ' : ''}${sides(d, i => nm(i) + ' ' + rgCase(g.box[i], i))}${g.tags.length || d.forced ? '  [' + [...(d.forced ? ['send'] : []), ...g.tags].join(', ') + ']' : ''}${g.versions ? `  (or ${g.versions - 1} other version${g.versions > 2 ? 's' : ''})` : ''}   step ${g.t[0] === g.t[1] ? g.t[0] : g.t.join('-')}${g.afterDeath ? '   (after a death)' : ''}${g.parentCase ? '   after line ' + g.parentCase : ''}   nodes ${g.nodes.map(n => n.id).join(' ')}`);
      if (g.p > 0.2 * steer || opt.v) P('       party: ' + NAMES.slice(0, N1).map((z, i) => z + ' ' + rgCase(g.box[i], i)).join(', '));
      if (g.blocked) P(`       why: ${LIN.blockedText(PLAN, g.blocked)}`); else if (g.reason && !g.planned) P(`       why: ${g.reason}`);
      if (g.ai && g.ai.length) P('       AI there: ' + g.ai.map(a => `${a.mon === undefined ? '' : nm(a.mon) + ' '}${a.move} ${pc(a.p)}`).join(', '));
      P(`       paste: ${g.stub}`); };
  const section = (L, head) => { if (!L.length) return; P(head); for (const g of L.slice(0, opt.v ? 999 : 12)) goalText(g); if (L.length > 12 && !opt.v) P(`  and ${L.length - 12} more (-v)`); };
  section(PG, `\n=== planned steers: ${LIN.PLANNED_WHAT} (at ${pc(BAR)} of fights or more a card still needs a case there) ===`);
  section(UG, `\n=== unplanned steers: ${LIN.UNPLANNED_WHAT} (ERROR = ${pc(BAR)} of fights or more; under that a steer is fine) ===`);
  if (traces.length) { P('\n=== deaths: the likeliest way to each, replayed with concrete dice ==='); for (const t of traces) { P(`${pc(t.p)}  ${t.cause}${t.concrete ? '' : '   (no concrete replay found: tree path)'}${t.key.length ? '   key: ' + t.key.join(', ') : ''}`); if (t.summary) P(`   ${t.summary}`); t.steps.forEach((s, k) => P(`   ${k + 1}. ${s.node} ${s.case ? 'line ' + s.case : 'no case'}: ${s.text}`)); } }
  P('\n=== cases ==='); for (const c of cases) P(`${String(c.line).padStart(3)}  ${(c.then != null ? '  then ' : '') + c.text}`.padEnd(70) + ` ${c.uses ? (c.uses > 1.02 ? ('x' + c.uses.toFixed(1)).padStart(7) : pcs(Math.min(1, c.uses)).padStart(7)) : ' unused'}${c.death ? '  death ' + pc(c.death) : ''}${c.note}   ${c.nodes.slice(0, 6).join(' ')}${c.nodes.length > 6 ? ' ...' : ''}`);
  P(`${nodes.length} nodes, ${edges.length} edges, ${goals.length} goals; ${x.more ? `${x.runs} turns played in` : 'checker'} ${x.seconds.toFixed(1)} s + tree ${((Date.now() - T0) / 1000).toFixed(1)} s`); }
  return {BAR, nm, hull, rg, rgCase, moveName, evWords, decided, decidedText, actText, blockedOf, SEC, firstOf, goalWords, sides, traceKeys, traceSummary, output}; };
