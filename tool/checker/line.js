// .line files: a battle line as a case statement. Explicit situation -> action. A spot no case covers is an unplanned steer (an open goal);
// -> steer on a case is a planned steer (on purpose). Both still count as coverage errors at 0.1% of fights or more (no STOPs on cards).
//   trainer: Aqua Admin Matt Aqua Hideout      box: box/x.txt      party: A, B@Item      start: B 214, A 124:brn      sacks: B
//   Araquanid full vs Mamoswine full                  -> Sticky Web
//   Araquanid 1-169 vs Mamoswine if foe web, Kingdra alive -> Liquidation (HP is optional: no HP = any HP, fainted too)
//   Kingdra fainted vs Kartana 4-190                  -> send Pyroar        (send = after a faint / pivot; switch = instead of a move)
//   any vs Kartana -> steer                           (any = any mon in that slot; -> steer = a planned steer: still a coverage error at 0.1%+)
//   Togedemaru vs Combusken:                          (matchup block: each indented line is "[if] [conditions] -> action" for that matchup)
//     first turn -> Fake Out
//     -> Spark
//   Masquerain vs Kubfu -> Gust                       (the main line: flat, one case per step, top to bottom)
//     if me 1-21 -> switch Grotle                     (if: a divergence, indented once under the step it leaves from; only on branches that came
//     if flinched -> Gust                              out of that case, tried before the top-level cases; with no "vs" it keeps the step's matchup)
//     if Lopunny came in -> lopunny_phase             (-> name: a multi-turn branch goes to a def, a phase; its cases decide from here on)
//     then Grotle vs Kubfu -> Razor Leaf              (then = if; then: opens a block of several)
//   Slowbro vs Granbull 3 -> Future Sight             (steps: two or more bare "then ->" lines run one per turn: Slack Off next turn, Seismic
//     then -> Slack Off                                Toss the turn after. An if line belongs to the turn of the then below it. Any other case
//     then -> Seismic Toss                             acting (an if, another mon in on either side) ends the steps; a step that can't act too)
//   def lopunny_phase:                                (a phase: flat cases like a main line, at the left margin wherever a case can go;
//     Masquerain vs Lopunny -> switch Togedemaru        it can hand on to the next phase with -> name)
//     Togedemaru vs Lopunny if first turn -> Fake Out
//   Torterra vs Kingdra -> trust kingdra_grind         (a trust block: "trust me, this works"; the checker does NOT play the inside. At the call it
//   trust kingdra_grind:                                rolls risk: (our mon dies there, the fight is not followed past it), else applies ends: (that foe
//     plan: Growl to -2, Synthesis under ~half          faints; our HP becomes one of up to 4 points over the range; status, exact stages "me def -1",
//     ends: Kingdra fainted, Torterra 60+, Torterra no item     "<mon> no item", "Synthesis 0 left", "no foe reflect" as written; anything unstated
//     risk: 0.1%                                          stays as it was) and goes on: the AI's send-in, then the cases. Singles. docs/design/line_trust.md)
// if lines don't nest: an if / then directly under another if / then is a PLAN ERROR (hand that branch to a def); under any other case it is fine.
// Doubles: name both sides (any order); one action per our mon in the order written; '-' = nothing to choose in that slot; none = an empty slot:
//   Medicham full + Golisopod full vs Perrserker full + Meowstic full -> Fake Out > Perrserker | First Impression > Meowstic
// HP: full | any | 120 | 100-169 | 100+ | fainted, or nothing.  Conditions: web, no web, rocks, no rocks, spikes [2|3], toxic spikes [2] (our side; no ... negates), foe web, no foe web (a Sticky Web on the foe's side), first turn, not first turn, <mon> fainted|alive|brn|par|psn|tox|slp|frz|healthy, <mon> <HP>,
// me/foe in place of a name works too, and me/foe <stat> +1 (exact stage; any other stage with !: me spe !0).
// Any status can be negated (Heracross not brn, not me slp). <mon> fainted in a condition is a state (down now); there is no "dead" any more, and a
// send-in is written "Octillery fainted vs Carracosta -> send Hitmonlee", never "Octillery vs Carracosta if Octillery fainted -> ..." (a PLAN ERROR).
// Field: sun, rain, sand, hail, <electric|grassy|misty|psychic> terrain, trick room, <our|foe> tailwind|reflect|light screen|aurora veil|safeguard (no ... = not up).
// <mon|me|foe> confused | encore (locked into a move by Encore now) | substitute | destiny bond (its Destiny Bond is up: it faints taking our attacker) | loafing (Truant: it loafs on the turn being chosen) | no item (item gone or used up).
// [<our mon>] <Protect-like move> ready: that move is certain to work if clicked now (PP left, not disabled, no Protect streak): "Spiky Shield ready",
// "not Protect ready" (it worked last turn, so it can fail now). Doubles: the mon of the case that knows it, or named: "Carracosta Protect ready".
// foe <move> left | no foe <move> left | <their mon> <move> 1-2 left: the foe's PP (a PP stall's way out).
// Events of the step that led to this decision (the last turn only): flinched (our mon), <mon> flinched, me crit / foe crit (that side landed a crit),
// <mon> ate [<item>] (ate or used up its item: Kubfu ate Iapapa), <mon> came in (sent or switched in). Negate with not (not flinched).
// An if line keeps the parent's matchup, except that a mon in a "came in" event takes its side's slot and the parent's foe named fainted frees the foe slot.
// First matching case wins.
'use strict';
const PIVOTS = new Set(['uturn', 'voltswitch', 'flipturn', 'partingshot', 'teleport', 'batonpass', 'shedtail', 'chillyreception']);   // moves that switch the user out ("<move> to <mon>")
// A trainer with several of one species (Fisherman Phil's three Luvdisc): each gets a name of its own, by level when the levels differ
// ("Luvdisc Lv70", "Luvdisc Lv80"), else by its place in the party ("Dratini-1", "Dratini-2"). The plain name still means any of them.
function foeNames(sets) { const G = new Map(); for (const s of sets) { const k = id(s.species); if (!G.has(k)) G.set(k, []); G.get(k).push(s); }
  return sets.map(s => { const g = G.get(id(s.species)); return g.length < 2 ? s.species : new Set(g.map(q => q.level)).size === g.length ? `${s.species} Lv${s.level}` : `${s.species}-${g.indexOf(s) + 1}`; }); }
const DUPTAG = /(?:[\s-]+lvl?\d+|-\d+)$/i, nameKey = n => id(String(n).replace(/[\s-]+lvl?(\d+)$/i, ' lv$1')), plainName = n => String(n).replace(DUPTAG, '');   // "Luvdisc-lvl80" = "Luvdisc Lv80"; plainName: without the tag
const within = (a, b) => nameKey(a) === nameKey(b) || (!DUPTAG.test(a) && nameKey(a) === nameKey(plainName(b)));   // does name a take in every mon name b does
const id = x => String(x).toLowerCase().replace(/[^a-z0-9]/g, ''), ST = ['brn', 'par', 'psn', 'tox', 'slp', 'frz'];
const FIELD = new Set(['sun', 'rain', 'sand', 'hail', 'electric terrain', 'grassy terrain', 'misty terrain', 'psychic terrain', 'trick room', ...['our', 'foe'].flatMap(s => ['tailwind', 'reflect', 'light screen', 'aurora veil', 'safeguard'].map(q => s + ' ' + q))]);
const ANYHP = [0, 1e9];   // no HP written: any HP, fainted included ("any" = any HP above 0)
function range(t) { let m; t = String(t).toLowerCase(); if (t === 'full') return ['full']; if (t === 'any') return [1, 1e9]; if (t === 'fainted') return [0, 0]; if ((m = /^(\d+)-(\d+)$/.exec(t))) return [+m[1], +m[2]]; if ((m = /^(\d+)\+$/.exec(t))) return [+m[1], 1e9]; if (/^\d+$/.test(t)) return [+t, +t]; return null; }
// "Masquerain 40+ + Paras" -> [{n, r, hp}]; hp = the HP as written ('' = none); n '*' = any mon (an if line whose foe fainted)
const side = t => t.split(/\s+\+\s+/).map(q => { q = q.trim(); if (q.toLowerCase() === 'none') return {n: 'none', r: [0, 0], hp: ''}; const y = /^(.+?)\s+(\S+)$/.exec(q), w = n => (n.toLowerCase() === 'any' ? '*' : n); if (y && range(y[2])) return {n: w(y[1]), r: range(y[2]), hp: y[2]}; return q && !/\s(vs|if)\s/i.test(' ' + q + ' ') ? {n: w(q), r: ANYHP.slice(), hp: ''} : null; });
const sideText = L => L.map(q => (q.n === '*' ? 'any' : q.n) + (q.hp ? ' ' + q.hp : '')).join(' + ');
// an event of the last turn: {ev: f flinched | c crit | a ate/used up its item | i came in | k fainted, n: mon|me|foe, side (crit), item}
const meFoe = n => (/^(me|foe)$/i.test(n) ? n.toLowerCase() : n);   // me / foe in any case
function evParse(z) { let y;
  if (/^flinched$/i.test(z)) return {ev: 'f', n: 'me'}; if ((y = /^(me|foe) crit$/i.exec(z))) return {ev: 'c', side: y[1].toLowerCase()};
  if ((y = /^(.+) flinched$/i.exec(z))) return {ev: 'f', n: meFoe(y[1])}; if ((y = /^(.+?) ate(?: (.+))?$/i.exec(z))) return {ev: 'a', n: meFoe(y[1]), item: y[2] ? id(y[2]) : ''};
  if ((y = /^(.+) came in$/i.exec(z))) return {ev: 'i', n: meFoe(y[1])}; return null; }
// did you mean: an unknown condition's likely rewrites, only those that parse (user, 2026-12-03: "Torterra def -1" said only "unknown condition")
// stages: a mon's name -> me/foe by the case's sides, stat words (defense, sp atk, speed ...), "def-1"; status words (burned, badly poisoned ...); typos
const STAT = {atk: 'atk', attack: 'atk', def: 'def', defense: 'def', defence: 'def', spa: 'spa', spatk: 'spa', spattack: 'spa', specialattack: 'spa', satk: 'spa',
  spd: 'spd', spdef: 'spd', spdefense: 'spd', spdefence: 'spd', specialdefense: 'spd', specialdefence: 'spd', sdef: 'spd', spe: 'spe', speed: 'spe'};
const STATUS = {encored: 'encore', loaf: 'loafing', loafs: 'loafing', truant: 'loafing', burn: 'brn', burned: 'brn', burnt: 'brn', paralyzed: 'par', paralysed: 'par', paralysis: 'par', para: 'par', paralyze: 'par',
  poison: 'psn', poisoned: 'psn', toxic: 'tox', toxiced: 'tox', badlypoisoned: 'tox', sleep: 'slp', asleep: 'slp', sleeping: 'slp', frozen: 'frz', freeze: 'frz',
  none: 'healthy', nostatus: 'healthy', fine: 'healthy'};
