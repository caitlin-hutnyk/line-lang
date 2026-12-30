'use strict';

/*
 * The ways a sampled report lists under an open spot or a cause of death (report.js: `way N%:` blocks, prove --ways) as the routes the panel
 * draws for "How you get here" / "How it happens": one turn per decision, both sides with their HP, the plan line that acted (a link to the
 * document line now), and what happened. Each way is one fight the checker played, the heaviest of those that went the same way.
 *
 * A single battle's turns are in the branch tree's words, so turn.js tells them as it tells the tree's; a double battle's have their own.
 */

const { describeTurn } = require('./turn');
const { foldTurns } = require('./loops');

const isDoublesWay = way => way.turns.some(turn => turn.us.length > 1 || turn.them.length > 1);

/** Are these the ways of a single battle? (false when there are none) */
const isSinglesWays = ways => Boolean(ways && ways.length) && !ways.some(isDoublesWay);

const STATUSES = new Set(['par', 'brn', 'psn', 'tox', 'slp', 'frz']);

/** A mon of a way ("Glalie", hp "full" | "fainted" | "88", state "par, atk -1, spa +2") as a side of the tree's decision points. */
const sideOf = mon => {
  const value = mon.hp === 'fainted' ? 0 : Number(mon.hp) || 1;
  const side = { name: mon.name, hp: [value, value], max: mon.hp === 'full' ? 1 : Infinity, boosts: {} };
  for (const word of (mon.state || '').split(', ').filter(Boolean)) {
    const stage = /^(\w+) ([+-]\d+)$/.exec(word);
    if (stage) side.boosts[stage[1]] = Number(stage[2]);
    else if (STATUSES.has(word)) side.status = word;
  }
  return side;
};

/** The names turn.js needs to read a way's sentences: every mon that stands in one of its turns or comes in, ours first. */
const namesOf = turns => {
  const ours = new Set(turns.flatMap(turn => turn.us.map(mon => mon.name)));
  const theirs = new Set(turns.flatMap(turn => turn.them.map(mon => mon.name)));
  for (const turn of turns) {
    for (const event of turn.events) {
      const match = /^(.+) comes in$/.exec(event);
      // a mon that comes in on the last turn stands in none: it is ours when the plan's action names it ("switch Salazzle")
      if (match && !ours.has(match[1]) && !theirs.has(match[1])) (turn.action.includes(match[1]) ? ours : theirs).add(match[1]);
    }
  }
  return { names: [...ours, ...theirs], ours: ours.size };
};

const doublesSides = turn => ({
  us: { mons: turn.us, name: turn.us.map(mon => mon.name).join(' + '), hp: '', extras: '' },
  them: { mons: turn.them, name: turn.them.map(mon => mon.name).join(' + '), hp: '', extras: '' },
  events: turn.events.map(event => ({ parts: [{ text: event, tone: / fainted$/.test(event) ? 'faint' : '' }] }))
});

const waysToRoutes = (ways, lineOfSnapshot, trainer = '') =>
  (ways || [])
    .filter(way => way.turns.length)
    .map(way => {
      const cast = isDoublesWay(way) ? null : { ...namesOf(way.turns), trainer };
      const route = {
        shareText: way.share.text,
        summary: way.turns.map(turn => `${turn.turn}:${turn.caseLine}`).join(' '),
        lines: [],
        turns: way.turns.map(turn => {
          const current = lineOfSnapshot(turn.caseLine);
          const told = cast ? describeTurn(cast, { me: sideOf(turn.us[0]), foe: sideOf(turn.them[0]) }, { text: turn.events.join('; ') }) : doublesSides(turn);
          return {
            turn: turn.turn,
            us: told.us,
            them: told.them,
            caseLine: turn.caseLine,
            line: current >= 0 ? current : null,
            action: turn.action,
            forced: turn.sendIn,
            helper: null,
            via: null,
            chanceText: '',
            events: told.events,
            rows: told.rows || null
          };
        })
      };
      return { ...route, folds: foldTurns(route.turns) };
    });

module.exports = { waysToRoutes, isSinglesWays };
