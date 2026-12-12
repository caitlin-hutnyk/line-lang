// BUG-853 / BUG-854: annotate the raw battle log before sim.js / sim2.js trace() filters it, so the printed trace names a status change's cause
// and the turn a replacement switch belongs to. Returns a new array; the battle's own log is untouched.
module.exports = function tagLog(log) {
  let turn = 0; const fainted = new Set();
  return log.map((l, i) => {
    let m;
    if ((m = /^\|turn\|(\d+)/.exec(l))) { turn = +m[1]; fainted.clear(); return l; }
    if ((m = /^\|faint\|(p[12][ab]?)/.exec(l))) { fainted.add(m[1]); return l; }
    // BUG-854: a switch into a slot whose mon fainted this turn is the REPLACEMENT: it happens at the end of the turn that already printed, before the next 'turn' marker
    if ((m = /^\|switch\|(p[12][ab]?):/.exec(l)) && turn > 0 && fainted.has(m[1])) { fainted.delete(m[1]); return l + `|[REPLACEMENT after the faint, still the end of turn ${turn}; the next turn is ${turn + 1}]`; }
    // BUG-853: '-curestatus slp [msg]' with no item / move source right before the mon's own action is the sleep counter running out, not a cure by the hit above it
    if ((m = /^\|-curestatus\|([^|]+)\|slp\|\[msg\]$/.exec(l))) {
      const prev = log[i - 1] || '', next = log[i + 1] || '';
      if (!/^\|-enditem\||\[from\]|^\|-activate\|/.test(prev) && new RegExp('^\\|(move|cant)\\|' + m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\|').test(next)) return l + ' WOKE UP: its sleep counter ran out at the start of its own action (NOT cured by the move printed above)';
    }
    return l;
  });
};
