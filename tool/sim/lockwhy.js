// BUG-852: name the real reason a mon cannot switch, from its volatiles (the request only says trapped:true).
module.exports = function lockWhy(mon) {
  const v = (mon && mon.volatiles) || {};
  if (v.twoturnmove) return `mid-charge on ${v.twoturnmove.move || 'a two-turn move'} (Dig / Fly / Bounce / Dive / Solar Beam...: it must release it next turn)`;
  if (v.lockedmove) return `locked into ${(mon.lastMove && mon.lastMove.name) || 'Outrage / Thrash / Petal Dance'} for its remaining turns (Outrage-type lock)`;
  if (v.mustrecharge) return 'recharging after a Hyper Beam-type move';
  if (v.rollout || v.iceball) return 'locked into Rollout / Ice Ball';
  if (v.bide) return 'storing energy with Bide';
  if (v.partiallytrapped) return 'BOUND by a binding move (Bind / Wrap / Fire Spin / Magma Storm...)';
  if (v.octolock) return 'in Octolock';
  if (v.noretreat) return 'under No Retreat';
  if (v.trapped) return 'TRAPPED by Mean Look / Block / Spider Web / Jaw Lock / Anchor Shot / Thousand Waves (a trapping move)';
  return 'TRAPPED by an opposing trapping ability or move (Arena Trap, Shadow Tag, Magnet Pull on Steel, Mean Look, Jaw Lock, the hell-room Magma Storm...)';
};
