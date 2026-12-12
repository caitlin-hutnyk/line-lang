// BUG-297: Showdown stat ids (spd = Sp. Def, spe = Speed) misread by testers. Plain names for printed output only;
// --start / --start-foe INPUT syntax (spd-1, spe+2) is unchanged.
const BOARD = {atk: 'Atk', def: 'Def', spa: 'SpAtk', spd: 'SpDef', spe: 'Speed', accuracy: 'Acc', evasion: 'Eva'};
const LONG = {atk: 'Attack', def: 'Defense', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Speed', accuracy: 'Accuracy', evasion: 'Evasion'};
const board = k => BOARD[k] || k;
// "-unboost p2a: Tauros spd 1" -> "-unboost p2a: Tauros spd 1 (Sp. Def -1)" (id kept for any parser; reading aid appended)
const annotate = l => l.replace(/^(-(un)?boost\b.*? (atk|def|spa|spd|spe|accuracy|evasion) (\d+))/, (m, all, un, k, n) => `${all} (${LONG[k]} ${un ? '-' : '+'}${n})`);
// BUG-398: the board prints the NET stage of every stat that has changed since the mon entered, zero included ("Atk+2,Speed+0"), so a
// log line "-unboost spe 2" is never misread as the net stage. m = monView: {boosts, touched}
const ORDER = ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'];
const boardBoosts = m => ORDER.filter(b => (m.boosts || {})[b] || (m.touched || []).includes(b)).map(b => { const v = (m.boosts || {})[b] || 0; return board(b) + (v >= 0 ? '+' : '') + v; }).join(',');
module.exports = {board, annotate, LONG, boardBoosts};
