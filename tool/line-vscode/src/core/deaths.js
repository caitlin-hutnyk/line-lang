'use strict';

const { computeRouteMaps, describeMergedRoutes, deathKey } = require('./route');
const { formatPercent } = require('./tree');

/*
 * The deaths of a plan: each mon, and a row for each thing that kills it. The checker lists a cause per turn ("Slowbro: Celesteela Earthquake (crit), turn 13",
 * "... turn 14", 151 of them for one plan); here the turns are one row with the ways into it, told as the open situations are.
 *
 * The branch tree has the deaths with their way there; the report counts every fight but lists its likeliest causes only, and brings sampled
 * fights when the plan is too big for the tree. A row takes what each of them has.
 */

/** The ways to die shown for a mon; the rest are one line. */
const MAX_WAYS = 3;
/** ... and only those at least this likely next to the mon's likeliest one. */
const MIN_PART = 0.05;
/** Shares under this read as the report writes them, "<0.01%". */
const SMALL = 0.0001;
const CAUSE = /^(.+?): (.+?)( \(crit\))?, (?:step|turn) (\d+)(?: \(.*\))?$/;

/** "Slowbro: Celesteela Earthquake (crit), turn 14" -> {mon, by, crit, turn}; words it cannot read stay whole in `mon`. */
const parseCause = text => {
  const match = CAUSE.exec(String(text));
  return match ? { mon: match[1], by: match[2], crit: Boolean(match[3]), turn: Number(match[4]) } : { mon: String(text), by: '', crit: false, turn: null };
};

/** How a way spells what a mon lost its last HP to. */
const CHIPS = { brn: 'burn', psn: 'poison', tox: 'poison' };

/** "Arcanine" (a cause) and "Arcanine-Hisui" (a death) are the same mon. */
const sameMon = (left, right) => left === right || left.startsWith(`${right}-`) || right.startsWith(`${left}-`);

const spanText = turns => {
  if (!turns.length) return '';
  const low = Math.min(...turns);
  const high = Math.max(...turns);
  return low === high ? `turn ${low}` : `turns ${low}-${high}`;
};

/** What the words of a way say killed `mon`: the last hit on it before it faints, or what it lost HP to. null: not told. */
const killerOf = (text, mon, names) => {
  const parts = String(text || '').split('; ');
  const at = parts.indexOf(`${mon} faints`);
  for (let k = at - 1; k >= 0; k--) {
    const part = parts[k];
    const chip = part.startsWith(`${mon} -`) && /^-\d+ \((.+)\)$/.exec(part.slice(mon.length + 1));
    if (chip) return { by: CHIPS[chip[1]] || chip[1], foe: '', move: CHIPS[chip[1]] || chip[1], crit: false };
    const foe = names.find(name => name !== mon && part.startsWith(`${name} `));
    const hit = foe && /^([A-Z].*?) (\d.*)$/.exec(part.slice(foe.length + 1));
    if (hit) return { by: `${foe} ${hit[1]}`, foe, move: hit[1], crit: /\bcrit\b/.test(hit[2]) };
  }
  return null;
};

/**
 * Every death in the tree: {mon, by, crit, sack, p, turns, ends}. One outcome of a decision can hold several ways to die (Hex, Discharge, a
 * crit): each is counted under what killed in it, and is the last turn of the ways told for it.
 */
const treeDeaths = index => {
  const names = [...(index.tree.names || [])].sort((left, right) => right.length - left.length);
  const rows = new Map();
  const add = (node, edge, death, way) => {
    const mon = death.name || (index.tree.names || [])[death.mon] || '';
    const told = killerOf((way || edge).text, mon, names) || { by: death.by || '', foe: '', move: '', crit: Boolean(death.crit) };
    const key = [mon, told.by, told.crit].join('|');
    if (!rows.has(key)) rows.set(key, { mon, ...told, sack: false, p: 0, turns: [], ends: [] });
    const row = rows.get(key);
    const p = way ? way.p : edge.p;
    row.sack = row.sack || Boolean(death.sack);
    row.p += p;
    row.turns.push(node.turn);
    row.ends.push({ id: edge.id, edge: way ? { ...edge, p, text: way.text, events: way.events || edge.events, hp: way.hp, paths: [way] } : edge, share: edge.p > 0 ? p / edge.p : 0 });
  };
  for (const node of index.nodes.values()) {
    for (const id of node.out || []) {
      const edge = index.edges.get(id);
      for (const death of (edge && edge.deaths) || []) {
        // an outcome can also hold fights the mon lives through (its recoil, on a better roll): only the ways that say it faints count
        const ways = (edge.paths || []).filter(way => way.text && way.p > 0);
        if (ways.length) {
          for (const way of ways) if (String(way.text).split('; ').includes(`${death.name || (index.tree.names || [])[death.mon]} faints`)) add(node, edge, death, way);
        } else add(node, edge, death, null);
      }
    }
  }
  return [...rows.values()];
};

