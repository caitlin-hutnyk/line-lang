// Builds the Leader Brawly fixture battle exactly like the checker does (tool/sim/sim.js runOne setup), at the first decision point.
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..', '..', 'tool');
const FIX = path.join(__dirname, '..', '..', 'tool/checker/plans');
process.env.RNB_BOX = process.env.RNB_BOX || path.join(FIX, 'brawly2_order_box.txt');
const S = require(ROOT + '/sim/sim');
const R = require(ROOT + '/sim/rnbmod');
const D = require(ROOT + '/lib/data');
const {Battle} = require(ROOT + '/node_modules/@pkmn/sim');
// RNB_FIX_PARTY='A@Item,B,...' (with RNB_BOX) walks another party, e.g. tool/checker/plans/brawly_loop.line's; RNB_FIX_TRAINER='Leader Roxanne'
// another trainer (the line's trainer: header)
const PARTY = process.env.RNB_FIX_PARTY ? process.env.RNB_FIX_PARTY.split(',').map(x => x.trim()) : ['Masquerain@Oran Berry', 'Paras@Oran Berry', 'Togedemaru@Oran Berry', 'Buizel@Oran Berry', 'Grotle@Oran Berry', 'Timburr@Oran Berry'];
const TRAINER = process.env.RNB_FIX_TRAINER || 'Leader Brawly';
// RNB_FIX_FOE='A@Item,...' (test walks only): the AI side is a party from the same box instead of the trainer (effects no trainer has yet,
// e.g. an AI-side U-turn into Iron Barbs, or a player-side Defiant)
const FOE = process.env.RNB_FIX_FOE ? process.env.RNB_FIX_FOE.split(',').map(x => x.trim()) : null;
const foeSets = () => (FOE ? S.playerSets(FOE) : S.trainerSets(D.findTrainer(TRAINER)));
function sets() { return {p1: S.playerSets(PARTY), p2: foeSets()}; }
// a fresh battle at turn 1's decision point (same calls as runOne before its loop)
function makeBattle(seed = [1, 7, 13, 101], party = PARTY) {
  const s = {p1: S.playerSets(party), p2: foeSets()};
  const battle = new Battle({formatid: 'gen8customgame', seed: S.battleSeed(seed)});
  battle.setPlayer('p1', {name: 'Player', team: s.p1});
  battle.setPlayer('p2', {name: 'AI', team: s.p2});
  R.fixPP(battle, FOE ? null : D.findTrainer(TRAINER));
  R.locationField(battle, FOE ? null : D.findTrainer(TRAINER));
  if (battle.p1.activeRequest && battle.p1.activeRequest.teamPreview) { battle.choose('p1', 'default'); battle.choose('p2', 'default'); }
  return battle;
}
module.exports = {ROOT, FIX, S, R, D, Battle, PARTY, TRAINER, sets, makeBattle};
