'use strict';

/*
 * Parsers for the text `tool/checker/prove <file>.line` prints.
 *
 * Nothing here touches VS Code or the file system, so it runs under plain `node --test`.
 * The formats come from the checker itself: lineReport() in tool/checker/prove.js (exhaustive singles)
 * and check() / tryAll() in tool/checker/sample.js (doubles and --try). Both engines print the same shape:
 *
 *    13  Masquerain any vs Kubfu any -> Gust                               x2.3  death 2.1%
 *    -  else steer                                                        97.0%
 *
 *    STEER (what no case covers yet):
 *       93.7%  Masquerain 1-42 vs Lopunny full   turn 3-5
 *
 *    unplanned death 3.4% (in what the cases cover)   win 0%   steer 97.0%   too rare to follow 1.4%
 *      Masquerain     2.1%
 *        0.76%  Masquerain: Kubfu Mega Punch, step 4 (Masquerain in)
 *    0 runs, 35/35 reused, 0.04 s
 *
 * Anything this file does not recognise is kept in `notes` and never throws: a checker that prints a new
 * line must not break the editor.
 */

const PERCENT = String.raw`[<>]?\d+(?:\.\d+)?%`;
const USAGE = String.raw`x\d+(?:\.\d+)?|${PERCENT}`;

const CASE_ROW = new RegExp(
  String.raw`^\s*(\d+)  (.*?)\s+(?:(${USAGE})|(unused))(?:  death (${PERCENT}))?(?:   AI: (.*?))?\s*$`
);
// the row of the cases table that totals the steer no case acts on: "-  else steer  97.0%" (older checkers) or "-  unplanned steer (no case acts)  97.1%"
const STEER_TOTAL_ROW = new RegExp(String.raw`^\s+-\s+(?:else steer|unplanned steer \(no case acts\))\s+(${PERCENT})\s*$`);
// a case that matches spots it cannot act in, and one that fits spots another case caught, at the end of its row:
// "97.8%  can't act 97.1%: Paras is already in 57.8%, Paras has fainted 39.3%" / "unused  fits 57.8% where line 17 matches first"
const CASE_NOTE = new RegExp(String.raw`\s{2}(can't act (${PERCENT}): (.*?)|fits (${PERCENT}) where line (\d+) matches first)(?=\s{2,}death |\s{3}AI: |\s*$)`);
// under a steer row of the checker that says which case matched: "line 17 matches but can't act: Paras is already in; line 19 fits this spot (put it above line 17)"
const STEER_BLOCKED_ROW = /^\s{10}line (\d+) matches but can't act: (.+?)(?:; line (\d+) fits this spot.*|; no case after it fits this spot.*)?\s*$/;
const STEER_ROW = new RegExp(String.raw`^\s*(${PERCENT})  (.+?)   turn (\d+(?:-\d+)?)\s*$`);
const STEER_PARTY_ROW = /^\s{10}party: (.*)$/;
// under a steer row of a double battle: the AI's odds there, per AI mon (the tree has them for singles; doubles have no tree)
// "AI: Dedenne: Dazzling Gleam 68%, Electroweb > Parasect 32%; Clefairy: Follow Me 50%, Helping Hand 50%"
const STEER_AI_ROW = /^\s{10}AI: (.*)$/;
// under a planned steer: the case to paste to cover that spot ("paste: Togedemaru 5-57 vs Lunatone 2-87 -> ": the player adds the action)
const STEER_PASTE_ROW = /^\s{10}paste: (.*)$/;
const STEER_MORE_ROW = /^\s{10}and (\d+) more/;
// under a steer row of a double battle (prove --ways, sampled report): the likeliest ways into the spot, turn by turn
//   "          way 70.5%:"
//   "            T2  Grotle 73 + Hariyama full vs Simipour full + Sneasel full  [line 9] switch Togedemaru | Vital Throw > Sneasel"
//   "                Togedemaru came in; Sneasel: Ice Punch > Hariyama; Hariyama ate Sitrus Berry"
const STEER_WAY_ROW = new RegExp(String.raw`^\s{10}way (${PERCENT}):\s*$`);
const STEER_WAY_TURN_ROW = /^\s{12}T(\d+)  (.+?) vs (.+?)  \[line (\d+)\]( send-in:)? ?(.*)$/;
const STEER_WAY_EVENTS_ROW = /^\s{16}(\S.*)$/;
// "... win 0%   steer 97.0%" (older checkers) or "... win 0%   planned steer 12.6%   unplanned steer 0%   still going 3%"
const SUMMARY_ROW = new RegExp(
  String.raw`^unplanned death (.+?)   win (${PERCENT})(?:   planned steer (${PERCENT}))?   (unplanned )?steer (${PERCENT})` +
    String.raw`(?:   (?:uncovered|unplanned) after a death (${PERCENT}))?(?:   still going (${PERCENT}))?(?:   too rare to follow (${PERCENT}))?(?:   loss (${PERCENT}))?(?:   COVERAGE ERRORS (\d+)(?: \(\d+ planned\))?)?\s*$`
);
const DEATH_ROW = new RegExp(String.raw`^\s{2}(\S.*?)\s+(${PERCENT})(  \(planned\))?\s*$`);
const CAUSE_ROW = new RegExp(String.raw`^\s*(${PERCENT})  (.+?)(?:  \[line (\d+)\])?\s*$`);
const FOOTER_ROW = /^(\d+) (?:runs|turns played), (\d+)(?:\/(\d+))? reused, ([\d.]+) s\s*$/;
const STILL_GOING_ROW = /still going after \d+ turns/;
// the first line of a report the checker sampled instead of enumerating (a plan with too many branches): "(too many branches to enumerate: sampled fights instead; --prove insists)"
// a gauntlet (several trainer: headers): the share of all fights that won each fight, in order ("gauntlet: Victor 98.0% > Victoria 91.2%   (...)")
const GAUNTLET_ROW = /^gauntlet: (.+?)\s{3}\(/;
const GAUNTLET_FIGHT = new RegExp(String.raw`(.+?) (${PERCENT})(?: > |$)`, 'g');
const SAMPLED_ROW = /^\(too many branches to enumerate: sampled fights instead/;

/**
 * "2.1%" -> {text: '2.1%', value: 0.021, bound: ''}; "<0.001%" keeps its bound. Anything else is null.
 * @param {string} text
 */
const parsePercent = text => {
  const match = /^([<>]?)(\d+(?:\.\d+)?)%$/.exec(String(text).trim());
  if (!match) return null;
  return { text: match[0], bound: match[1], value: Number(match[2]) / 100 };
};

/** Percent field -> {text, value} with a 0 fallback so sorting and arithmetic never see null. */
const percentOrZero = text => parsePercent(text) || { text: String(text), bound: '', value: 0 };

/**
 * Split "A 1-42 vs B full" (or the doubles form "A full + B 20 vs X any + Y full") into sides.
 * The HP is the last word of each part: species such as "Tapu Fini" or "Mr. Mime" contain spaces.
 */
const parseSituation = text => {
  const halves = String(text).split(' vs ');
  if (halves.length !== 2) return null;
  const side = half =>
    half.split(' + ').map(part => {
      const match = /^(.+?)\s+(\S+)$/.exec(part.trim());
      // "Luvdisc Lv80" is a name (one of a trainer's several Luvdisc), not an HP
      return match && !/^lv\d+$/i.test(match[2]) ? { name: match[1], hp: match[2] } : { name: part.trim(), hp: '' };
    });
  const ours = side(halves[0]);
  const foes = side(halves[1]);
  return { ours, foes, mon: ours[0].name, foe: foes[0].name };
};

/**
 * One "PLAN ERROR ..." message (without the prefix) -> where it points and what it names.
 * `line` is the 1-based line the checker counted; `key` is a header key when no line is given.
 * @returns {{raw: string, message: string, line: number|null, key: string|null, token: string|null, kind: string}}
 */
const parsePlanError = raw => {
  const error = { raw, message: raw, line: null, key: null, token: null, kind: 'other' };
  let text = raw;
  let match = /^line (\d+): (.*)$/.exec(text);
  if (match) {
    error.line = Number(match[1]);
    text = match[2];
  } else if ((match = /^(start|sacks|live|rule \d+): (.*)$/.exec(text))) {
    error.key = match[1].startsWith('rule') ? null : match[1];
    text = match[2];
  }
  error.message = text;

  if ((match = /^(.+) is not in the party$/.exec(text))) {
    error.kind = 'unknown-mon';
    error.token = match[1];
    if (error.line === null && !error.key) error.key = 'party';
  } else if ((match = /^the trainer has no (.+)$/.exec(text))) {
    error.kind = 'unknown-foe';
    error.token = match[1];
  } else if ((match = /^(.+) does not know (.+)$/.exec(text))) {
    error.kind = 'unknown-move';
    error.token = match[2];
  } else if ((match = /^unknown condition "(.*?)"(?:: did you mean (.+)\?)?$/.exec(text))) {
    error.kind = 'unknown-condition';
    error.token = match[1];
    // the checker's did-you-mean: rewrites that parse ("Torterra def -1" -> "me def -1"), offered as quick fixes
    error.suggestions = match[2] ? [...match[2].matchAll(/"([^"]+)"/g)].map(found => found[1]) : [];
  } else if ((match = /^([A-Za-z]+): a trust block's keys are plan, ends and risk: did you mean "([a-z]+):"\?$/.exec(text))) {
    // a near-miss key in a trust block ("end:" -> "ends:"); the squiggle sits on the key, the guess is a quick fix
    error.kind = 'trust-key';
    error.token = match[1];
    error.suggestions = [match[2]];
  } else if ((match = /^(.+) not in box$/.exec(text))) {
    error.kind = 'not-in-box';
    error.token = match[1];
    error.key = 'party';
  } else if ((match = /^No trainer matches "(.*)"$/.exec(text))) {
    error.kind = 'unknown-trainer';
    error.token = match[1];
    error.key = 'trainer';
  } else if ((match = /^no def (.+) \(unknown helper\)$/.exec(text)) || (match = /^-> (?:trust )?(\S+) takes the whole turn: write it alone, not with \|$/.exec(text))) {
    // v2: a `-> name` that no def block defines (any undefined name with an underscore is read as a helper)
    error.kind = /^no def /.test(text) ? 'unknown-helper' : 'helper-in-doubles';
    error.token = match[1];
  } else if ((match = /^def (.+) is already defined at line \d+$/.exec(text)) || (match = /^def (.+) has no cases$/.exec(text)) || (match = /^def (.*?): a helper name is /.exec(text))) {
    error.kind = 'helper-definition';
    error.token = match[1];
  } else if ((match = /^dead isn't part of Line any more: write "(.+) fainted"$/.exec(text))) {
    // `<mon> dead` is gone: "<mon> fainted" in an if line is the state now (the mon is down at that decision)
    error.kind = 'dead-state';
    error.token = 'dead';
    error.mon = match[1];
  } else if ((match = /^write a send-in as "(.+)", not with "if (.+) fainted"$/.exec(text))) {
    // a case that asks for its own mon fainted (`Octillery vs Carracosta if Octillery fainted -> send Hitmonlee`): a send-in is written
    // "<mon> fainted vs <foe> -> send <mon>"; the checker says the line to write
    error.kind = 'own-fainted';
    error.token = `${match[2]} fainted`;
    error.mon = match[2];
    error.suggestion = match[1];
  } else if (/^else\b.*(?:part of Line|(?:isn't|is not) needed|any ?more|no longer)/.test(text)) {
    // `else` is not part of the language any more (a spot no case covers is an unplanned steer): the line is an error, and deleting it is the fix
    error.kind = 'else-steer';
  } else if (/^each mon needs an HP/.test(text)) {
    error.kind = 'bad-hp';
  } else if (/^expected: /.test(text)) {
    error.kind = 'syntax';
  } else if (/^party mod /.test(text)) {
    error.kind = 'party-mod';
    error.key = 'party';
  }
  return error;
};

/** "ERROR box file not found: /abs/path/box.txt" and friends: the plan is unusable, not a crash. */
const parseHardError = text => {
  const match = /^ERROR box file not found: (.*)$/.exec(text);
  if (match) return { raw: text, message: `box file not found: ${match[1]}`, line: null, key: 'box', token: match[1], kind: 'box-missing' };
  return null;
};

/** The words inside a steer row's "[...]" brackets -> tags, plus how many other versions exist. */
const parseSteerTags = tagsText => {
  let text = tagsText || '';
  let otherVersions = 0;
  const more = /\s+or (\d+) other versions?$/.exec(text);
  if (more) {
    otherVersions = Number(more[1]);
    text = text.slice(0, more.index);
  }
  const tags = text.split(',').map(tag => tag.trim()).filter(Boolean);
  return { tags, otherVersions };
};

/** The part of a steer row before "   turn N": situation plus optional "!! err", "(after a death)", "[tags]". */
const parseSteerBody = body => {
  let text = body;
  // v2 prints the goal's id before the situation, and ERROR when it is at the coverage bar: "g1  ERROR Masquerain 1-31 vs Poliwhirl full"
  let goalId = null;
  let coverageError = false;
  // (the sampled report has the ERROR flag but no goal ids)
  const goal = /^(?:(g\d+)  )?(ERROR )(.*)$|^(g\d+)  (.*)$/.exec(text);
  if (goal && goal[3] !== undefined) {
    goalId = goal[1] || null;
    coverageError = true;
    text = goal[3];
  } else if (goal) {
    goalId = goal[4];
    text = goal[5];
  }
  let tagsText = '';
  const bracket = /^(.*?)\s{2}\[(.*)\]$/.exec(text);
  if (bracket) {
    text = bracket[1];
    tagsText = bracket[2];
  }
  let afterDeath = false;
  if (/\s{2}\(after a death\)$/.test(text)) {
    afterDeath = true;
    text = text.replace(/\s{2}\(after a death\)$/, '');
  }
  // a row of the PLANNED STEERS list: "planned, line 24  Togedemaru full vs Combusken 1"
  let plannedLine = null;
  const planned = /^planned, line (\d+)  (.*)$/.exec(text);
  if (planned) {
    plannedLine = Number(planned[1]);
    text = planned[2];
  }
  let error = null;
  const flagged = /^(.*?)\s{2}!! (.*)$/.exec(text);
  if (flagged) {
    text = flagged[1];
    error = flagged[2];
  }
  const parsedTags = parseSteerTags(tagsText);
  // v2 puts the reason a case that matches cannot act with the other tags: "[foe spe +1, !! Paras is already in]"
  const reasonTag = parsedTags.tags.find(tag => tag.startsWith('!! '));
  if (reasonTag) {
    if (error === null) error = reasonTag.slice(3).trim();
    parsedTags.tags = parsedTags.tags.filter(tag => tag !== reasonTag);
  }
  const { tags, otherVersions } = parsedTags;
  return { situation: text, tags, otherVersions, error, afterDeath, goalId, coverageError, plannedLine };
};

/**
 * Parse the whole report printed for a .line file.
 * @param {string} text  stdout of tool/checker/prove (stderr may be appended by the caller)
 */
const parseReport = text => {
  const report = {
    cases: [],
    steerRow: null,
    steer: [],
    steerMore: 0,
    summary: null,
    deaths: [],
    causes: [],
    footer: null,
    planErrors: [],
    warnings: [],
    crashed: null,
    notes: [],
    sampled: false,
    // a gauntlet's fights in order: [{trainer, won: {text, value}}]; null for one trainer
    gauntlet: null
  };
  const lines = String(text).replace(/\r/g, '').split('\n');
  let section = 'cases';

  for (let index = 0; index < lines.length; index++) {
    const row = lines[index];
    if (!row.trim()) continue;

    let match;
    if ((match = /^PLAN ERROR (.*)$/.exec(row))) {
      report.planErrors.push(parsePlanError(match[1]));
      continue;
    }
    const hardError = parseHardError(row);
    if (hardError) {
      report.planErrors.push(hardError);
      continue;
    }
    if (/^ERROR\b/.test(row)) {
      report.crashed = lines.slice(index).join('\n').trim();
      break;
    }
    if ((match = /^WARNING (.*)$/.exec(row))) {
      report.warnings.push(parseWarning(match[1]));
      continue;
    }
    // the list of open situations: "STEER (what no case covers yet; ...)" or, with the planned / unplanned split, "UNPLANNED STEERS (...)" and "PLANNED STEERS (...)"
    if (/^(?:STEER \(what no case covers yet\b|UNPLANNED STEERS \(|PLANNED STEERS \().*\):\s*$/.test(row)) {
      section = 'steer';
      continue;
    }
    if ((match = STEER_TOTAL_ROW.exec(row))) {
      report.steerRow = percentOrZero(match[1]);
      continue;
    }
    if ((match = SUMMARY_ROW.exec(row))) {
      report.summary = parseSummary(match);
      section = 'summary';
      continue;
    }

    if (section === 'cases') {
      const noted = takeCaseNote(row);
      if ((match = CASE_ROW.exec(noted.row))) {
        report.cases.push({ ...parseCaseRow(match), ...noted.fields });
        continue;
      }
    }
    if (section === 'steer') {
      if ((match = STEER_ROW.exec(row))) {
        report.steer.push(parseSteerRow(match, report.steer.length));
        continue;
      }
      if ((match = STEER_BLOCKED_ROW.exec(row)) && report.steer.length) {
        report.steer[report.steer.length - 1].blockedNote = { line: Number(match[1]), why: match[2], fits: match[3] ? Number(match[3]) : null };
        continue;
      }
      if ((match = STEER_PASTE_ROW.exec(row)) && report.steer.length) {
        report.steer[report.steer.length - 1].paste = match[1];
        continue;
      }
      if ((match = STEER_WAY_ROW.exec(row)) && report.steer.length) {
        const item = report.steer[report.steer.length - 1];
        (item.ways = item.ways || []).push({ share: percentOrZero(match[1]), turns: [] });
        continue;
      }
      if ((match = STEER_WAY_TURN_ROW.exec(row)) && report.steer.length && report.steer[report.steer.length - 1].ways) {
        const ways = report.steer[report.steer.length - 1].ways;
        ways[ways.length - 1].turns.push({ turn: Number(match[1]), us: parseWaySide(match[2]), them: parseWaySide(match[3]), caseLine: Number(match[4]), sendIn: Boolean(match[5]), action: match[6].trim(), events: [] });
        continue;
      }
      if ((match = STEER_WAY_EVENTS_ROW.exec(row)) && report.steer.length && report.steer[report.steer.length - 1].ways) {
        const ways = report.steer[report.steer.length - 1].ways;
        const turns = ways[ways.length - 1].turns;
        if (turns.length) turns[turns.length - 1].events = match[1].split('; ').map(event => event.trim()).filter(Boolean);
        continue;
      }
      if ((match = STEER_AI_ROW.exec(row)) && report.steer.length) {
        report.steer[report.steer.length - 1].aiByMon = parseAiByMon(match[1]);
        continue;
      }
      if ((match = STEER_PARTY_ROW.exec(row)) && report.steer.length) {
        report.steer[report.steer.length - 1].party = parsePartyHp(match[1]);
        continue;
      }
      if ((match = STEER_MORE_ROW.exec(row))) {
        report.steerMore = Number(match[1]);
        continue;
      }
    }
    if (section === 'summary') {
      if ((match = FOOTER_ROW.exec(row))) {
        report.footer = { runs: Number(match[1]), reused: Number(match[2]), seconds: Number(match[4]) };
        continue;
      }
      if ((match = CAUSE_ROW.exec(row))) {
        report.causes.push({ share: percentOrZero(match[1]), text: match[2], line: match[3] ? Number(match[3]) : null });
        continue;
      }
      if ((match = DEATH_ROW.exec(row))) {
        report.deaths.push({ mon: match[1], share: percentOrZero(match[2]), planned: Boolean(match[3]) });
        continue;
      }
    }
    if ((match = FOOTER_ROW.exec(row))) {
      report.footer = { runs: Number(match[1]), reused: Number(match[2]), seconds: Number(match[4]) };
      continue;
    }
    if ((match = GAUNTLET_ROW.exec(row))) {
      report.gauntlet = [...match[1].matchAll(GAUNTLET_FIGHT)].map(fight => ({ trainer: fight[1].trim(), won: percentOrZero(fight[2]) }));
      continue;
    }
    report.notes.push(row.trim());
  }

  report.stillGoing = report.notes.some(note => STILL_GOING_ROW.test(note));
  // the first line says so when the checker gave up enumerating; `prove --sample` skips that attempt and prints no such line, but the sampled
  // engine is the one that gives its death number an error ("15.0% (+-1.6%)"; the exact one says "(in what the cases cover)")
  report.sampled = report.notes.some(note => SAMPLED_ROW.test(note)) || Boolean(report.summary && report.summary.deathError);
  return report;
};

/** A report with nothing in it: what a tree result carries so every consumer can read `report.planErrors` and friends. */
const emptyReport = () => parseReport('');

const parseCaseRow = match => {
  const [, line, text, usage, unused, death, ai] = match;
  const row = { line: Number(line), text, unused: Boolean(unused), usage: null, usageKind: 'none', death: null, ai: [] };
  if (usage && usage.startsWith('x')) {
    row.usageKind = 'turns';
    row.usage = { text: usage, value: Number(usage.slice(1)) };
  } else if (usage) {
    row.usageKind = 'share';
    row.usage = percentOrZero(usage);
  }
  if (death) row.death = percentOrZero(death);
  if (ai) {
    row.ai = ai.split(', ').map(part => {
      const pair = /^(.+) (\d+)%$/.exec(part.trim());
      return pair ? { move: pair[1], percent: Number(pair[2]) } : { move: part.trim(), percent: null };
    });
  }
  return row;
};

const parseSteerRow = (match, index) => {
  const [, share, body, turn] = match;
  const parsed = parseSteerBody(body);
  const turns = turn.split('-').map(Number);
  return {
    index,
    share: percentOrZero(share),
    turnFrom: turns[0],
    turnTo: turns[turns.length - 1],
    party: null,
    paste: '',
    sides: parseSituation(parsed.situation),
    ...parsed
  };
};

/** "Dedenne: Dazzling Gleam 68%, Electroweb 32%; Clefairy: Follow Me 50%" -> [{mon, picks: [{move, percent}]}] */
const parseAiByMon = text =>
  text.split('; ').map(part => {
    const at = part.indexOf(': ');
    const mon = at >= 0 ? part.slice(0, at).trim() : '';
    const picks = (at >= 0 ? part.slice(at + 2) : part).split(', ').map(pick => {
      const pair = /^(.+) (\d+)%$/.exec(pick.trim());
      return pair ? { move: pair[1], percent: Number(pair[2]) } : { move: pick.trim(), percent: null };
    }).filter(pick => pick.move);
    return { mon, picks };
  }).filter(entry => entry.picks.length);

/** "Masquerain 1-42, Paras full" -> [{name, hp}] */
/** "Grotle 73 + Hariyama full" -> [{name: 'Grotle', hp: '73'}, {name: 'Hariyama', hp: 'full'}] (the HP is the last word of each). */
const parseWaySide = text =>
  text.split(' + ').map(part => {
    const found = /^(.+?) (full|fainted|\d+)$/.exec(part.trim());
    return found ? { name: found[1], hp: found[2] } : { name: part.trim(), hp: '' };
  });

const parsePartyHp = text =>
  text.split(', ').map(part => {
    const match = /^(.+?)\s+(\S+)$/.exec(part.trim());
    return match ? { name: match[1], hp: match[2] } : { name: part.trim(), hp: '' };
  });

/** A share as the checker prints it, from a number: 0.126 -> {text: '12.6%', value: 0.126}, 0.97 -> '97.0%', 0.00087 -> '0.087%'. */
const percentFromValue = value => {
  const percent = 100 * value;
  let text;
  if (percent === 0) text = '0%';
  else if (percent >= 1) text = `${percent.toFixed(1)}%`;
  else text = `${+percent.toPrecision(2)}%`;
  return { text, bound: '', value };
};

const parseSummary = match => {
  const [, deathText, win, planned, unplannedLabel, steer, afterDeath, stillGoing, tooRare, loss, coverageErrors] = match;
  const lead = /^([<>]?\d+(?:\.\d+)?%)/.exec(deathText);
  const given = percentOrZero(steer);
  // "planned steer P   unplanned steer U": the steer is the two together; the older "steer S" is all of it, and says nothing of the split
  const plannedShare = planned ? percentOrZero(planned) : null;
  const split = Boolean(unplannedLabel) || plannedShare !== null;
  // "unplanned after a death A" ("uncovered after a death" in older checkers) is an end state of its own, not a part of U: win, planned steer,
  // unplanned steer and A add up to all the fights (win 61.9 + planned 20.3 + unplanned 11.5 + after a death 6.4 = 100.1), and the unplanned steers
  // the checker lists are U and A together (the "unplanned steer (no case acts)" row of the cases table is their sum)
  const afterShare = afterDeath ? percentOrZero(afterDeath) : null;
  const afterValue = afterShare ? afterShare.value : 0;
  const unplannedValue = given.value + afterValue;
  // the sampled engine prints the error of its death number: "15.0% (+-1.6%)"
  const errorMatch = lead ? /^\(\+-(\d+(?:\.\d+)?%)\)/.exec(deathText.slice(lead[1].length).trim()) : null;
  return {
    coverageErrors: coverageErrors ? Number(coverageErrors) : 0,
    unplannedDeath: lead ? percentOrZero(lead[1]) : { text: '0%', bound: '', value: 0 },
    unplannedDeathNote: lead ? deathText.slice(lead[1].length).trim() : deathText.trim(),
    deathError: errorMatch ? percentOrZero(errorMatch[1]) : null,
    win: percentOrZero(win),
    // nothing to add to the checker's own number (no planned steer, none after a death): keep it as it printed it
    steer: plannedShare || afterShare ? percentFromValue((plannedShare ? plannedShare.value : 0) + unplannedValue) : given,
    planned: plannedShare,
    unplanned: split ? percentFromValue(unplannedValue) : null,
    // the part of the unplanned steer that is not after a death
    unplannedNoDeath: given,
    afterDeath: afterShare,
    stillGoing: stillGoing ? percentOrZero(stillGoing) : null,
    tooRare: tooRare ? percentOrZero(tooRare) : null,
    loss: loss ? percentOrZero(loss) : null
  };
};

/**
 * The note at the end of a case row of the checker that says which cases cannot act (see CASE_NOTE), taken out of the row:
 * {row: the row without it, fields: {blockedNote: {p, why: [{why, p}]}} or {caughtBy: {line, p}} or nothing}.
 */
const takeCaseNote = row => {
  const note = CASE_NOTE.exec(row);
  if (!note) return { row, fields: {} };
  const without = row.replace(note[0], '');
  const fits = (share, line) => ({ line: Number(line), p: percentOrZero(share).value });
  if (note[1].startsWith('fits')) return { row: without, fields: { caughtBy: fits(note[4], note[5]) } };
  // a case that blocks some spots and fits others says both: "can't act 0.39%: Masquerain has fainted; fits 72.5% where line 27 matches first"
  let reasons = note[3];
  let caughtBy = null;
  const both = /^(.*?); fits (\S+%) where line (\d+) matches first$/.exec(reasons);
  if (both) {
    reasons = both[1];
    caughtBy = fits(both[2], both[3]);
  }
  const why = reasons.split(/, (?=\S.*? [<>]?\d+(?:\.\d+)?%$|\S.*? [<>]?\d+(?:\.\d+)?%, )/).map(part => {
    const split = /^(.*\S)\s+([<>]?\d+(?:\.\d+)?%)$/.exec(part.trim());
    return split ? { why: split[1], p: percentOrZero(split[2]).value } : { why: part.trim(), p: 0 };
  });
  return { row: without, fields: { blockedNote: { p: percentOrZero(note[2]).value, why }, ...(caughtBy ? { caughtBy } : {}) } };
};

/** The words of a shadowed-case warning, with the line numbers it is told with: "line 20 never runs: line 17 matches first (put the narrower case above it)". */
const shadowedMessage = (line, by, hint) => `line ${line} never runs: line ${by} matches first${hint ? ` (${hint})` : ''}`;

/** The words of a save-spend warning, with the line numbers it is told with: a case that can spend the PP a `save:` line keeps back. */
const saveSpendMessage = (move, foes, saveLine) => `this can spend the ${move} saved for ${foes} (save: on line ${saveLine}); add "${move} spare" or a PP count`;

const warningOf = fields => ({ message: '', kind: 'other', line: null, by: null, hint: '', mon: null, item: null, move: null, foes: null, ...fields });

/**
 * One warning of the checker, from its text report ("WARNING ...") or its JSON.
 *   "Mon: Item is not in docs/owned_items.txt"                                     -> kind unowned-item (mon, item)
 *   "line 20: never runs, line 17 matches first (put the narrower case above it)"   -> kind shadowed (line, by, hint)
 *   "line 55: else steer isn't needed any more; delete this line"                  -> kind else-steer, on line 55 (an interim build of the checker)
 *   "line 6: this can spend the Fake Out saved for Combusken (save: on line 3); add ..." -> kind save-spend (line, by = the save: line, move, foes)
 *   "line 5: something else"                                                        -> kind other, on line 5
 *   anything else                                                                   -> kind other, no line
 * `message` is what to show; `line` / `by` are 1-based lines of the file that was checked.
 */
const parseWarning = text => {
  const owned = /^(.+?): (.+) is not in docs\/owned_items\.txt$/.exec(text);
  if (owned) return warningOf({ message: text, kind: 'unowned-item', mon: owned[1], item: owned[2] });
  const shadowed = /^line (\d+): never runs, line (\d+) matches first(?: \((.*)\))?$/.exec(text);
  if (shadowed) {
    const hint = shadowed[3] || '';
    return warningOf({ message: shadowedMessage(shadowed[1], shadowed[2], hint), kind: 'shadowed', line: Number(shadowed[1]), by: Number(shadowed[2]), hint });
  }
  // "line 6: this can spend the Fake Out saved for Combusken and Poliwhirl (save: on line 3); add "Fake Out spare" or a PP count"
  const saveSpend = /^line (\d+): this can spend the (.+) saved for (.+) \(save: on line (\d+)\); add ".+" or a PP count$/.exec(text);
  if (saveSpend) {
    return warningOf({ message: saveSpendMessage(saveSpend[2], saveSpend[3], saveSpend[4]), kind: 'save-spend', line: Number(saveSpend[1]), by: Number(saveSpend[4]), move: saveSpend[2], foes: saveSpend[3] });
  }
  const onLine = /^line (\d+): (.+)$/.exec(text);
  const message = onLine ? onLine[2] : text;
  // the plan switches a mon to itself when it is in ("when Paras is in, this switches Paras to itself; ... (line 19 is below it)", or, when no case
  // for that mon is below it, "this switches Timburr to itself (Timburr is the one in); pick a move or another mon"); the case that has to go above is named
  if (/^(?:when .+ is in, )?this switches .+ to itself/.test(message)) {
    const below = /\(line (\d+) is below it\)/.exec(message);
    return warningOf({ message, kind: 'self-switch', line: onLine ? Number(onLine[1]) : null, by: below ? Number(below[1]) : null });
  }
  // an old `else steer` line, as an interim build of the checker warned about it (the checker now fails the plan with an error, see parsePlanError)
  if (/^else steer\b/.test(message) && /(?:isn't|is not|not) needed|any ?more/.test(message)) {
    return warningOf({ message, kind: 'else-steer', line: onLine ? Number(onLine[1]) : null });
  }
  if (onLine) return warningOf({ message, line: Number(onLine[1]) });
  return warningOf({ message });
};

const positiveInteger = value => (Number.isInteger(value) && value > 0 ? value : null);

/** One entry of the `warnings` array of the checker's JSON: a plain string (the older ones) or {kind, line, by, text}. */
const warningFromJson = entry => {
  if (typeof entry === 'string') return parseWarning(entry);
  if (entry === null || typeof entry !== 'object') return null;
  let text = '';
  if (typeof entry.text === 'string') text = entry.text;
  else if (typeof entry.message === 'string') text = entry.message;
  const kind = typeof entry.kind === 'string' && entry.kind ? entry.kind : 'other';
  const line = positiveInteger(entry.line);
  const by = positiveInteger(entry.by);
  if (kind === 'shadowed' && line && by) {
    // the checker's text says it the way its text report does ("line 20: never runs, line 17 matches first (...)"); one wording for both
    const hint = /\((.*)\)\s*$/.exec(text);
    return warningOf({ message: shadowedMessage(line, by, hint ? hint[1] : ''), kind, line, by, hint: hint ? hint[1] : '' });
  }
  // an older warning wrapped in an object keeps what its words say (an item that is not owned names the mon and the item)
  const parsed = parseWarning(text);
  return { ...parsed, kind: parsed.kind === 'other' ? kind : parsed.kind, line: line || parsed.line, by: by || parsed.by };
};

/** line -> the line that matches first, for the cases the checker says never run (both 1-based lines of the checked file). */
const shadowedLines = warnings => new Map((warnings || []).filter(warning => warning.kind === 'shadowed' && warning.line && warning.by).map(warning => [warning.line, warning.by]));

/** The warnings of a tree JSON (`warnings`, when the checker has them); unknown entries are skipped. */
const warningsFromTree = tree => (tree && Array.isArray(tree.warnings) ? tree.warnings.map(warningFromJson).filter(Boolean) : []);

/**
 * Parse the output of `prove <file> --try ["A vs X" [#n]]`.
 * @returns {{nothing: boolean, header: object|null, ai: object[], options: object[], footer: object|null, planErrors: object[], crashed: string|null, notes: string[]}}
 */
const parseTry = text => {
  const result = { nothing: false, header: null, ai: [], options: [], footer: null, planErrors: [], crashed: null, notes: [] };
  const lines = String(text).replace(/\r/g, '').split('\n');
  let current = null;

  for (let index = 0; index < lines.length; index++) {
    const row = lines[index];
    if (!row.trim()) continue;
    let match;
    if ((match = /^PLAN ERROR (.*)$/.exec(row))) {
      result.planErrors.push(parsePlanError(match[1]));
    } else if (parseHardError(row)) {
      result.planErrors.push(parseHardError(row));
    } else if (/^ERROR\b/.test(row)) {
      result.crashed = lines.slice(index).join('\n').trim();
      break;
    } else if (/^nothing uncovered there/.test(row)) {
      result.nothing = true;
    } else if (
      (match = new RegExp(
        String.raw`^(.+?)(?:  \[(.*)\])?, turn (\d+)(?: \(send in\))?: (${PERCENT}) of fights(?:   \[(?:version (\d+) of (\d+)|most likely of (\d+) versions)[^\]]*\])?\s*$`
      ).exec(row))
    ) {
      const { tags } = parseSteerTags(match[2] || '');
      result.header = {
        situation: match[1],
        sides: parseSituation(match[1]),
        tags,
        turn: Number(match[3]),
        share: percentOrZero(match[4]),
        version: match[5] ? Number(match[5]) : 1,
        versions: Number(match[6] || match[7] || 1)
      };
    } else if ((match = /^\s+AI: (.*)$/.exec(row))) {
      result.ai = match[1].split(', ').map(part => part.trim()).filter(Boolean);
    } else if ((match = /^(\d+) options, (\d+) turns played, ([\d.]+) s\s*$/.exec(row))) {
      result.footer = { options: Number(match[1]), turns: Number(match[2]), seconds: Number(match[3]) };
    } else if ((match = /^\s{8}\s*(\S+%) -> (.*)$/.exec(row)) && current) {
      current.next.push({ share: percentOrZero(match[1]), text: match[2].trim() });
    } else if ((match = /^  (.+?)\s+death (.*?)\s+(?:foe )?KO\s*(.*?)\s*$/.exec(row))) {
      current = { label: match[1].trim(), deaths: parseMonPercents(match[2]), kos: parseMonPercents(match[3]), next: [] };
      result.options.push(current);
    } else if (/^\s*\d+(\.\d+)? s\s*$/.test(row)) {
      result.footer = result.footer || { options: result.options.length, turns: 0, seconds: Number(row) };
    } else {
      result.notes.push(row.trim());
    }
  }
  return result;
};

/** "Paras 23.4%, Masquerain 5%" or "0" or "-" -> [{mon, share}] */
const parseMonPercents = text => {
  const trimmed = String(text).trim();
  if (!trimmed || trimmed === '0' || trimmed === '-') return [];
  return trimmed
    .split(', ')
    .map(part => {
      const match = /^(.+) ([<>]?\d+(?:\.\d+)?%)$/.exec(part.trim());
      return match ? { mon: match[1], share: percentOrZero(match[2]) } : null;
    })
    .filter(Boolean);
};

/** The first line of a sampled report ("(too many branches to enumerate: sampled fights instead; --prove insists)"). */
const isSampledNote = text => SAMPLED_ROW.test(String(text).trim());

module.exports = {
  parsePercent,
  isSampledNote,
  parseReport,
  emptyReport,
  parseTry,
  parsePlanError,
  parseSituation,
  parseSteerBody,
  parseSteerTags,
  parseWarning,
  warningsFromTree,
  shadowedLines,
  shadowedMessage,
  saveSpendMessage
};