const routesOf = (index, row, lineOf) => {
  const maps = computeRouteMaps(index);
  const lists = row.ends.map(({ id, edge, share }) => (maps.get(deathKey(id)) || []).map(entry => ({
    ...entry, mass: entry.mass * share, repMass: entry.repMass * share, rep: { ...entry.rep, edge }
  })));
  return describeMergedRoutes(lists, lineOf, index.describeStep);
};

/** A row of the report and one of the tree are the same death: "Rotom Hex" is "Rotom-Fan Hex". */
const sameDeath = (told, row) => sameMon(told.mon, row.mon) && told.crit === row.crit &&
  (told.by === row.by || Boolean(told.foe && row.by.endsWith(` ${told.move}`) && sameMon(told.foe, row.by.slice(0, -told.move.length - 1))));

const reportDeaths = causes => {
  const rows = new Map();
  for (const cause of causes) {
    const { mon, by, crit, turn } = parseCause(cause.text);
    const key = [mon, by, crit].join('|');
    // the causes come likeliest first: the first one's fights and line stand for the row
    if (!rows.has(key)) rows.set(key, { mon, by, crit, p: 0, turns: [], shareText: cause.share, routes: cause.routes || [], line: cause.line, merged: 0 });
    const row = rows.get(key);
    row.p += cause.value;
    row.merged++;
    if (turn !== null) row.turns.push(turn);
  }
  return [...rows.values()];
};

/**
 * The mons that die, each with what kills it, likeliest first.
 * @param {{deaths: {mon: string, share: string, value: number, planned: boolean}[], causes: object[], index: object|null, sameText: boolean,
 *   lineOf: (snapshotLine: number) => number}} input  deaths: the report's, per mon; causes: {text, share, value, line, routes}
 * @returns {object[]}  the deaths, each with `ways` ({title, share, turns, line, routes, sampled}) and `more`, the rarer ways left out
 */
const describeDeaths = ({ deaths, causes = [], index = null, sameText = true, lineOf = () => -1 }) => {
  const known = index ? treeDeaths(index) : [];
  const rows = reportDeaths(causes).map(row => ({ ...row, told: known.find(other => sameDeath(other, row)) || null }));
  // a tree of an older text only tells the ways of what the report has
  if (sameText || !causes.length) for (const told of known) if (!rows.some(row => row.told === told)) rows.push({ ...told, told });
  for (const row of rows) {
    if (!row.told) continue;
    // both leave deaths out (the report lists its likeliest causes, the tree follows the likelier branches): the larger share is the nearer one
    if (sameText && row.told.p > row.p) Object.assign(row, { p: row.told.p, merged: 0 });
  }
  rows.sort((left, right) => right.p - left.p);
  return deaths.map(death => {
    const own = rows.filter(row => sameMon(row.mon, death.mon));
    const shown = own.filter((row, position) => position < MAX_WAYS && row.p >= MIN_PART * own[0].p);
    return {
      ...death,
      ways: shown.map(row => {
        const sampled = row.routes || [];
        const routes = sampled.length || !row.told ? sampled : routesOf(index, row.told, lineOf);
        return {
          title: `${(row.told && row.told.by) || row.by || 'fainted'}${row.crit ? ' crit' : ''}`,
          share: row.merged === 1 ? row.shareText : row.p < SMALL ? '<0.01%' : formatPercent(row.p),
          // the turns as the drawers number them (the report counts a send-in as a turn)
          turns: spanText(routes.length ? routes.map(route => route.turns[route.turns.length - 1].turn) : row.turns),
          line: row.line === undefined ? null : row.line,
          sampled: sampled.length > 0,
          routes
        };
      }),
      more: own.length - shown.length
    };
  });
};

module.exports = { describeDeaths, parseCause };
