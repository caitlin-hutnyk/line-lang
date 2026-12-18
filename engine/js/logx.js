// The engine's log records as Showdown battle.log lines (engine/src/hooks.h: LOG records always, LOGX records with the full log), and
// tool/checker/tree.js readLog's view of a log. Used by checker_run.js (the facade's battle.log) and diff.js --log (log differential).
// ctx: {mons: [mon by mons(b) index: {side: {id}, name, details, species}], dex (Showdown dex), ids: {moves, items, abilities, conditions}
// (engine id order: sorted dex.json keys), names: {move, item, ability} (by engine id - 1), VMOVE}
'use strict';
const LXB = 100;   // a LOGX record is kept as [100 + kind, p0..p6]; a LOG record as [kind, mon, extra]
const LX = {MOVE: 1, ATTR: 2, CANT: 3, MISS: 4, DAMAGE: 5, HEAL: 6, SWITCH: 7, STATUS: 8, CURE: 9, BOOST: 10, ENDITEM: 11, START: 12, FAIL: 13, IMMUNE: 14};   // hooks.h LogX
const ATTRS = ['', '[miss]', '[still]', '[notarget]'], CANTS = ['', 'slp', 'par', 'frz', 'nopp', 'Disable', 'move: Throat Chop'], BOOSTS = ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'];
// the records in order; an attribute record goes on the last |move| line rendered so far (battle.attrLastMove; [still] also blanks its target)
function renderLines(recs, ctx) {
  const out = []; let mv = -1;
  for (const x of recs) {
    if (x[0] < LXB) { out.push(renderLine(x, ctx)); continue; }
    const k = x[0] - LXB;
    if (k === LX.ATTR) { if (mv < 0) continue;
      if (x[1] === 4) { const q = out[mv].split('|'); q[4] = monX(x[2], ctx); out[mv] = q.join('|'); continue; }   // battle.retargetLastMove
      if (x[1] === 5) { out[mv] += '|[spread] ' + x.slice(3, 3 + x[2]).map(r => ctx.mons[r & 0xff].side.id + (r & 0x200 ? 'b' : 'a')).join(','); continue; }
      const a = ATTRS[x[1]]; if (a === '[still]') { const q = out[mv].split('|'); q[4] = ''; out[mv] = q.join('|'); } out[mv] += '|' + a; continue; }
    if (k === LX.MOVE) mv = out.length;
    out.push(renderX(k, x, ctx));
  }
  return out;
}
function renderLine([kind, idx, extra], ctx) {   // LOG records (hooks.h LogKind)
  const p = idx >= 0 ? ctx.mons[idx & 0xff] : null, who = p ? p.side.id + (idx & 0x200 ? 'b: ' : 'a: ') + p.name : '';
  switch (kind) {
    case 1: return `|move|${who}|${extra > 0 ? ctx.names.move[extra - 1] : ''}`;
    case 2: return `|cant|${who}|flinch`;
    case 3: return `|-crit|${who}`;
    case 4: return `|-enditem|${who}|${ctx.names.item[extra - 1]}|[eat]`;
    case 5: return `|-enditem|${who}|${ctx.names.item[extra - 1]}`;
    case 6: return `|switch|${who}|${p && p.species ? p.species.name : ''}`;
    case 7: return `|drag|${who}|${p && p.species ? p.species.name : ''}`;
    case 8: return `|faint|${who}`;
    case 9: return `|turn|${extra}`;
  }
  return '|';
}
// a mon ref as Pokemon.toString(): active 'p1a: X' (second slot 'p1b: X': ref | 0x200), else 'p1: X' (ref | 0x100); -1: null
function monX(ref, ctx) { if (ref < 0) return 'null'; const p = ctx.mons[ref & 0xff]; return (ref & 0x100 ? p.side.id : p.side.id + (ref & 0x200 ? 'b' : 'a')) + ': ' + p.name; }
const EFFX = new WeakMap();
function effX(code, ctx) {   // an effect code (EffKind << 16 | id) -> the dex effect ({name, fullname})
  let C = EFFX.get(ctx.dex); if (!C) EFFX.set(ctx.dex, C = new Map()); let e = C.get(code); if (e) return e;
  const k = code >> 16, id = code & 0xffff, dex = ctx.dex, I = ctx.ids;
  if (k === 1) e = dex.moves.get(I.moves[id - 1]); else if (k === 2) e = dex.abilities.getByID(I.abilities[id - 1]); else if (k === 3) e = dex.items.getByID(I.items[id - 1]);
  else if (k === 4) e = dex.conditions.getByID(I.conditions[id - 1]); else if (k === 5) e = dex.conditions.getByID(id & ctx.VMOVE ? I.moves[(id & ~ctx.VMOVE) - 1] : I.conditions[id - 1]);
  else if (k === 7) e = dex.conditions.getByID(['', 'drain', 'recoil', 'confused'][id] || ''); else e = {name: '', fullname: ''};
  C.set(code, e); return e; }
