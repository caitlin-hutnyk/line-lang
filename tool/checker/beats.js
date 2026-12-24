// What happened on a turn, from its battle log, in order, and in words ("Glalie Protect; Houndoom Flamethrower; Glalie protects itself; Glalie atk +2").
// The branch tree's edges (tree.js) and the sampled fights' ways in (sample.js --ways) read alike; the editor's turn.js turns the words into sentences.
// gaps: the log marks where the end of the turn starts (a bare '|': the JS sim's does, the fast engine's does not), so a stat change of the end of
// the turn (Moody, Speed Boost) is not told as the last move's.
// nm: mon index -> its name; isFoe: index -> bool; mons: battle -> every mon in index order; perishBy: () -> what a perish count is called here
module.exports = ({nm, isFoe, mons, perishBy, gaps}) => {
  function readLog(r, hp0) {
    const lines = []; for (let i = 0; i < r.log.length; i++) { const l = r.log[i]; if (l.startsWith('|split|')) { if (r.log[i + 1] !== undefined) lines.push(r.log[i + 1]); i += 2; continue; } lines.push(l); }
    const all = mons(r.bat), who = s => { const m = /^(p[12])[a-z]?: (.*)$/.exec(s || ''); if (!m) return -1; return all.findIndex(p => p.side.id === m[1] && p.name === m[2]); };
    const hp = hp0.slice(), beats = []; let cur = null, crit = false;
    // what the game says on screen that is not a hit (user, 2026-12-20: "Tailwind petered out", confusion): whose side a side condition is on, the weather
    const ourSide = isFoe(all.findIndex(p => p.side.id === 'p1')) ? 'p2' : 'p1', sideOf = s => (/^(p[12])/.exec(s || '') || [])[1] === ourSide ? 'our' : 'their';
    const plain = s => String(s || '').replace(/^(move|ability|item): /, ''), fromOf = from => (from || '').replace(/^\[from\]\s*(item: |ability: |move: )?/, '');
    let wx = '';
    for (const l of lines) { const p = l.split('|'), t = p[1], from = p.find(q => q && q.startsWith('[from]')), hv = s => { const m = /^(\d+)/.exec(s || ''); return m ? +m[1] : null; };
      if (gaps && l === '|') { beats.push({k: 'gap'}); cur = null; continue; }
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
      if (b.k === 'cant') out.push(`${nm(b.who)} ${b.why === 'flinch' ? 'flinches' : b.why === 'slp' ? 'is asleep' : b.why === 'par' ? 'is fully paralyzed' : b.why === 'frz' ? 'is frozen' : b.why === 'recharge' ? 'must recharge' : b.why === 'ability: Truant' ? 'loafs around (Truant)' : "can't move (" + b.why + ')'}`);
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
      else if (b.k === 'item' && b.item === 'White Herb') out.push(`${nm(b.who)} White Herb clears its stat drops`);   // (after a Baton Pass or an Intimidate: nothing else says it)
      else if (b.k === 'fail') out.push(`${b.who >= 0 ? nm(b.who) + ': ' : ''}it failed`);
      else if (b.k === 'miss') out.push('miss');
      // other 'item' beats: the heal or the switch they cause says it already
      i++; }
    return out.join('; '); }
  return {readLog, sayBeats}; };