const PROTECTS = /(protect|detect|endure|kingsshield|spikyshield|banefulbunker|obstruct|silktrap|burningbulwark)$/;   // the moves that share the streak, for did-you-mean (the checker asks the dex)
const KEYWORDS = ['web', 'no web', 'foe web', 'no foe web', 'rocks', 'no rocks', 'spikes', 'no spikes', 'spikes 2', 'spikes 3', 'toxic spikes', 'no toxic spikes', 'toxic spikes 2', 'first turn', 'not first turn', 'flinched', 'me crit', 'foe crit', ...FIELD];
const lev = (a, b) => { const d = Array.from({length: a.length + 1}, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
// start: "Mon 140:tox": the status after the HP must be a real one. The sim stores any word as a status ("txc" became a status that did nothing yet
// blocked burns and poison: Torkoal looked safer than it was; user 2026-12-13). Words (toxic, burned) are read as the status; none/ok/healthy = no status.
// a state's hazard layers on our side as the words a case writes: spikes, spikes 2, toxic spikes ... (report tags; the editor's Fill turns them into conditions)
// the field at an open spot, for its row: "trick room 2 turns left", "sand" (no turn count: it does not run out), "me confused". rows: [{d, w}],
// every battle at the spot with its weight; name(i, d): the word for mon i. Turns left count the turn being chosen now (1 = its last turn).
// What only some of the battles have says so: "foe tailwind 1-2 turns left (60% of these)"; under 1% it is left out. No commas: a row's tags are split at them
function fieldTags(rows, name) { const M = new Map(), tot = rows.reduce((a, r) => a + r.w, 0) || 1, all = rows.length;
  for (const {d, w} of rows) for (const f of d.fx || []) { if (/^\d+:no item$/.test(f)) continue; const m = /^(\d+):(.*)$/.exec(f), k = m ? `${name(+m[1], d)} ${m[2]}` : f, t = (d.fxt || {})[f]; let e = M.get(k); if (!e) M.set(k, e = {w: 0, n: 0, lo: 99, hi: 0});
    e.w += w; e.n++; if (t) { e.lo = Math.min(e.lo, t); e.hi = Math.max(e.hi, t); } }
  return [...M].filter(([, e]) => e.n === all || e.w >= 0.01 * tot).map(([k, e]) => `${k}${e.hi ? ` ${e.lo === e.hi ? e.lo : e.lo + '-' + e.hi} turn${e.hi === 1 ? '' : 's'} left` : ''}${e.n === all ? '' : ` (${Math.min(99, Math.round(100 * e.w / tot))}% of these)`}`); }
const hzTags = d => [d.spikes ? 'spikes' + (d.spikes > 1 ? ' ' + d.spikes : '') : '', d.tspikes ? 'toxic spikes' + (d.tspikes > 1 ? ' ' + d.tspikes : '') : ''].filter(Boolean);
const startStatus = (mon, v) => { const ps = String(v).split(':'); if (ps.length < 2) return {v}; const raw = ps[1].trim(), w = raw.toLowerCase();
  let st = ST.includes(w) || /^slp[1-3]$/.test(w) ? w : ['', 'none', 'ok', 'healthy'].includes(w) ? '' : STATUS[id(w)] === 'healthy' ? '' : STATUS[id(w)];
  if (st === undefined) { const dist = q => lev(w, q) <= 1 ? 1 : lev(w, q) === 2 && w[0] === q[0] ? 2 : 9, best = Math.min(...ST.map(dist)), near = best < 9 ? ST.filter(q => dist(q) === best) : [];
    return {err: `start: ${mon} ${v}: "${raw}" is not a status (${ST.join(', ')}, slp1-slp3 for a sleep counter, none)` + (near.length ? `: did you mean ${near.map(q => `"${mon} ${[ps[0], q, ...ps.slice(2)].join(':')}"`).join(' or ')}?` : '')}; }
  return {v: [ps[0], st, ...ps.slice(2)].join(':').replace(/:+$/, '')}; };
function suggestCond(x, c) { const out = [], t = x.trim().replace(/\s+/g, ' '); let y;
  const sideOf = n => { const k = id(n); if (/^(me|foe)$/i.test(n)) return [n.toLowerCase()]; if ((c.our || []).length > 1 && [...c.our, ...(c.foes || [])].some(q => id(q.n) === k)) return [n]; if ((c.our || []).some(q => id(q.n) === k)) return ['me']; if ((c.foes || []).some(q => id(q.n) === k)) return ['foe']; return ['me', 'foe']; };
  // stages: [subject] stat value, the value maybe glued on ("def-1")
  if ((y = /^(?:(.+?) )?([a-z][a-z. ]*?) ?(!?[+-]?\d)$/i.exec(t)) && STAT[id(y[2])]) {
    const stat = STAT[id(y[2])]; let subj = y[1] ? sideOf(y[1]) : ['me', 'foe'];
    if (y[1] && /^(our|my)$/i.test(y[1])) subj = ['me']; if (y[1] && /^(their|the foe|foe's)$/i.test(y[1])) subj = ['foe'];
    for (const s of subj) out.push(`${s} ${stat} ${y[3]}`); }
  // status: [no/not] subject word ("Kingdra badly poisoned", "foe burned")
  if ((y = /^(not |no )?(.+?) (badly poisoned|[a-z]+)$/i.exec(t)) && STATUS[id(y[3])]) out.push(`${y[1] || ''}${y[2]} ${STATUS[id(y[3])]}`);
  // a side's field effect written without its side ("no light screen"): both sides, the negation kept (user, 2026-12-05)
  const ng = /^(no |not )/i.exec(t), neg = ng ? ng[0].toLowerCase() : '', bare = t.slice(neg.length);
  if (/^(tailwind|reflect|light screen|aurora veil|safeguard)$/i.test(bare)) for (const s of ['our', 'foe']) out.push(`${neg}${s} ${bare.toLowerCase()}`);
  // a typo in a fixed word ("frist turn", "trick rom", "no trick rom": the negation kept)
  // "used Spiky Shield last turn", "Protect guaranteed": whether the next one is certain is `ready`
  if ((y = /^(not |no )?(?:(.+?) )?(used) (.+?)(?: last turn)?$/i.exec(t) || /^(not |no )?()(.+?) (guaranteed|safe|up|available|works)$/i.exec(t))) { const us = /^used$/i.test(y[3]), mv = us ? y[4] : y[3];
    if (PROTECTS.test(id(mv)) && !/^(foe|the foe)$/i.test(y[2] || '') && !(y[2] && (c.foes || []).some(q => id(q.n) === id(y[2])))) out.push(`${us !== !!y[1] ? 'not ' : ''}${y[2] && !/^me$/i.test(y[2]) ? y[2] + ' ' : ''}${mv} ready`); }
  const best = KEYWORDS.map(k => [k, lev(bare.toLowerCase(), k)]).filter(([k, d]) => d > 0 && d <= Math.max(1, Math.floor(k.length / 4))).sort((a, b) => a[1] - b[1]);
  if (best.length) out.push(/^(no|not) /.test(best[0][0]) ? best[0][0] : neg + best[0][0]);
  return [...new Set(out)].filter(s => s.toLowerCase() !== t.toLowerCase() && !conds(s, {conds: [], mons: [], our: c.our, foes: c.foes}, true)); }
const unknownCond = (x, c) => { const s = suggestCond(x, c); return `unknown condition "${x}"` + (s.length ? `: did you mean ${s.map(q => `"${q}"`).join(' or ')}?` : ''); };
// conditions "web, Kingdra alive, me 1-20, not flinched" onto case c; returns an error text or ''
function conds(str, c, noSuggest) {
  // a mon's name and nothing else: not a negation, a half-written condition or "our" / "their" (those get a did-you-mean)
  const isMon = n => !/^(no|not|our|my|their|foe's|the)\b/i.test(n) && !/\b(not|no)$/i.test(n) && (c.our || []).concat(c.foes || [], c.mons, c.conds).some(q => q.n && q.n !== '*' && q.n !== 'none' && id(q.n) === id(n));
  // "Togedemaru Spiky Shield left": the move with the mon of the case that has it named before it ("me" = the first one)
  const onMon = t => { const on = (c.our || []).map(q => q.n).filter(n => n !== '*' && n !== 'none' && t.toLowerCase().startsWith(n.toLowerCase() + ' ')).sort((a, b) => b.length - a.length)[0]; return Object.assign({move: on ? t.slice(on.length).trim() : t}, on ? {on} : {}); };
  // "foe Bolt Beak left", "Dracozolt Bolt Beak 2+ left": PP of a move of the foe named before it (foe, or a foe the case names); null when none is (2026-12-23, PP stalls)
  const onFoe = t => { const n = ['foe', ...(c.foes || []).map(q => q.n).filter(q => q !== '*' && q !== 'none')].filter(q => t.toLowerCase().startsWith(q.toLowerCase() + ' ')).sort((a, b) => b.length - a.length)[0], mv = n && t.slice(n.length).trim(); return mv ? {pp: id(mv), move: mv, n: n.toLowerCase() === 'foe' ? 'foe' : n, foe: true} : null; };
  for (const x of (str || '').split(/,|\s+and\s+/i).map(y => y.trim()).filter(Boolean)) { let y; const xl = x.toLowerCase();   // conditions: 'a, b' or 'a and b' (no mon, move or item name has ' and ')
    const ng = /^(not|no) (.+)$/i.exec(x), neg = ng && evParse(ng[2]), ev = neg || evParse(x);   // "not flinched" is a negation, not a mon called "not"
    if (ev) { if (neg) ev.not = true; c.conds.push(ev); c.events = true; continue; }
    if (['web', 'no web', 'foe web', 'no foe web', 'rocks', 'no rocks', 'first turn', 'not first turn'].includes(xl)) c.conds.push({f: xl});
    else if ((y = /^(no |not )?(toxic )?spikes(?: (\d+))?$/i.exec(x))) { const tx = !!y[2], lv = y[3] ? +y[3] : 1, top = tx ? 2 : 3;   // hazards on our side, as rocks: "spikes 2" = at least 2 layers (user, 2026-12-13)
      if (lv < 1 || lv > top) return `${x}: ${tx ? 'toxic spikes' : 'spikes'} go up to ${top} layers (${tx ? 'toxic spikes, toxic spikes 2' : 'spikes, spikes 2, spikes 3'}; no ... = none, no ... 2 = fewer than 2)`;
      c.conds.push(Object.assign({hz: tx ? 'tspikes' : 'spikes', lv}, y[1] ? {not: true} : {})); }
    else if (FIELD.has(xl.replace(/^no(t)? /, ''))) c.conds.push({fx: xl.replace(/^no(t)? /, ''), not: /^no/.test(xl)});
    else if ((y = /^(no |not )?(.+?)( not| no)? (confused|encore|substitute|destiny bond|loafing|no item)$/i.exec(x))) c.conds.push(Object.assign({mk: y[4].toLowerCase(), n: meFoe(y[2])}, y[1] || y[3] ? {not: true} : {}));
    else if ((y = /^(.+?) (atk|def|spa|spd|spe|accuracy|evasion) (!?)([+-]?\d)$/i.exec(x)) && (/^(me|foe)$/i.test(y[1]) || isMon(y[1]))) c.conds.push(Object.assign({b: y[2].toLowerCase(), who: meFoe(y[1]), not: !!y[3], v: +y[4]}, /^(me|foe)$/i.test(y[1]) ? {} : {n: y[1]}));   // a named mon's stages: the one in (on the bench they are 0)
    else if ((y = /^(not |no )?(.+?) first turn$/i.exec(x)) && isMon(y[2])) c.conds.push(Object.assign({ft: true, n: y[2]}, y[1] ? {not: true} : {}));   // doubles: which of our two mons just came in
    else if ((y = /^(no |not )?(.+?)(?: (\d+\+?|\d+-\d+))? left$/i.exec(x))) c.conds.push(Object.assign(onFoe(y[2]) || (q => Object.assign({pp: id(q.move)}, q))(onMon(y[2])), y[3] ? {r: range(y[3])} : {}, y[1] ? {not: true} : {}));   // PP: our active mon can (not) still use the move; with a count (2+, 1, 1-2) its PP is in that range
    else if ((y = /^(no |not )?(.+?)(?: (\d+\+?|\d+-\d+))? spare$/i.exec(x))) c.conds.push(Object.assign((q => Object.assign({spare: id(q.move)}, q))(onMon(y[2])), y[3] ? {r: range(y[3])} : {}, y[1] ? {not: true} : {}));   // PP beyond what save: keeps back for foes still to come
    else if ((y = /^(no |not )?(.+?) ready$/i.exec(x))) {   // a Protect-like move that is certain to work now; a mon of the case can be named before it
      const on = c.our.map(q => q.n).filter(n => n !== '*' && n !== 'none' && y[2].toLowerCase().startsWith(n.toLowerCase() + ' ')).sort((a, b) => b.length - a.length)[0], mv = (on ? y[2].slice(on.length) : y[2].replace(/^me /i, '')).trim();
      c.conds.push(Object.assign({rd: id(mv), move: mv}, on ? {on} : {}, y[1] ? {not: true} : {})); }
    else if ((y = /^(.+) dead$/i.exec(x))) return "dead isn't part of Line any more: write \"" + y[1] + ' fainted\"';
    else if ((y = /^(no |not )?(.+?) (fainted|alive)$/i.exec(x))) c.mons.push({n: meFoe(y[2]), r: (y[3].toLowerCase() === 'fainted') !== !!y[1] ? [0, 0] : [1, 1e9]});   // <mon> fainted: down now, at any later decision; "not <mon> fainted" = alive
    else if ((y = /^(not |no )?(.+?)( not| no)? (\S+)$/i.exec(x)) && (ST.includes(y[4].toLowerCase()) || y[4].toLowerCase() === 'healthy')) c.conds.push(Object.assign({n: meFoe(y[2]), s: y[4].toLowerCase() === 'healthy' ? '' : y[4].toLowerCase()}, y[1] || y[3] ? {not: true} : {}));
    else if ((y = /^(.+) (\S+)$/.exec(x)) && range(y[2])) c.mons.push({n: meFoe(y[1]), r: range(y[2])}); else return noSuggest ? 'unknown' : unknownCond(x, c); }
  return ''; }
// a trust block's ends: line -> what the checker sets when the block ends (tool/checker/trust.js applies it); {err} when it can't
// v1: the foe in now faints; our mon's HP range, status, stages (exact), no item, PP left (n left / no X left), field effects that are gone (no ...)
// doubles: one or both foes faint, and each of our two mons can have its own HP, status, stages, item and PP; every one is named (endsFor)
function endsOf(text, party) {
  const names = party.map(p => String(p).replace(/\{.*/, '').replace(/@.*/, '').trim()), c = {conds: [], mons: [], our: names.map(n => ({n}))}, e = conds(text, c); if (e) return {err: e}; const ours = n => n === 'me' || names.some(p => id(p) === id(n));
  const out = {fainted: null, faints: [], mons: [], clear: []}, of = n => { let m = out.mons.find(q => id(q.n) === id(n)); if (!m) out.mons.push(m = {n, hp: null, status: undefined, boosts: {}, noItem: false, pp: {}}); return m; };
  for (const m of c.mons) { const dead = m.r[0] === 0 && m.r[1] === 0;
    if (dead) { if (ours(m.n)) return {err: `${m.n} fainted: a trust block ends with the foe fainted (put a death in risk:)`}; out.faints.push(m.n); continue; }
    if (!ours(m.n)) return {err: `${m.n} ${m.r.join('-')}: only our mon's HP can be set (the foe faints)`}; const q = of(m.n); if (q.hp) return {err: 'one HP range for our mon'}; q.hp = m.r; }
  if (!out.faints.length) return {err: 'say which foe faints (Kingdra fainted)'}; out.fainted = out.faints[0];
  for (const x of c.conds) {
    if (x.b) { const n = x.n || x.who; if (!ours(n) || x.not) return {err: 'stages: our mon, an exact stage (me def -1)'}; of(n).boosts[x.b] = x.v; }
    else if (x.s !== undefined) { if (x.not || !ours(x.n)) return {err: 'status: our mon, as it is at the end (Torterra brn, me healthy)'}; of(x.n).status = x.s; }
    else if (x.mk) { if (x.mk !== 'no item' || x.not || !ours(x.n)) return {err: `${x.n} ${x.mk}: only "<our mon> no item" (an item used up)`}; of(x.n).noItem = true; }
    else if (x.foe) return {err: `${text}: a trust block ends with that foe fainted, so its PP is not something to set`};
    else if (x.pp) { const q = of(x.on || ''); if (x.r) q.pp[x.pp] = x.r[0]; else if (x.not) q.pp[x.pp] = 0; else return {err: `${x.move} left: say how many (${x.move} 0 left, ${x.move} 2 left)`}; }
    else if (x.fx) { if (!x.not) return {err: `${x.fx}: trust blocks can only end a field effect (no ${x.fx})`}; out.clear.push(x.fx); }
    else return {err: `${text}: not something a trust block can set (HP, status, stages, no item, PP left, no <field effect>)`}; }
  return out; }
// what an ends: line has to say for the case that calls it: singles, one foe and one mon of ours; doubles, every mon by name
function endsFor(E, c) {
  if (c.our.length < 2 && c.foes.length < 2) return E.faints.length > 1 ? 'one foe faints in a trust block' : new Set(E.mons.filter(m => m.n && m.n !== 'me').map(m => id(m.n))).size > 1 ? 'only the mon that is in can be set' : '';
  if (E.faints.includes('foe') || E.mons.some(m => m.n === 'me')) return 'name the mons (with two on a side, me and foe say too little)';
  const off = E.mons.find(m => m.n && !c.our.some(q => q.n === '*' || id(q.n) === id(m.n))), offF = E.faints.find(n => !c.foes.some(q => q.n === '*' || within(q.n, n) || within(n, q.n))); return off ? `${off.n} is not in there` : offF ? `${offF} is not in there` : ''; }
// Statements over several lines (user, 2026-12-02: long doubles cases scrolled sideways; no semicolons). A line indented deeper than the first
// line of the statement above continues it when that statement is not finished (a case with no -> yet, or ending in -> | > + , vs if and) or when
// the line starts with -> | > + , vs and. Headers (party:, start:, sacks:, ends: ...) go on after a trailing or before a leading comma, live: before
// a leading --, plan: and edit: onto any deeper line. Block headers ending in : never continue. Comments are stripped per line first; the joined statement
// sits on its first line (its line number in every message), the lines it took become empty.
//   Medicham full + Golisopod full
//     vs Perrserker full + Meowstic full
//     -> Fake Out > Perrserker
//      | First Impression > Meowstic
const KEYLINE = /^(trainer|box|party|start|sacks|live|save|turns|edit|plan|ends|risk):/i, OPEN_TAIL = /(->|\||>|\+|,|\bvs|\bif|\band)$/i, LEAD = /^(->|\||>|\+|,|vs\b|and\b)/i;
const codeOf = raw => (/^\s*live:/i.test(raw) ? raw : raw.replace(/^\s*trainer:/i.test(raw) ? /#(?!\d).*/ : /#.*/, ''));
const indentOf = raw => /^[ \t]*/.exec(raw)[0].replace(/\t/g, '    ').length;
function continues(stmt, next) {   // stmt: the statement so far (trimmed code), next: the next line's trimmed code; the caller checked next is deeper
  const key = KEYLINE.exec(stmt); if (key) { const k = key[1].toLowerCase(); return /,$/.test(stmt) || /^,/.test(next) || (k === 'live' && /^--/.test(next)) || k === 'plan' || k === 'edit'; }
  if (/:$/.test(stmt)) return false; return !/->/.test(stmt) || OPEN_TAIL.test(stmt) || LEAD.test(next); }
// an edit: block's lines are one change each: joined with a comma (unless one is already there); everything else joins with a space
const glue = (stmt, next) => (/^edit:/i.test(stmt) && !/[:,]$/.test(stmt) && !/^,/.test(next) ? ', ' : ' ');
// Block comments (user, 2026-12-18): a run of exactly three # opens one and the next run of exactly three closes it, on the same line or a
// later one (CoffeeScript's ###). #, ## and #### stay line comments, and a ### after a line comment's # is part of that comment. A trainer:
// line's #2 stays part of the name; a live: line never opens one (its text is the game's). The commented text becomes spaces, so every line
// keeps its length and its number; `open` is the line of a block that never closes (null when all are closed).
function maskBlocks(lines) {
  const out = []; let open = null;
  const runAt = (raw, i) => { let e = i; while (raw[e] === '#') e++; return e - i; };
  const triple = (raw, i) => { for (let j = raw.indexOf('#', i); j >= 0; j = raw.indexOf('#', j)) { const n = runAt(raw, j); if (n === 3) return j; j += n; } return -1; };
  lines.forEach((raw, k) => {
    if (open === null && /^\s*live:/i.test(raw)) { out.push(raw); return; }
    const trainer = /^\s*trainer:/i.test(raw); let s = '', i = 0;
    while (i < raw.length) {
      if (open !== null) { const j = triple(raw, i); if (j < 0) { s += ' '.repeat(raw.length - i); break; } s += ' '.repeat(j + 3 - i); i = j + 3; open = null; continue; }
      const h = raw.indexOf('#', i); if (h < 0) { s += raw.slice(i); break; }
      const n = runAt(raw, h);
      if (n === 3) { s += raw.slice(i, h) + '   '; i = h + 3; open = k; continue; }
      if (trainer && n === 1 && /\d/.test(raw[h + 1] || '')) { s += raw.slice(i, h + 1); i = h + 1; continue; }
      s += raw.slice(i); break; }   // a line comment: the rest of the line, as before (codeOf strips it)
    out.push(s); });
  out.open = open; return out; }
function joinLines(text) {   // physical lines -> the same number of lines, each statement whole on its first line
  const L = maskBlocks(text.split('\n')), out = L.slice(); out.open = L.open; let at = -1, ind = 0, stmt = '';
  L.forEach((raw, k) => { const code = codeOf(raw).trim(); if (!code) { out[k] = ''; return; }
    if (at >= 0 && indentOf(raw) > ind && continues(stmt, code)) { stmt += glue(stmt, code) + code; out[at] = ' '.repeat(ind) + stmt; out[k] = ''; return; }
    at = k; ind = indentOf(raw); stmt = code; out[k] = ' '.repeat(ind) + code; });
  return out; }
const one = t => { if (!/^(switch|send|trust)\s/i.test(t)) t = t.replace(/^([^>]+?)\s+mega(\s*>\s*[^>]+?)(?:\s+mega)?(?=\s+to\s|$)/i, '$1$2 mega');   /* "U-turn mega > Meowstic to Roserade" is "U-turn > Meowstic mega to Roserade" */ const tr = /^trust\s+(\S+)$/i.exec(t); if (tr) return {kind: 'trust', name: tr[1]}; const a = /^(switch|send)\s+(.+)$/i.exec(t), pv = /^(.+?)\s+to\s+(.+)$/i.exec(t), b = /^(.+?)(?:\s*>\s*(.+?))?( mega)?$/i.exec(t); return t.toLowerCase() === 'steer' ? {kind: 'steer'} : t === '-' ? {kind: '-'} : a ? {kind: a[1].toLowerCase(), to: a[2]} : pv ? (q => ({kind: 'move', move: q[1], ...(q[2] ? {target: q[2]} : {}), ...(q[3] ? {mega: true} : {}), pivotTo: pv[2]}))(/^(.+?)(?:\s*>\s*(.+?))?( mega)?$/i.exec(pv[1])) : {kind: 'move', move: b[1], target: b[2], mega: !!b[3]}; };   // "U-turn to Linoone-Galar": the move, then that send-in when it pivots
// Tag battles: an NPC partner has our second slot and picks its own moves and send-ins. {partner, mons}: whose and which (sim2.js TAG_PARTNER has
// the parties; test.js checks that the two agree). A line writes one action, for our mon; the partner's mon can be named beside it, or left out.
const TAGS = [{at: /archie.*pyre/, partner: 'Chelle', mons: ['Delcatty', 'Rhyperior', 'Venusaur']}, {at: /(maxie|tabitha).*space/, partner: 'Steven', mons: ['Dialga', 'Metagross', 'Steelix']}];
const tagOf = trainer => { const t = TAGS.find(q => q.at.test(id(trainer || ''))); return t ? {partner: t.partner, mons: t.mons.slice()} : null; };
const partyIds = plan => (plan.party || []).map(p => id(String(p).replace(/\{.*/, '').replace(/@.*/, '')));
const tagMon = (plan, n) => { const k = id(n), own = partyIds(plan); return plan.tag.mons.some(m => id(plan.tag.partner + m) === k || (id(m) === k && !own.includes(k))); };
// a tag case's actions: one for our mon, '-' for the partner's slot when it is named; c.npc = that slot. Returns an error, or ''
function tagActs(plan, c) {
  const T = plan.tag, own = partyIds(plan), has = c.our.map(q => tagMon(plan, q.n));
  if (c.our.length > 2) return 'two mons on a side at most';
  if (!has.includes(false)) return `name your own mon too: ${T.partner} has ${c.our.map(q => q.n).join(' and ')}`;
  if (c.our.length === 2) { const o = c.our.findIndex(q => own.includes(id(q.n))), p = has.indexOf(true); c.npc = p >= 0 ? p : o < 0 ? 1 : 1 - o;
    if (own.includes(id(c.our[c.npc].n))) return `${c.our[0].n} and ${c.our[1].n} can't both be in: the other slot is ${T.partner}'s`; }
  if (c.acts.length === 2) { const k = c.npc === undefined ? c.acts.findIndex(a => a.kind === '-') : c.npc; if (k < 0 || c.acts[k].kind !== '-') return `one action, for your mon: ${T.partner} picks their own moves and send-ins`; c.acts.splice(k, 1); }
  if (c.acts.length !== 1) return `one action, for your mon: ${T.partner} picks their own moves and send-ins`;
  const a = c.act = c.acts[0]; if (c.npc === undefined) return '';
  const q = c.our[1 - c.npc]; if (a.kind === 'send' && !(q.r[0] === 0 && q.r[1] === 0) && !c.mons.some(x => x.r[0] === 0 && x.r[1] === 0 && id(x.n) === id(q.n))) return `say that your mon fainted ("${q.n === '*' ? 'any' : q.n} fainted + ${c.our[c.npc].n === '*' ? 'any' : c.our[c.npc].n} vs ... -> send ${a.to}")`;
  tagFill(c); return ''; }
const tagFill = c => { const a = c.act; c.acts = a.kind === 'steer' || a.kind === 'trust' || a.kind === 'def' ? c.our.map(() => a) : c.our.map((_, i) => (i === c.npc ? {kind: '-'} : a)); c.act = c.acts[0]; };
// one case from its parts; mu = {our, foes, cs (condition text), inherit (from a parent case)} of the matchup it is written in
function mk(plan, k, s, mu, cs, act, full) {
  const at = `line ${k + 1}: `, c = {line: k + 1, fight: plan.fights && plan.fights.length ? plan.fights.length - 1 : 0, text: s, src: s, our: mu.our.map(q => Object.assign({}, q, {r: q.r.slice()})), foes: mu.foes.map(q => Object.assign({}, q, {r: q.r.slice()})), conds: [], mons: [], then: null, depth: 0};
  if (!full) { c.cs = [mu.cs, cs].filter(Boolean).join(', '); c.actText = act; if (mu.inherit) c.inherit = true; }
  for (const x of [mu.cs, cs]) { const e = conds(x, c); if (e) return plan.errors.push(at + e), null; }
  if (full) { const own = c.mons.find(x => x.r[0] === 0 && x.r[1] === 0 && c.our.some(q => id(q.n) === id(x.n))); if (own) return plan.errors.push(at + 'write a send-in as "' + own.n + ' fainted vs ' + sideText(c.foes) + ' -> ' + act.trim() + '", not with "if ' + own.n + ' fainted"'), null; }
  c.acts = act.split('|').map(t => one(t.trim())); c.act = c.acts[0];
  if (plan.tag) { const e = tagActs(plan, c); if (e) return plan.errors.push(at + e), null; }
  if (c.our.length > 1 && c.acts.length === 1) { const a = c.act, down = c.our.map(q => (q.r[0] === 0 && q.r[1] === 0) || c.mons.some(x => x.r[0] === 0 && x.r[1] === 0 && id(x.n) === id(q.n)));
    if (a.kind === 'steer' || a.kind === 'trust') c.acts = c.our.map(() => a); else if (a.kind === 'move' && !a.target && !a.mega && !a.pivotTo && /^[A-Za-z_][\w-]*$/.test(a.move)) c.whole = true;   // a phase (resolved once every def is read)
    else if (a.kind === 'send') { if (!down.includes(true)) return plan.errors.push(at + `say which mon fainted ("${c.our[0].n} fainted + ${c.our[1].n} vs ... -> send ${a.to}")`), null; const k = down.indexOf(true); c.acts = c.our.map((_, i) => (i === k ? a : {kind: '-'})); c.act = c.acts[0]; } }
  if (c.our.length > 1 && !c.whole && c.acts.length !== c.our.length) return plan.errors.push(at + `${c.our.length} mons but ${c.acts.length} action(s); write one per mon, separated by |`), null;
  // an if line: a mon that came in takes its side's slot; the foe it was facing named fainted frees the foe slot
  // doubles: a foe named fainted frees its slot for whoever replaced it; a foe that came in has the freed slot, or else either one ("any + Wyrdeer")
  if (c.inherit && (c.our.length === 2 || plan.tag) && c.foes.length === 2) { const any = () => ({n: '*', r: ANYHP.slice(), hp: ''}), isFoe = n => c.foes.some(q => id(q.n) === id(n)), party = partyIds(plan).concat(plan.tag ? plan.tag.mons.flatMap(m => [id(m), id(plan.tag.partner + m)]) : []);
    for (const x of c.mons) if (x.r[0] === 0 && x.r[1] === 0 && !party.includes(id(x.n)) && isFoe(x.n)) c.foes[c.foes.findIndex(q => id(q.n) === id(x.n))] = any();
    for (const x of c.conds) if (x.ev === 'i' && !x.not && x.n && !/^(me|foe)$/.test(x.n) && !party.includes(id(x.n)) && !isFoe(x.n)) { const k = c.foes.findIndex(q => q.n === '*'), it = {n: x.n, r: ANYHP.slice(), hp: ''}; if (k >= 0) c.foes[k] = it; else c.foes = [any(), it]; } }
  if (c.inherit && plan.tag && c.our.length === 1) for (const x of c.conds) if (x.ev === 'i' && !x.not && partyIds(plan).includes(id(x.n))) c.our[0] = {n: x.n, r: ANYHP.slice(), hp: ''};
  if (c.inherit && c.our.length === 1 && !(plan.tag && c.foes.length === 2)) { const party = partyIds(plan).concat(plan.tag ? plan.tag.mons.map(id) : []);
    for (const x of c.mons) if (x.r[0] === 0 && x.r[1] === 0 && !party.includes(id(x.n)) && id(c.foes[0].n) === id(x.n)) c.foes[0] = {n: '*', r: ANYHP.slice(), hp: ''};
    for (const x of c.conds) { if (!x.ev || x.not || !x.n || x.n === 'me' || x.n === 'foe') continue;
      if (x.ev === 'i') { if (party.includes(id(x.n))) c.our[0] = {n: x.n, r: ANYHP.slice(), hp: ''}; else c.foes[0] = {n: x.n, r: ANYHP.slice(), hp: ''}; }
    } }
  c.me = c.our[0].n; c.mh = c.our[0].r; c.foe = c.foes[0].n; c.fh = c.foes[0].r; if (c.cs !== undefined) c.text = `${sideText(c.our)} vs ${sideText(c.foes)}${c.cs ? ' if ' + c.cs : ''} -> ${c.actText}`;
  return c; }
// the matchup an if / then line without "vs" continues: the parent's mons (no HP, no conditions), with a switch or send-in already made
const after = c => ({inherit: true, our: c.our.map((q, k) => { const a = c.acts[k]; return a && (a.kind === 'switch' || a.kind === 'send') ? {n: a.to, r: ANYHP.slice(), hp: ''} : {n: q.n, r: q.n === 'none' ? [0, 0] : ANYHP.slice(), hp: ''}; }).filter((_, k) => k !== c.npc), foes: c.foes.map(q => ({n: q.n, r: q.n === 'none' ? [0, 0] : ANYHP.slice(), hp: ''})), cs: ''});
const EXPECT = 'expected: <mon> [HP] [+ <mon> [HP]] vs <foe> [HP] [+ <foe> [HP]] [if ...] -> <action> [| <action>]';
function parse(text) {
  const plan = {cases: [], rules: [], errors: [], defs: {}}; const stack = [];   // stack: {t: 'case'|'block'|'then'|'def', ind, c, mu, parent}
  const JL = joinLines(text); if (JL.open !== null && JL.open !== undefined) plan.errors.push(`line ${JL.open + 1}: ### opens a block comment that is never closed (close it with another ###)`);
  JL.forEach((raw, k) => { const s = (/^\s*live:/i.test(raw) ? raw : raw.replace(/^\s*trainer:/i.test(raw) ? /#(?!\d).*/ : /#.*/, '')).trim(), at = `line ${k + 1}: `, err = e => { plan.errors.push(at + e); }; if (!s) return; let m;
    const ind = /^[ \t]*/.exec(raw)[0].replace(/\t/g, '    ').length; while (stack.length && stack[stack.length - 1].ind >= ind) stack.pop();
    const box = [...stack].reverse().find(x => x.t !== 'case'), top = stack[stack.length - 1];
    if ((m = /^def\s+(.*?)\s*:$/i.exec(s))) {   // a helper: its cases decide once a case calls it (-> name)
      if (box) return err('def goes at the left margin, outside every block'); const nm = m[1];
      if (!/^[A-Za-z_][\w-]*$/.test(nm) || nm.toLowerCase() === 'steer') return err(`def ${nm}: a helper name is letters, digits, _ and - (lopunny_entry), not steer`); if (plan.defs[nm.toLowerCase()]) return err(`def ${nm} is already defined at line ${plan.defs[nm.toLowerCase()].line}`);
      plan.defs[nm.toLowerCase()] = {name: nm, line: k + 1}; stack.push({t: 'def', ind, name: nm, line: k + 1}); return; }
    if ((m = /^trust\s+(.*?)\s*:$/i.exec(s))) {   // a trust block: "trust me" (user, 2026-12-01; docs/design/line_trust.md): the checker takes plan / ends / risk as written
      if (box) return err('trust goes at the left margin, outside every block'); const nm = m[1], kk = nm.toLowerCase();
      if (!/^[A-Za-z_][\w-]*$/.test(nm)) return err(`trust ${nm}: a name is letters, digits, _ and - (kingdra_grind)`); if ((plan.trusts || {})[kk] || plan.defs[kk]) return err(`${nm} is already defined`);
      (plan.trusts = plan.trusts || {})[kk] = {name: nm, line: k + 1, plan: '', endsText: '', risk: null}; stack.push({t: 'trust', ind, name: kk}); return; }
    if (box && box.t === 'trust') { const T = plan.trusts[box.name];   // plan: / ends: / risk:, and more plan text on the lines after plan:
      if ((m = /^plan:\s*(.*)$/i.exec(s))) { T.plan = m[1]; T.inPlan = true; return; }
      if ((m = /^ends:\s*(.*)$/i.exec(s))) { T.endsText = m[1]; T.endsLine = k + 1; T.inPlan = false; return; }
      if ((m = /^risk:\s*(.*)$/i.exec(s))) { T.inPlan = false; const y = /^(\d+(?:\.\d+)?)\s*%$/.exec(m[1].trim()); if (!y || +y[1] > 100) return err('risk: wants a percent (risk: 0.1%)'); T.risk = +y[1] / 100; return; }
      // a near-miss key ("end:", "risks:") would otherwise be read as more plan text, and the block only said "needs ends:" (user, 2026-12-05)
      if ((m = /^([a-z]+)\s*:/i.exec(s))) { const w = m[1].toLowerCase(), near = ['plan', 'ends', 'risk'].find(q => lev(w, q) <= 1 || (w.length >= 3 && w.startsWith(q.slice(0, 3))));
        if (near) { (T.miss = T.miss || []).push(near); return err(`${m[1]}: a trust block's keys are plan, ends and risk: did you mean "${near}:"?`); } }
      if (T.inPlan) { T.plan += (T.plan ? ' ' : '') + s; return; }
      return err('inside a trust block: plan: <text>, ends: <conditions>, risk: <N>% (cases are not checked here; see docs/design/line_trust.md)'); }
    // else is not part of Line (2026-11-28): a spot no case covers is an unplanned steer, -> steer on a case is a planned one
    if (/^else\b/i.test(s)) return err("else isn't part of Line any more: spots no case covers are unplanned steers; delete this line");
    if ((m = /^save:\s*(.+?)\s+for\s+(.+)$/i.exec(s))) { (plan.saveRaw = plan.saveRaw || []).push({text: m[1].trim(), foes: m[2].split(/,|\s+and\s+/i).map(x => x.trim()).filter(Boolean), line: k + 1, at}); return; }
    if (/^save:/i.test(s)) { plan.errors.push(at + 'save: wants <mon> <move> for <foe>, <foe> (save: Togedemaru Fake Out for Combusken, Poliwhirl)'); return; }
    if ((m = /^turns:\s*(.*)$/i.exec(s))) { const n = +m[1]; if (Number.isInteger(n) && n >= 1 && n <= 200) plan.horizon = n; else plan.errors.push(at + 'turns: wants a whole number of turns from 1 to 200 (default 40)'); return; }
    if ((m = /^edit:\s*(.*)$/i.exec(s))) { if (plan.fights && plan.fights.length > 1) return err('edit: goes above the second trainer: line (a gauntlet is one party all the way)');
      if (!m[1].trim()) return err('edit: wants changes to party mons, indented under it, one per line (Torterra lvl: 40, Torterra Earthquake > Bulldoze)'); (plan.editRaw = plan.editRaw || []).push({text: m[1], line: k + 1, at}); return; }
    if ((m = /^(trainer|box|party|start|sacks|live):\s*(.*)$/i.exec(s))) { const L = m[2].split(/,(?![^{]*\})/).map(x => x.trim()).filter(Boolean); m[1] = m[1].toLowerCase();
      if (m[1] !== 'trainer' && plan.fights && plan.fights.length > 1) return err(`${m[1]}: goes above the second trainer: line (a gauntlet is one party all the way: no healing or swaps between its fights)`);
      if (m[1] === 'trainer') { const fs = plan.fights = plan.fights || []; if (!fs.length) { plan.trainer = m[2]; const T = tagOf(m[2]); if (T) plan.tag = T; } else if (fs.some(f => f.trainer.toLowerCase() === m[2].toLowerCase())) err(`trainer ${m[2]} is already a fight of this gauntlet (line ${fs.find(f => f.trainer.toLowerCase() === m[2].toLowerCase()).line})`); fs.push({trainer: m[2], line: k + 1}); }   // several trainer: headers = a back-to-back gauntlet, the cases below each one are its fight (user, 2026-12-03: the Winstrates)
      else if (m[1] === 'box' || m[1] === 'live') plan[m[1]] = m[2]; else if (m[1] === 'start') { plan.start = {}; plan.startLine = k + 1; for (const x of L) { const y = /^(.*\S)\s+(\S+)$/.exec(x); if (!y) plan.errors.push(at + `start: ${x}`); else { const v = startStatus(y[1], y[2]); if (v.err) plan.errors.push(at + v.err); else plan.start[y[1]] = /^\d+$/.test(v.v) ? +v.v : v.v; } } } else plan[m[1]] = L; return; }
    // what this line sits in: the nearest block, then block or def above it (case lines only matter to an if / then)
    let body = s, parent = null, mu = null, inBlock = false, kw = null, bare = false, chain = !!(box && box.chain);
    if (box && box.t === 'def') parent = {line: box.line, depth: 0, helper: box.name, def: true}; else if (box) { parent = box.parent || null; mu = box.mu; inBlock = box.t === 'block'; }
    if ((m = /^(then|if)\b\s*(:)?\s*(.*)$/i.exec(s)) && ((m[1] = m[1].toLowerCase()) === 'then' || (top && top.t === 'case') || !box || box.t === 'def')) {   // an if / then line under a case
      if (!top || top.t !== 'case') return err(`${m[1]} goes under the case it continues, indented deeper than that case`);
      parent = top.c; mu = after(top.c); inBlock = false; kw = m[1]; bare = m[1] === 'then' && m[2] === undefined && /^->/.test(m[3]);
      // steps: from the second bare "then ->" on, each hangs from the one before it, and so do the if lines written between them
      if (top.c.last && (bare || top.c.steps)) { const last = top.c.last;
        if (!top.c.steps) { top.c.steps = top.c.step = last.seq = true; plan.cases.forEach((q, i) => { if (q.then !== top.c.line || q === last || q.line < last.line) return;
          const n = q.redo ? mk(plan, q.line - 1, q.redo[0], after(last), q.redo[1], q.redo[2], false) : q; if (n) plan.cases[i] = Object.assign(n, {then: last.line, depth: last.depth + 1, kw: q.kw}, q.helper ? {helper: q.helper} : {}); }); }
        last.step = true; parent = last; mu = after(last); chain = true; }
      if (m[2] !== undefined) { if (m[1] === 'if') return err('if takes conditions and an action: if <conditions> -> <action> (then: opens a block)'); if (m[3]) return err('then: starts a block; write its cases on the lines below, indented'); stack.push({t: 'then', ind, parent, mu, chain}); return; }
      body = m[3]; if (!body) return err(`${m[1]} needs a case: ${m[1]} <conditions> -> <action>`);
    }
    let c = null;
    if ((m = /^(.+?)\s+vs\s+(.+?)(?:\s+if\s+(.+?))?\s*:$/i.exec(body)) && !/->/.test(body)) {   // matchup block header
      if (inBlock) return err('matchup blocks do not nest (a then block can hold one)'); if (kw) return err(`${kw} <case> takes one case; use then: for a block`);
      const our = side(m[1]), foes = side(m[2]); if ([...our, ...foes].includes(null)) return err(EXPECT);
      const probe = {conds: [], mons: [], our, foes}, e = conds(m[3], probe); if (e) return err(e);
      stack.push({t: 'block', ind, mu: {our, foes, cs: m[3] || ''}, parent, chain}); return; }
    if ((m = /^(.+?)\s+vs\s+(.+?)(?:\s+if\s+(.+?))?\s*->\s*(.+)$/i.exec(body))) {   // a full case
      if (inBlock) return err(`inside a matchup block write "[conditions] -> action" (a full case can go in a then block)`);
      const our = side(m[1]), foes = side(m[2]); if ([...our, ...foes].includes(null)) return err(EXPECT); c = mk(plan, k, body, {our, foes, cs: ''}, m[3], m[4], true); }
    else if ((m = /^(?:if\b\s*)?(.*?)\s*->\s*(.+)$/i.exec(body))) {   // "[if] [conditions] -> action": the matchup comes from the block or the parent case
      if (!mu) return err(box && box.t === 'def' ? 'a def has no matchup: write full cases (A vs B -> action) or matchup blocks' : 'a line with no "vs" needs a matchup: put it under "A vs B:" or under a case with if'); c = mk(plan, k, body, mu, m[1], m[2], false); if (c && kw) Object.defineProperty(c, 'redo', {value: [body, m[1], m[2]]}); }
    else return err(EXPECT);
    if (!c) return; if (kw) c.kw = kw; if (parent) { c.then = parent.line; c.depth = parent.depth + 1; if (parent.def) c.helper = parent.helper; }
    // if lines don't nest: an if / then under an ordinary case is fine (a main-line case, a matchup-block line, a def's case), but not under
    // another if / then line (or a then: block's case); that branch goes to a def (a phase) instead
    if (parent && !chain && !parent.def && parent.then != null && !parent.helper) return err(`${kw || 'then'} lines can't nest; hand this branch to a def (phase) with -> name`);
    if (bare) { if (chain) c.seq = true; Object.defineProperty(top.c, 'last', {value: c, writable: true, configurable: true}); }
    plan.cases.push(c); stack.push({t: 'case', ind, c}); });
  // -> name calls a helper
  for (const c of plan.cases) { c.acts.forEach((a, j) => { if (a.kind !== 'move') return; const d = plan.defs[String(a.move).toLowerCase()];
      if (d && c.npc !== undefined && c.acts.length > 1) { c.act = {kind: 'def', name: d.name, line: d.line}; tagFill(c); return; }
      if (d) { if (c.our.length > 1 && !c.whole) plan.errors.push(`line ${c.line}: -> ${a.move} takes the whole turn: write it alone, not with |`); c.acts[j] = {kind: 'def', name: d.name, line: d.line}; }
      else if (/_/.test(a.move)) plan.errors.push(`line ${c.line}: no def ${a.move} (unknown helper)`); });
    if (c.whole) { delete c.whole; if (c.acts[0].kind === 'def') c.acts = c.our.map(() => c.acts[0]); else if (!/_/.test(c.acts[0].move)) plan.errors.push(`line ${c.line}: ${c.our.length} mons but 1 action(s); write one per mon, separated by |`); } c.act = c.acts[0]; }
  for (const c of plan.cases) for (const a of c.acts) if (a.pivotTo) { if (!PIVOTS.has(id(a.move))) plan.errors.push(`line ${c.line}: ${a.move} to ${a.pivotTo}: "to" is for a move that switches you out (U-turn, Volt Switch, Flip Turn, Parting Shot, Teleport, Baton Pass)`); else { const k = c.acts.indexOf(a), q = c.our[k] || c.our[0], o = c.our[1 - k], b = c.acts[1 - k], named = o && o.n !== '*' && o.n !== 'none' && id(o.n) === id(a.pivotTo);
    if (q.n !== '*' && id(q.n) === id(a.pivotTo)) plan.errors.push(`line ${c.line}: ${q.n} can't pivot to itself`);
    else if (named && b && b.kind !== 'switch' && !b.pivotTo) plan.errors.push(`line ${c.line}: ${a.move} to ${a.pivotTo}: ${a.pivotTo} is already in`);
    else if (b && k === 0 && [b.to, b.pivotTo].some(t => t && id(t) === id(a.pivotTo)) || b && k === 1 && b.to && id(b.to) === id(a.pivotTo)) plan.errors.push(`line ${c.line}: both actions bring in ${a.pivotTo}`); } }
  for (const c of plan.cases) if (c.seq) { const p = plan.cases.find(q => q.line === c.then); if (p && (p.act.kind === 'def' || p.act.kind === 'steer')) plan.errors.push(`line ${c.line}: nothing can follow line ${p.line}: -> ${p.act.kind === 'def' ? p.act.name + ' hands over to that phase' : 'steer ends the steps'}`); }
  for (const d of Object.values(plan.defs)) if (!plan.cases.some(c => c.then === d.line)) plan.errors.push(`line ${d.line}: def ${d.name} has no cases`);
  // trust blocks: every one complete, every -> trust <name> known, singles only
  for (const T of Object.values(plan.trusts || {})) { const miss = T.miss || []; delete T.inPlan; delete T.miss; const at = `line ${T.line}: trust ${T.name}: `;   // miss: keys already flagged as near-misses ("end:")
    if (!T.plan && !miss.includes('plan')) plan.errors.push(at + 'needs plan: <what you do>'); if (T.risk === null && !miss.includes('risk')) plan.errors.push(at + 'needs risk: <N>% (your own estimate)');
    if (!T.endsText && miss.includes('ends')) {} else if (!T.endsText) plan.errors.push(at + 'needs ends: <how it ends> (Kingdra fainted, Torterra 60+)'); else { const e = endsOf(T.endsText, plan.party || []); if (e.err) plan.errors.push(`line ${T.endsLine}: ends: ${e.err}`); else T.ends = e; } }
  for (const c of plan.cases) c.acts.forEach((a, k) => { if (a.kind !== 'trust' || (k && a === c.acts[0])) return; const T = (plan.trusts || {})[a.name.toLowerCase()];
    if (!T) plan.errors.push(`line ${c.line}: no trust ${a.name} (unknown trust block)`); else if (c.our.length > 1 && c.acts[0] !== c.acts[1]) plan.errors.push(`line ${c.line}: -> trust ${a.name} takes the whole turn: write it alone, not with |`); else { const er = T.ends ? endsFor(T.ends, c) : ''; if (er) plan.errors.push(`line ${T.endsLine}: ends: ${er}${c.our.length > 1 ? ` (called from line ${c.line})` : ''}`); a.name = T.name; a.trust = T; T.used = true; } });
  for (const T of Object.values(plan.trusts || {})) if (!T.used) plan.errors.push(`line ${T.line}: trust ${T.name} is never called (-> trust ${T.name})`);
  const byLine = new Map(plan.cases.map(c => [c.line, c])); for (const c of plan.cases) if (c.then != null) { const p = byLine.get(c.then); if (p) p.kids = true; plan.thens = true; }
  if (plan.cases.some(c => c.events)) plan.events = true; if (plan.cases.some(c => c.conds.some(x => x.rd))) plan.ready = true; if (plan.cases.some(c => c.conds.some(x => x.foe))) plan.foePP = true;
  // save: <mon> <move> for <foe>, <foe>: that mon's PP for the move is kept back, one per listed foe still alive (a foe listed twice keeps two)
  plan.saves = []; for (const r of plan.saveRaw || []) { const nm = (plan.party || []).map(p => String(p).split('@')[0].trim()).filter(Boolean).sort((a, b) => b.length - a.length).find(n => r.text.toLowerCase().startsWith(n.toLowerCase() + ' '));
    if (!nm) { plan.errors.push(r.at + 'save: starts with a party mon, then its move (save: Togedemaru Fake Out for Combusken, Poliwhirl)'); continue; } const mv = r.text.slice(nm.length).trim(); plan.saves.push({mon: nm, move: mv, pp: id(mv), foes: r.foes, line: r.line}); }
  delete plan.saveRaw;
  applyEdits(plan);
  const sh = shadowed(plan); plan.shadowed = sh.concat(saveSpends(plan)); plan.selfSwitch = selfSwitch(plan, sh);
  return plan;
}
// cases that can never run: an earlier case in the same scope and the same fight of a gauntlet (both top level, both under the same case, or both in the same def) always
// matches first, because its matchup, HP ranges, decision kind and conditions contain the later one's. Static; a narrower case above a
// wider one is right and never flagged. A helper call (-> name) never shadows (what its def leaves uncovered falls through).
// A move or a switch is only picked with our mon standing (after a faint the decision is a send), so in singles a move/switch case's own HP
// counts from 1 here (no HP written takes in fainted only for send, steer and helper cases), and one written for a fainted mon never runs at
// all: it says so instead of blaming a case above it ("Flaaffy fainted vs Poliwhirl -> switch Grotle" was blamed on "Flaaffy vs Poliwhirl ->
// Shock Wave", which never sees a fainted Flaaffy; 2026-11-27). Those entries have no `by`.
function shadowed(plan) {
  const kind = c => (c.acts.some(a => a.kind === 'steer') ? 'any' : c.acts.some(a => a.kind === 'def') ? 'def' : c.acts.some(a => a.kind === 'send') ? 'send' : 'move');
  const rIn = (a, b) => (a[0] === 'full' ? b[0] === 'full' : b[0] === 'full' ? a[0] <= 1 && a[1] >= 1e9 : a[0] <= b[0] && b[1] <= a[1]);   // does HP range a hold all of b
  const live = c => (kind(c) === 'move' && c.our.length === 1 && c.our[0].n !== 'none' && c.our[0].r[0] !== 'full' ? [Object.assign({}, c.our[0], {r: [Math.max(1, c.our[0].r[0]), c.our[0].r[1]]})] : c.our);
  const slotIn = (a, b) => (a.n === '*' ? b.n !== 'none' : a.n === 'none' ? b.n === 'none' : b.n !== '*' && b.n !== 'none' && within(a.n, b.n)) && (a.n === 'none' || rIn(a.r, b.r));
  const sideIn = (A, B) => A.length === B.length && (A.length === 1 ? slotIn(A[0], B[0]) : (slotIn(A[0], B[0]) && slotIn(A[1], B[1])) || (slotIn(A[0], B[1]) && slotIn(A[1], B[0])));
  const ck = x => JSON.stringify(Object.keys(x).sort().map(k => [k, k === 'n' && x[k] !== 'me' && x[k] !== 'foe' ? id(x[k]) : x[k]]));
  const monsIn = (a, b) => a.mons.every(m => { const n = id(m.n), pool = [...b.mons, ...(b.our.length === 1 ? [{n: 'me', r: b.our[0].r}, {n: b.our[0].n, r: b.our[0].r}, {n: 'foe', r: b.foes[0].r}, {n: b.foes[0].n, r: b.foes[0].r}] : [])];
    return pool.some(q => id(q.n) === n && rIn(m.r, q.r)); });
  const covers = (a, b) => { const ka = kind(a), kb = kind(b); return ka !== 'def' && (ka === 'any' || ka === kb) && sideIn(live(a), live(b)) && sideIn(a.foes, b.foes) && a.conds.every(x => b.conds.some(y => ck(x) === ck(y))) && monsIn(a, b); };
  const out = []; for (const b of plan.cases) { const o = live(b)[0];
    if (o !== b.our[0] && o.r[1] < o.r[0]) { const act = b.acts[0] || {}, sw = act.kind === 'switch';
      out.push({line: b.line, by: null, text: `line ${b.line}: never runs: after ${o.n === '*' ? 'your mon' : o.n} faints you pick a send-in, not a ${sw ? 'switch' : 'move'} (write -> send ${sw ? act.to : '<mon>'})`}); continue; }
    const a = plan.cases.find(q => q.line < b.line && (q.fight || 0) === (b.fight || 0) && (q.then == null ? b.then == null : q.then === b.then) && covers(q, b));
    if (a) out.push({line: b.line, by: a.line, text: `line ${b.line}: never runs, line ${a.line} matches first (put the narrower case above it)`}); }
  return out; }
// a switch or send to the mon that is already in. "any vs Combusken full -> switch Paras" above Paras's own Combusken cases matches Paras too,
// and there it switches Paras to itself (the checker says "Paras is already in" and steers; brawly2, 2026-11-28). Flagged for a case
// whose own side is any (or that mon) with switch / send to it, when no earlier case in the same scope names that mon against that foe (or any
// foe) for the same kind of decision with HP that can meet; conditions are not compared (a pair like "if first turn" / "if not first turn"
// above stays quiet), so a partial cover above goes unflagged and shows in the run instead. Singles; a case that never runs is left to that warning.
function selfSwitch(plan, skip) {
  const out = [], never = new Set((skip || []).map(w => w.line)), same = (q, b) => (q.fight || 0) === (b.fight || 0) && (q.then == null ? b.then == null : q.then === b.then), named = (q, n) => q.n !== '*' && q.n !== 'none' && id(q.n) === id(n);
  const meet = (a, b) => (a[0] === 'full' ? b[0] === 'full' || b[1] > 0 : b[0] === 'full' ? a[1] > 0 : Math.max(a[0], b[0]) <= Math.min(a[1], b[1]));   // can two HP ranges hold the same HP (full: the max, unknown here)
  for (const b of plan.cases) { const a = b.acts[0]; if (never.has(b.line) || b.our.length !== 1 || b.foes.length !== 1 || !a || (a.kind !== 'switch' && a.kind !== 'send')) continue;
    const o = b.our[0], f = b.foes[0], Y = a.to, sw = a.kind === 'switch'; if (o.n !== '*' && !named(o, Y)) continue;
    if (named(o, Y)) { out.push({line: b.line, text: `line ${b.line}: ${sw ? `this switches ${Y} to itself (${Y} is the one in); pick a move or another mon` : `this sends ${Y} back in (${Y} is the one leaving); send another mon`}`}); continue; }
    const own = sw && o.r[0] !== 'full' ? [Math.max(1, o.r[0]), o.r[1]] : o.r, kindOk = q => q.act.kind === 'steer' || q.act.kind === 'def' || (q.act.kind === 'send') === !sw;
    const mine = q => same(q, b) && q.our.length === 1 && named(q.our[0], Y) && meet(q.our[0].r, own) && q.foes.length === 1 && (q.foes[0].n === '*' || (f.n !== '*' && id(q.foes[0].n) === id(f.n))) && meet(q.foes[0].r, f.r) && kindOk(q);
    if (plan.cases.some(q => q.line < b.line && mine(q))) continue;
    if (!sw && o.r[0] === 0 && o.r[1] === 0 && (b.mons || []).some(m => named(m, Y) && m.r[0] > 0)) continue;   // "any fainted ... if Y alive -> send Y": the one leaving has fainted and Y has not
    const later = plan.cases.filter(q => q.line > b.line && mine(q)), below = later.find(q => !q.conds.length && !q.mons.length) || later[0];
    out.push({line: b.line, text: `line ${b.line}: when ${Y} is ${sw ? `in, this switches ${Y} to itself` : `the one leaving, this sends ${Y} back in`}; give ${Y} its own ${f.n === '*' ? '' : f.n + ' '}case above this line${below ? ` (line ${below.line} is below it)` : ''}`}); }
  return out; }
// the static warnings as JSON: {kind: 'shadowed', line, by, text}, {kind: 'never', line, text} for a case that can't run by itself,
// {kind: 'save-spend', line, text} (save: header), {kind: 'self-switch', line, text}; and as report lines
const warnJson = plan => [...(plan.shadowed || []).map(w => (w.kind ? {kind: w.kind, line: w.line, text: w.text} : w.by ? {kind: 'shadowed', line: w.line, by: w.by, text: w.text} : {kind: 'never', line: w.line, text: w.text})), ...(plan.selfSwitch || []).map(w => ({kind: 'self-switch', line: w.line, text: w.text}))];
const warnText = plan => [...(plan.shadowed || []), ...(plan.selfSwitch || [])].map(w => w.text);
// the two kinds of steer, for the reports' headings: planned = a case says -> steer; unplanned = no case matches, or the one that matches can't act
const PLANNED_WHAT = 'you steer here on purpose', UNPLANNED_WHAT = "no case covers this, or the case that matches can't act";
// a goal where a case matched but couldn't act: b = {line, why, fits} (prove.js steerGroups; fits = the line that would act there, or null)
const blockedText = (plan, b) => { const at = l => plan.cases.find(c => c.line === l), A = at(b.line), F = b.fits == null ? null : at(b.fits), same = A && F && (A.then == null ? F.then == null : A.then === F.then);
  if (/ is still in \(write "switch /.test(b.why)) return `line ${b.line} matches but can't act: ${b.why}`;   // a send on a move turn (prove.js sendMeant)
  return `line ${b.line} matches but can't act: ${b.why}; ${F ? `line ${b.fits} fits this spot${same ? ` (put it above line ${b.line})` : ''}` : 'no case after it fits this spot'}`; };
// a case row's note in the reports: how often it matched but couldn't act (by reason), and how much it fits where another line matched first
// (prove.js tallies c.bp / c.bwhy / c.cp / c.cby; pc formats a share, null for --ai any)
const caseNote = (c, pc) => { const P = v => (pc ? ' ' + pc(v) : ''), out = [];
  if (c.bp) { const w = Object.entries(c.bwhy || {}).sort((a, b) => b[1] - a[1]); out.push(`can't act${P(c.bp)}: ${w.slice(0, 2).map(([k, v]) => k + (w.length > 1 ? P(v) : '')).join(', ')}${w.length > 2 ? ` (+${w.length - 2} more)` : ''}`); }
  if (c.cp) { const [l, v] = Object.entries(c.cby || {}).sort((a, b) => b[1] - a[1])[0]; out.push(`fits${P(v)} where line ${l} matches first`); }
  return out.length ? '  ' + out.join('; ') : ''; };
// steps that couldn't act and handed the turn to the cases after them (prove.js pieces: skips), into their rows' can't-act tally
const skipTally = (L, p) => { for (const {c, why} of L || []) { c.bp = (c.bp || 0) + p; (c.bwhy = c.bwhy || {})[why] = (c.bwhy[why] || 0) + p; } };
// a case that uses a saved move (save: header) against a foe it isn't saved for, with no PP condition on it, can spend the saved one
function saveSpends(plan) { const out = [];
  for (const sv of plan.saves || []) for (const c of plan.cases) { if (!c.acts.some(a => a.kind === 'move' && id(a.move) === sv.pp) || c.our.length !== 1) continue; const me = c.our[0].n, foe = c.foes[0] && c.foes[0].n;
    if (me !== '*' && id(me) !== id(sv.mon)) continue; if (foe && foe !== '*' && sv.foes.some(f => id(f) === id(foe))) continue; if (c.conds.some(x => !x.foe && (x.pp === sv.pp || x.spare === sv.pp))) continue;
    out.push({line: c.line, kind: 'save-spend', text: `line ${c.line}: this can spend the ${sv.move} saved for ${sv.foes.join(' and ')} (save: on line ${sv.line}); add "${sv.move} spare" or a PP count`}); }
  return out; }
// the cases to try, in order, on a branch whose then-parents / helpers (lines, oldest first) are `scope`: the latest one's cases first, then the top level
// "<move> to <mon>" at line L puts -L in the scope for the next decision only; its send case is tried first there (and lapses if the move didn't pivot)
// (the pivoting mon must be alive: a send prompt after it FAINTED that turn (Dark Pulse before Flip Turn, Destiny Bond, Rocky Helmet) is no pivot)
// doubles: either slot can pivot, and both can in one turn (two prompts): slot 1's action puts -L, slot 2's -(L + 0.5); pivot: true = the slot that has to
// choose, whoever stands in the others (prove.js pivotSlot). One that was not used yet stays until the next menu
const pivotCase = (plan, L) => { const M = plan.__pv || Object.defineProperty(plan, '__pv', {value: new Map(), configurable: true}).__pv; if (!M.has(L)) { const ln = Math.floor(L), k = L > ln ? 1 : 0, p = plan.cases.find(c => c.line === ln && c.acts[k] && c.acts[k].pivotTo), act = p && {kind: 'send', to: p.acts[k].pivotTo}, n = p && p.our[k].n;
  M.set(L, p ? {line: ln, then: ln, pivot: true, pend: -L, text: `${p.text} (the send after it)`, our: [{n, r: [1, 1e9], hp: ''}], foes: [{n: '*', r: [0, 1e9], hp: ''}], me: n, mh: [1, 1e9], foe: '*', fh: [0, 1e9], conds: [], mons: [], acts: [act], act} : null); } return M.get(L); };
// the case of the plan a pivot's send-in belongs to (its deaths are that line's)
const ownCase = (plan, c) => (c && c.pivot && plan.cases.find(q => q.line === c.line)) || c;
function ordered(plan, scope) {
  const piv = (scope || []).filter(l => l < 0); if (!plan.thens && !piv.length) return plan.cases; const top = plan.__top || Object.defineProperty(plan, '__top', {value: plan.cases.filter(c => c.then == null), configurable: true}).__top;
  if (!scope || !scope.length) return top; const memo = plan.__ord || Object.defineProperty(plan, '__ord', {value: new Map(), configurable: true}).__ord, k = scope.join();
  if (!memo.has(k)) { const out = piv.map(l => pivotCase(plan, -l)).filter(Boolean); for (let i = scope.length - 1; i >= 0; i--) if (scope[i] > 0) for (const c of plan.cases) if (c.then === Math.floor(scope[i])) out.push(c); memo.set(k, out.concat(top)); } return memo.get(k); }
// a helper's own cases (the def's top level, in file order)
const helperCases = (plan, line) => { const M = plan.__hc || Object.defineProperty(plan, '__hc', {value: new Map(), configurable: true}).__hc; if (!M.has(line)) M.set(line, plan.cases.filter(c => c.then === line)); return M.get(line); };
// the scope after case c acted (via = the cases that called helpers on the way to it, outermost first): each becomes the latest then-parent if
// it has if / then cases, each called helper comes into scope, then c itself
// steps (then -> a, then -> b): the line a step hangs from goes in as line + 0.25 and counts for the next decision only, so any other case ends them
const activate = (s, line) => [...s.filter(l => l !== line), line], scopeOf = c => (c.step ? c.line + 0.25 : c.line);
function nextScope(scope, c, via) { let s = (scope || []).filter(l => l > 0 && Number.isInteger(l)); for (const v of via || []) { if (v.kids) s = activate(s, scopeOf(v)); if (v.act && v.act.kind === 'def') s = activate(s, v.act.line); } s = c && c.kids ? activate(s, scopeOf(c)) : s; if (!c) return s;
  if (c.pivot || (c.our.length > 1 && c.acts.some(a => a.kind === 'send'))) return [...s, ...(scope || []).filter(l => l < 0 && l !== c.pend)];   // a send-in prompt: the other slot's pivot can still come this turn
  return [...s, ...c.acts.map((a, k) => (a.pivotTo ? -(c.line + k / 2) : 0)).filter(Boolean)]; }
// every event condition that can decide on a branch with this scope (the ordered cases and the helpers they call), for keeping such branches apart
function evTests(plan, scope) { if (!plan.events) return []; const M = plan.__evt || Object.defineProperty(plan, '__evt', {value: new Map(), configurable: true}).__evt, k = (scope || []).join();
  if (!M.has(k)) { const out = [], seen = new Set(), walk = L => { for (const c of L) { for (const x of c.conds) if (x.ev) { const q = JSON.stringify([x.ev, x.n || '', x.side || '', x.item || '']); if (!seen.has(q)) { seen.add(q); out.push(x); } }
      for (const a of c.acts) if (a.kind === 'def' && !seen.has('def' + a.line)) { seen.add('def' + a.line); walk(helperCases(plan, a.line)); } } }; walk(ordered(plan, scope)); M.set(k, out); } return M.get(k); }
// what happened on one step, from its battle log lines (all = the battle's mons, ours first, in party order): f<i> flinched, c<i> landed a crit,
// a<i>:<item> ate / used up its item, i<i> came in, k<i> fainted
const STEP_TYPES = new Set(['move', 'cant', '-crit', '-enditem', 'switch', 'drag', 'faint']);   // the line types stepEvents reads (the others it skips unsplit)
// what a perish count is called as a cause of death (user, 2026-12-22: Keigo's Cursola): "perish count (Perish Body)" when only one of the two that
// start one is in the fight, plain "perish count" when both are; all = every mon of the battle
const perishCause = all => { const sets = all.map(p => p.set || {}), by = [sets.some(s => id(s.ability || '') === 'perishbody') && 'Perish Body', sets.some(s => (s.moves || []).some(m => id(m) === 'perishsong')) && 'Perish Song'].filter(Boolean); return 'perish count' + (by.length === 1 ? ` (${by[0]})` : ''); };
// who fainted on our side and what did it, from a turn's log: "Houndoom: Glalie Freeze-Dry (crit)". The last move used, unless the faint came from
// something else: damage with its own source (poison, Recoil, Leech Seed, Rocky Helmet, hail), a perish count that ran out, or a Destiny Bond
const CHIP = {psn: 'poison', tox: 'poison', brn: 'burn'}, chipCause = from => { const n = from.replace(/^\[from\]\s*(item: |ability: |move: )?/, ''); return CHIP[n] || n; };
function faintCauses(log, all) { const out = [], end = new Map(); let mv = null, crit = false, bond = false;
  for (const l of log) { const p = l.split('|'), t = p[1];
    if (t === 'move') { mv = `${p[2].slice(5)} ${p[3]}`; crit = false; bond = false; }
    else if (t === '-message' && /^trust \S+: .* dies inside/.test(p[2] || '')) { mv = p[2].replace(/:.*/, ': trusted death'); crit = false; }
    else if (t === '-crit') crit = p[2];
    else if (t === '-damage') { const from = /^0(\D|$)/.test(p[3] || '') && p.find(q => q.startsWith('[from]')); if (from) end.set(p[2], chipCause(from)); else end.delete(p[2]); }
    else if (t === '-start' && p[3] === 'perish0') end.set(p[2], perishCause(all));
    else if (t === '-activate' && p[3] === 'move: Destiny Bond') bond = `${p[2].slice(5)} Destiny Bond`;
    else if (t === 'faint' && /^p1/.test(p[2])) out.push(`${p[2].slice(5)}: ${end.get(p[2]) || bond || (mv || 'chip damage') + (crit === p[2] ? ' (crit)' : '')}`); }
  return out; }
function stepEvents(lines, all) { const who = s => { const m = /^(p[12])[a-z]?: (.*)$/.exec(s || ''); return m ? all.findIndex(p => p.side.id === m[1] && p.name === m[2]) : -1; }, out = new Set(); let by = -1;
  for (const l of lines) { const a = l.indexOf('|'); if (a < 0) continue; const b = l.indexOf('|', a + 1); if (!STEP_TYPES.has(b < 0 ? l.slice(a + 1) : l.slice(a + 1, b))) continue;
    const p = l.split('|'), t = p[1]; if (t === 'move') { by = who(p[2]); continue; } const i = who(p[2]);
    if (t === 'cant') { if (p[3] === 'flinch' && i >= 0) out.add('f' + i); } else if (t === '-crit') { if (by >= 0) out.add('c' + by); }
    else if (t === '-enditem') { if (i >= 0 && (p.includes('[eat]') || !p.some(q => q.startsWith('[from]')))) out.add('a' + i + ':' + id(p[3])); }
    else if (t === 'switch' || t === 'drag') { if (i >= 0) out.add('i' + i); } else if (t === 'faint') { if (i >= 0) out.add('k' + i); } }
  return [...out].sort(); }
// does event condition x hold for the step's events (stepEvents form)? ix(name | me | foe) -> mon index; N1 = our party size
function evHolds(x, evt, ix, N1) { if (!evt || !evt.length) return false;
  if (x.ev === 'c') return evt.some(e => e[0] === 'c' && (+e.slice(1) < N1) === (x.side === 'me')); const i = ix(x.n); if (!(i >= 0)) return false;
  if (x.ev === 'a') return evt.some(e => e.startsWith('a' + i + ':') && (!x.item || e.slice(e.indexOf(':') + 1).startsWith(x.item))); return evt.includes(x.ev + i); }
// an event as words, for reports: f0 -> "Masquerain flinched"
const evText = (e, names) => { const m = /^([fciak])(\d+)(?::(.*))?$/.exec(e); if (!m) return e; const n = names[+m[2]] || '?'; return {f: `${n} flinched`, c: `${n} landed a crit`, i: `${n} came in`, k: `${n} fainted`, a: `${n} ate ${m[3]}`}[m[1]]; };
// trust blocks after a check: one row per block (entered = its calling cases' share of fights, death = entered x the author's risk), and the report lines.
// Trusted deaths are already inside the death total above them (the fight ends there); these lines say how much of it is the author's own number.
const trustSig = T => require('crypto').createHash('sha1').update(JSON.stringify([T.risk, T.ends, T.endsText])).digest('hex').slice(0, 10);   // a trust block's contents, for cache keys
function trustRows(plan) { const R = new Map(); for (const c of plan.cases || []) for (const a of new Set(c.acts)) if (a.kind === 'trust' && a.trust && c.used) { const r = R.get(a.trust) || {name: a.trust.name, line: a.trust.line, risk: a.trust.risk, entered: 0, from: []}; r.entered += c.p || 0; r.from.push({line: c.line, p: c.p || 0}); R.set(a.trust, r); }
  return [...R.values()].map(r => Object.assign(r, {death: r.entered * r.risk})); }
function trustText(plan, pc) { const T = trustRows(plan); if (!T.length) return []; const tot = T.reduce((a, r) => a + r.death, 0);
  return [`TRUSTED (not checked): ${pc(tot)} of fights die inside trust blocks, by your own risk numbers (already in the death total above)`,
    ...T.map(r => `  trust ${r.name} (line ${r.line}): entered ${pc(Math.min(1, r.entered))} of fights${r.entered > 1.02 ? ` (x${r.entered.toFixed(1)} per fight)` : ''}, your risk ${pc(r.risk)}${r.risk === 0 ? ' (0%: really?)' : ''}; from ${r.from.map(f => 'line ' + f.line).join(', ')}`)]; }
// edit: the box as it will be for this fight (a level-up, a move tutor or TM, a Rare Candy evolution), without editing the box file.
// One change per line in a block under edit:, or several on one line split by commas:
//   edit:
//     Torterra lvl: 40                      level
//     Torterra Earthquake > Bulldoze        Earthquake takes Bulldoze's slot
//     Togedemaru Iron Head                  added (fewer than 4 moves)
//     Hitmonlee Fake Out / Low Kick / Brick Break / Knock Off     the whole moveset
//     Krokorok > Krookodile                 evolution; later changes may call it Krookodile
//     Krookodile ability: Intimidate        ability / nature (the colon is optional)
// Each change becomes a party mod on that mon ({lvl=40,learn=Earthquake>Bulldoze}: sim.js playerSets, which checks the moves against the box).
const EDIT_FORMS = 'write <mon> lvl: 40, <mon> Earthquake > Bulldoze, <mon> Iron Head, <mon> A / B / C / D, <mon> > Krookodile, <mon> ability: X, <mon> nature: X, <mon> ivs: 31/31/31/31/31/31 or <mon> spe iv: 31';
const NATURES = 'hardy lonely brave adamant naughty bold docile relaxed impish lax timid hasty serious jolly naive modest mild quiet bashful rash calm gentle sassy careful quirky'.split(' ');
function applyEdits(plan) {
  plan.edits = []; const party = plan.party || [], name = p => String(p).replace(/\{.*?\}/g, '').split('@')[0].trim(), alias = [];   // alias: [evolved name, party slot]
  for (const r of plan.editRaw || []) for (const item of r.text.split(',').map(x => x.trim()).filter(Boolean)) {
    const names = party.map((p, j) => [name(p), j]).concat(alias), low = item.toLowerCase();
    const i = names.filter(([n]) => n && (low === n.toLowerCase() || low.startsWith(n.toLowerCase() + ' ') || low.startsWith(n.toLowerCase() + '>'))).sort((x, y) => y[0].length - x[0].length)[0];
    if (!i) { plan.errors.push(r.at + `edit: "${item}" doesn't start with a party mon (${EDIT_FORMS})`); continue; }
    const rest = item.slice(i[0].length).trim(); let m, mod = null, why = EDIT_FORMS;
    if ((m = /^(?:lvl|level)\s*:?\s*(\S*)$/i.exec(rest))) { why = 'a level is a whole number from 1 to 100'; if (/^\d+$/.test(m[1]) && +m[1] >= 1 && +m[1] <= 100) mod = 'lvl=' + +m[1]; }
    else if ((m = /^ability\s*:?\s*(.+)$/i.exec(rest))) mod = 'ability=' + m[1].trim();
    else if ((m = /^nature\s*:?\s*(\S+)$/i.exec(rest)) && NATURES.includes(m[1].toLowerCase())) mod = 'nature=' + m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
    // IVs (user, 2026-12-18): "<mon> ivs: 31/31/31/31/31/31" (HP/Atk/Def/SpA/SpD/Spe), "<mon> ivs: 31" (all six), "<mon> spe iv: 31" (one stat)
    else if ((m = /^ivs?\b\s*:?\s*(.*)$/i.exec(rest))) { const vs = m[1].split('/').map(x => x.trim()); why = 'IVs are six whole numbers from 0 to 31 split by / (HP/Atk/Def/SpA/SpD/Spe), or one number for all six';
      if ((vs.length === 1 || vs.length === 6) && vs.every(x => /^\d+$/.test(x) && +x <= 31)) mod = 'ivs=' + vs.map(Number).join('/'); }
    else if ((m = /^(hp|atk|def|spa|spd|spe)\s+ivs?\s*:?\s*(.*)$/i.exec(rest))) { why = 'an IV is a whole number from 0 to 31'; if (/^\d+$/.test(m[2].trim()) && +m[2] <= 31) mod = `iv.${m[1].toLowerCase()}=${+m[2]}`; }
    else if ((m = /^>\s*(.+)$/.exec(rest))) { mod = 'species=' + m[1].trim(); alias.push([m[1].trim(), i[1]]); }
    else if ((m = /^(.+?)\s*>\s*(.+)$/.exec(rest))) mod = `learn=${m[1].trim()}>${m[2].trim()}`;
    else if (rest.includes('/')) { const mv = rest.split('/').map(x => x.trim()); why = 'a moveset is 1 to 4 moves split by /'; if (mv.length <= 4 && mv.every(Boolean)) mod = 'moves=' + mv.join('/'); }
    else if (rest) mod = 'learn=' + rest;
    if (!mod) { plan.errors.push(r.at + `edit: "${item}": ${why}`); continue; }
    const p = String(party[i[1]]); party[i[1]] = /\{[^}]*\}/.test(p) ? p.replace(/\{([^}]*)\}/, (_, b) => `{${b}${b.trim() ? ',' : ''}${mod}}`) : p + `{${mod}}`;
    plan.edits.push({mon: name(party[i[1]]), text: rest, line: r.line});
  }
  delete plan.editRaw;
}
// A plan's file paths (box:, the owned-items list) are found from the plan's own folder: that folder, then each folder above it, then the
// checkout root. So "box: box.txt" works next to the plan, and "box: tool/checker/plans/early_box.txt" still works from a plan inside play/. LINE_PLAN_DIR (set by
// the editor, which checks a copy of the file in a temp folder) names the plan's real folder.
// rel may be a list of names: the nearest folder that has any of them wins, and the first name wins inside a folder.
function findUp(rel, fromDir, root) {
  const fs = require('fs'), path = require('path'), names = [].concat(rel), inDir = d => names.map(n => path.resolve(d, n)).find(f => fs.existsSync(f));
  for (let d = path.resolve(fromDir); ; d = path.dirname(d)) { const f = inDir(d); if (f) return f; if (path.dirname(d) === d) break; }
  return inDir(root) || null;
}
// A plan with no box: line uses the nearest box.txt (or box/box.txt): the one next to the plan, else the one in the closest folder above it.
const DEFAULT_BOX = ['box.txt', 'box/box.txt'];
// plan.box -> an absolute path (no box: line: DEFAULT_BOX), plan.ownedFile -> docs/owned_items.txt or owned_items.txt above the plan, if there is one.
// Returns the box path, or null with plan.box left as written when it is not found.
function resolvePaths(plan, planFile, root) {
  const path = require('path'), dir = process.env.LINE_PLAN_DIR || (planFile ? path.dirname(path.resolve(planFile)) : process.cwd());
  const box = findUp(plan.box || DEFAULT_BOX, dir, root);
  if (box) plan.box = box; else if (!plan.box) plan.box = 'box.txt';
  if (plan.ownedFile === undefined) { const o = findUp('docs/owned_items.txt', dir, root) || findUp('owned_items.txt', dir, root); if (o) plan.ownedFile = o; }
  return box;
}
module.exports = {PIVOTS, skipTally, tagOf, maskBlocks, ownCase, foeNames, nameKey, plainName, within, startStatus, hzTags, fieldTags, findUp, resolvePaths, joinLines, continues, trustSig, trustRows, trustText, endsOf, parse, id, ordered, nextScope, helperCases, evTests, stepEvents, perishCause, faintCauses, evHolds, evParse, evText, range, shadowed, selfSwitch, warnJson, warnText, PLANNED_WHAT, UNPLANNED_WHAT, blockedText, caseNote};