function renderX(k, p, ctx) {
  const who = monX(p[1], ctx), N = ctx.names, st = c => (c < 0 ? 'fnt' : ctx.ids.conditions[c - 1]), hp = (h, max, s) => (!h ? '0 fnt' : `${h}/${max}${s ? ' ' + st(s) : ''}`);   // Pokemon.getHealth (secret)
  const fe = c => effX(c, ctx).fullname;
  switch (k) {
    case LX.MOVE: return `|move|${who}|${N.move[p[2] - 1]}|${monX(p[3], ctx)}${p[4] ? '|[from] ' + fe(p[4]) : ''}`;
    case LX.CANT: return `|cant|${who}|${CANTS[p[2]]}${p[2] >= 4 && p[2] <= 5 ? '|' + N.move[p[3] - 1] : ''}`;
    case LX.MISS: return `|-miss|${who}${p[2] >= 0 ? '|' + monX(p[2], ctx) : ''}`;
    case LX.DAMAGE: case LX.HEAL: { const f = p[7], from = p[5] ? fe(p[5]) : ''; let s = `|${k === LX.DAMAGE ? '-damage' : '-heal'}|${who}|${hp(p[2], p[3], p[4])}`;
      if (f & 1) s += `|[from] ${from}|[partiallytrapped]`; else if (f & 2) s += '|[silent]'; else if (f & 4) s += '|[from] confusion'; else if (f & 8) s += `|[from] drain|[of] ${monX(p[6], ctx)}`;
      else if (from) s += `|[from] ${k === LX.DAMAGE && from === 'tox' ? 'psn' : from}${p[6] >= 0 ? '|[of] ' + monX(p[6], ctx) : ''}`;
      return s; }
    case LX.SWITCH: return `|${p[7] ? 'drag' : 'switch'}|${who}|${ctx.mons[p[1] & 0xff].details}|${hp(p[3], p[4], p[5])}${p[6] ? '|[from] ' + effX(p[6], ctx).name : ''}`;
    case LX.STATUS: return `|-status|${who}|${st(p[2])}${p[3] ? '|[from] ' + fe(p[3]) : ''}${p[4] >= 0 ? '|[of] ' + monX(p[4], ctx) : ''}`;
    case LX.CURE: return `|-curestatus|${who}|${st(p[2])}|${p[3] ? '[from] ' + fe(p[3]) : p[4] ? '[silent]' : '[msg]'}`;
    case LX.BOOST: return `|${p[4] ? '-unboost' : '-boost'}|${who}|${BOOSTS[p[2]]}|${p[3]}${p[5] ? '|[from] ' + fe(p[5]) : ''}`;
    case LX.ENDITEM: return `|-enditem|${who}|${N.item[p[2] - 1]}` + ['', '|[from] gem', `|[from] move: Knock Off|[of] ${monX(p[4], ctx)}`, '|[from] move: Incinerate', `|[from] stealeat|[move] Bug Bite|[of] ${monX(p[4], ctx)}`, '|[weaken]'][p[3]];
    case LX.START: return p[4] === 2 ? `|-start|${who}|Substitute` : `|-start|${who}|confusion${p[4] ? '|[fatigue]' : p[2] ? `|[from] ${fe(p[2])}|[of] ${monX(p[3], ctx)}` : ''}`;
    case LX.FAIL: switch (p[2]) {
      case 1: return `|-fail|${who}|heal`; case 2: return `|-fail|${who}|${st(p[3])}`;
      case 3: return `|-fail|${who}|unboost|Attack|[from] ability: ${N.ability[p[3] - 1]}|[of] ${who}`; case 4: return `|-fail|${who}|[from] ability: ${N.ability[p[3] - 1]}|[of] ${who}`;
      case 5: return `|-fail|${who}|unboost|accuracy|[from] ability: ${N.ability[p[3] - 1]}|[of] ${who}`;
      case 6: return `|-fail|${who}|move: Substitute`; case 7: return `|-fail|${who}|move: Substitute|[weak]`;
      default: return `|-fail|${who}`; }
    case LX.IMMUNE: return `|-immune|${who}${p[2] ? '|[from] ' + fe(p[2]) : ''}${p[3] ? '|[ohko]' : ''}`;
  }
  return '|';
}
// the LOG / LOGX records of an output stream (tags as in checker.cpp ckLayout: O_LOG, O_LOGX, LX_N); other records are skipped (diff.js)
function parseStream(ints, Lay, skip) {
  const out = []; let i = 0;
  while (i < ints.length) { const t = ints[i++]; if (t === Lay.O_END) break;
    if (t === Lay.O_LOG) { out.push([ints[i], ints[i + 1], ints[i + 2]]); i += 3; }
    else if (t === Lay.O_LOGX) { const x = Array.from(ints.slice(i, i + 1 + Lay.LX_N)); x[0] += LXB; out.push(x); i += 1 + Lay.LX_N; }
    else { const n = skip[t]; if (n === undefined) throw new Error('logx: unexpected tag ' + t); i += n; } }
  return out;
}
// tree.js readLog's view of a log: |split| pairs as their secret line, then each line it reads cut to the fields it reads (a JSON string a line)
const READ = /^\|(move|cant|-crit|-miss|-damage|-heal|faint|switch|drag|-status|-curestatus|-boost|-unboost|-enditem|-start|-fail|-immune)\|/;
// (a -start line only for confusion / Substitute: readLog skips the others)
const isRead = l => READ.test(l) && (!l.startsWith('|-start|') || /confusion|Substitute/.test(l.split('|')[3] || ''));
function readLines(log) { const out = []; for (let i = 0; i < log.length; i++) { const l = log[i]; if (l.startsWith('|split|')) { if (log[i + 1] !== undefined && isRead(log[i + 1])) out.push(log[i + 1]); i += 2; continue; } if (isRead(l)) out.push(l); } return out; }
function readView(log) {
  const hv = q => { const m = /^(\d+)/.exec(q || ''); return m ? +m[1] : null; }, fr = p => (p.find(q => q && q.startsWith('[from]')) || '').replace(/^\[from\]\s*(item: |ability: )?/, '');
  return readLines(log).map(l => { const p = l.split('|'), t = p[1]; let v;
    if (t === 'move') v = [p[2], p[3], p[4], p.includes('[miss]')]; else if (t === 'cant' || t === '-status' || t === '-curestatus') v = [p[2], p[3]];
    else if (t === '-damage' || t === '-heal') v = [p[2], hv(p[3]), fr(p)]; else if (t === 'switch' || t === 'drag') v = [p[2], hv(p[4])];
    else if (t === '-boost' || t === '-unboost') v = [p[2], p[3], p[4]]; else if (t === '-enditem') v = [p[2], p[3], p.includes('[eat]')];
    else if (t === '-start') v = [p[2], p[3]]; else v = [p[2]];
    return JSON.stringify([t, ...v]); });
}
module.exports = {LXB, LX, renderLines, renderLine, parseStream, readLines, readView};
