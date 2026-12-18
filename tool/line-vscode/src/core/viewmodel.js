'use strict';

const { locateCases, trainersFromLines, remapLine, normalizeLine, logicalLines } = require('./lines');
const { shadowedLines, shadowedMessage, saveSpendMessage, isSampledNote } = require('./report');
const { locateProblems } = require('./problems');
const { foldTags } = require('./chips');
const { applyTree, applyTreeExtras, mapBlockedWithMove, blockedCaseWarnings, steerShareOf } = require('./treemodel');
const { benchOf } = require('./tree');
const { STEER_BY_LINE } = require('./blocked');
const { readSteerTotals, plannedSteers, isSteerCase } = require('./planned');
const { formatPercent } = require('./tree');
const { maskBlocks } = require('./lines');

/*
 * The infoview shows plain data, not report objects: this turns a service state plus the current document text into
 * the JSON the webview renders, so the panel logic is testable without VS Code.
 */

// the document's lines with `###` block comments blanked out (same lengths), so everything reads them like the checker does; code that writes
// lines back takes the real text from the document (move-command.js, auto-party.js, completion.js)
const splitLines = text => maskBlocks(String(text).split(/\r?\n/));

const formatSeconds = seconds => (seconds < 10 ? seconds.toFixed(1) : String(Math.round(seconds)));

const usageText = row => {
  if (row.unused) return 'never used';
  if (row.usageKind === 'turns') return `${row.usage.text.slice(1)} turns per fight`;
  if (row.usage) return `${row.usage.text} of fights`;
  return '';
};

/**
 * The case the checker says shadows this one (a case above it matches whatever reaches it, so it never runs):
 * {line: its 0-based line in the document now (null: gone), snapshotLine: the line the checker named}.
 */
const shadowOf = (shadows, snapshotLine, snapshotLines, lines) => {
  const by = shadows.get(snapshotLine);
  if (!by) return null;
  const current = remapLine(snapshotLines, lines, by - 1);
  return { line: current >= 0 ? current : null, snapshotLine: by };
};

/** A case row of the text report: its notes (can't act, caught by) when the checker printed them, and a `-> steer` case's share. */
const caseModel = (row, index, line, cursorLine, shadowedBy = null, { lineOfSnapshot = () => -1, totals = null } = {}) => ({
  index,
  line: line < 0 ? null : line,
  snapshotLine: row.line,
  text: row.text,
  usage: shadowedBy ? 'never runs' : usageText(row),
  shadowedBy,
  unused: row.unused || Boolean(shadowedBy),
  usageValue: row.usage ? row.usage.value : 0,
  usageKind: row.usageKind,
  death: row.death ? row.death.text : null,
  deathValue: row.death ? row.death.value : 0,
  ai: row.ai,
  current: line >= 0 && line === cursorLine,
  thenLine: null,
  blocked: row.blockedNote
    ? { p: row.blockedNote.p, pText: formatPercent(row.blockedNote.p), why: row.blockedNote.why.map(item => ({ why: item.why, p: item.p, pText: formatPercent(item.p) })) }
    : null,
  caughtBy: row.caughtBy ? caughtByOf(row.caughtBy, lineOfSnapshot) : null,
  planned: isSteerCase(row.text) ? plannedOf(row, totals) : null,
  next: []
});

const caughtByOf = (caught, lineOfSnapshot) => {
  const current = lineOfSnapshot(caught.line);
  return { line: current >= 0 ? current : null, snapshotLine: caught.line, p: caught.p, pText: formatPercent(caught.p) };
};

/** A `-> steer` case in the text report: how often fights end there, from the checker's per-line number or the goals it listed (null: not told). */
const plannedOf = (row, totals) => {
  const share = steerShareOf({ uses: row.usageKind === 'share' && row.usage ? row.usage.value : 0 }, totals ? totals.plannedBy.find(item => item.line === row.line) : null);
  return { p: share, pText: share === null ? null : formatPercent(share) };
};

/**
 * The text report has no lines for a blocked spot, only its "!! <why>": a case matches here but cannot act (or, "steer by line N",
 * the plan leaves it open on purpose). `lineOfSnapshot` maps a line of the checked text to the document now (-1: gone).
 */
/**
 * The ways of a double battle's open spot (report.js: `way N%:` blocks) as the routes the panel draws for "How you get here": one turn per
 * decision, both of our mons and both foes with their HP, the plan line that acted (a link to the document line now), and what happened.
 */
const waysToRoutes = (ways, lineOfSnapshot) =>
  (ways || [])
    .filter(way => way.turns.length)
    .map(way => ({
      shareText: way.share.text,
      summary: way.turns.map(turn => `${turn.turn}:${turn.caseLine}`).join(' '),
      lines: [],
      turns: way.turns.map(turn => {
        const current = lineOfSnapshot(turn.caseLine);
        return {
          turn: turn.turn,
          us: { mons: turn.us, name: turn.us.map(mon => mon.name).join(' + '), hp: '', extras: '' },
          them: { mons: turn.them, name: turn.them.map(mon => mon.name).join(' + '), hp: '', extras: '' },
          caseLine: turn.caseLine,
          line: current >= 0 ? current : null,
          forced: turn.sendIn,
          helper: null,
          via: null,
          chanceText: '',
          events: turn.events.map(event => ({ parts: [{ text: event, tone: / fainted$/.test(event) ? 'faint' : '' }] }))
        };
      })
    }));

const steerModel = (item, lineOfSnapshot = line => line - 1, lines = []) => {
  // a planned steer: the row says "planned, line N" (a newer checker) or its reason is "steer by line N"
  const steerMatch = STEER_BY_LINE.exec(item.error || '');
  let plannedAt = null;
  if (item.plannedLine) plannedAt = item.plannedLine;
  else if (steerMatch) plannedAt = Number(steerMatch[1]);
  const steerLine = plannedAt === null ? -1 : lineOfSnapshot(plannedAt);
  const needsSend = Boolean(item.sides) && plannedAt === null && (item.tags.includes('send') || item.sides.ours[0].hp === 'fainted');
  // a case that matches here but cannot act: the checker's note under the row names the lines (a newer checker), else only its reason is known
  let blocked = null;
  if (item.blockedNote) blocked = mapBlockedWithMove({ line: item.blockedNote.line, why: item.blockedNote.why, fits: item.blockedNote.fits, fromChecker: true }, lineOfSnapshot, lines);
  else if (item.error && plannedAt === null) blocked = { line: null, snapshotLine: null, why: item.error, fits: null, fromChecker: false };
  return {
    index: item.index,
    share: item.share.text,
    shareValue: item.share.value,
    // the exact report's own id for the spot: how the branch tree's routes, AI picks and options find it
    goalId: item.goalId || null,
    situation: item.situation,
    tags: item.tags,
    // the tags as the header says them: the boost of every stat is one chip
    tagChips: foldTags(needsSend ? item.tags.filter(tag => tag !== 'send') : item.tags, { foe: item.sides ? item.sides.foe : '', me: item.sides ? item.sides.mon : '' }),
    otherVersions: item.otherVersions,
    turn: item.turnFrom === item.turnTo ? `turn ${item.turnFrom}` : `turn ${item.turnFrom}-${item.turnTo}`,
    afterDeath: item.afterDeath,
    error: null,
    blocked,
    planned: plannedAt === null ? null : { line: steerLine >= 0 ? steerLine : null, snapshotLine: plannedAt },
    deliberate: plannedAt !== null,
    steerLine: steerLine >= 0 ? steerLine : null,
    // the text report lists the whole party; only the hurt bench mons are worth a line. Singles get routes from the branch tree; a double
    // battle's report brings its own (prove --ways: the likeliest ways in from the sampled fights)
    routes: waysToRoutes(item.ways, lineOfSnapshot),
    bench: benchOf(item.party, item.sides ? item.sides.mon : ''),
    // a planned steer's row says which case to paste to cover the spot ("Togedemaru 5-57 vs Lunatone 2-87 -> ": the action is up to the player)
    paste: item.paste || '',
    // a send-in (our mon fainted: the row carries the `send` tag): the plan needs a `send` case here
    needsSend,
    sendLine: needsSend ? `${item.sides.mon}${item.sides.ours[0].hp === 'fainted' ? ' fainted' : ''} vs ${item.sides.foe} -> send <mon>` : null,
    stub: '',
    ai: null,
    // a double battle's open spot: the AI's odds per AI mon, from the line under the row (the tree gives singles theirs in `ai`)
    aiByMon: item.aiByMon || null,
    overBar: item.share.value >= 0.001,
    parentLine: null,
    sides: item.sides
  };
};

/**
 * @param {{fileName: string, lines: string[], documentVersion: number, state?: object, cursorLine?: number, expanded?: Set<string>}} input
 */
const buildViewModel = ({ fileName, lines, documentVersion, state, cursorLine = -1, expanded = new Set() }) => {
  const model = {
    fileName,
    mode: null,
    // the report was sampled (the plan has too many branches to enumerate): its numbers are estimates
    sampled: false,
    // the branch tree next to the text report: {status, note, seconds, present, cut, ...}; null when the result is a tree alone
    tree: null,
    bar: 0.001,
    branches: [],
    fightTree: null,
    traces: [],
    // a gauntlet's trainers in order ("Winstrate Victor > Winstrate Victoria")
    trainer: trainersFromLines(lines).map(fight => fight.name).filter(Boolean).join(' > '),
    // a gauntlet's report: the share of all fights that won each fight, [{trainer, won, wonValue}]
    gauntlet: null,
    status: 'never',
    waiting: false,
    stale: false,
    error: null,
    seconds: null,
    finishedAt: null,
    args: [],
    problems: [],
    notes: [],
    reportVersion: null,
    summary: null,
    cases: [],
    steer: [],
    plannedSteers: [],
    steerMore: 0,
    deaths: [],
    causes: [],
    causesMore: null,
    blockedCases: [],
    cursorCase: -1,
    showingLastGood: false
  };
  if (!state) return model;

  model.status = state.status || 'never';
  model.waiting = Boolean(state.waiting);
  model.error = state.error || null;
  const latest = state.report;

  if (latest) {
    const snapshotLines = splitLines(state.text || '');
    const located = locateProblems(latest, snapshotLines);
    model.problems = located
      .map(problem => ({ ...problem, line: remapLine(snapshotLines, lines, problem.line), byLine: problem.by === null || problem.by === undefined ? -1 : remapLine(snapshotLines, lines, problem.by) }))
      .filter(problem => problem.line >= 0)
      .map(problem => {
        // a case that never runs: say it with the line numbers of the document as it is now, and point at the case that matches first
        const shadowed = problem.code === 'shadowed' && problem.byLine >= 0;
        const spends = problem.code === 'save-spend' && problem.byLine >= 0 && Boolean(problem.move);
        let related = [];
        let message = problem.message;
        if (shadowed) {
          related = [{ line: problem.byLine, message: `matches first: ${normalizeLine(logicalLines(lines)[problem.byLine] || '')}` }];
          message = shadowedMessage(problem.line + 1, problem.byLine + 1, problem.hint);
        } else if (spends) {
          // the line that keeps the PP back, told with the line numbers of the document as it is now
          related = [{ line: problem.byLine, message: `keeps it back: ${normalizeLine(logicalLines(lines)[problem.byLine] || '')}` }];
          message = saveSpendMessage(problem.move, problem.foes, problem.byLine + 1);
        } else if (problem.code === 'self-switch' && problem.byLine >= 0) {
          related = [{ line: problem.byLine, message: `the case for it, below this line: ${normalizeLine(logicalLines(lines)[problem.byLine] || '')}` }];
        }
        return { line: problem.line, start: problem.start, end: problem.end, severity: problem.severity, message, code: problem.code || '', related };
      });
    model.notes = latest.notes.filter(note => !isSampledNote(note));
    if (latest.crashed) model.error = latest.crashed.split('\n')[0];
  }

  const good = state.good;
  if (!good) return model;

  model.reportVersion = good.version;
  model.stale = good.version !== documentVersion;
  model.seconds = formatSeconds(good.seconds);
  model.finishedAt = good.finishedAt;
  model.args = good.args || [];
  const hasText = Boolean(good.report && (good.report.summary || good.report.cases.length || good.report.steer.length));
  if (good.tree && !hasText) {
    // a result that is the branch tree alone
    try {
      return applyTree(model, good, { lines, cursorLine, expanded, splitLines });
    } catch (error) {
      model.error = `could not read the checker's branch tree (${error.message}); set line.check.tree to off to use the text report`;
      return model;
    }
  }

  applyText(model, good, { lines, cursorLine });
  // the tree of this text, or, until the tree of a newer text is done, the last tree there was (it keeps the panel's routes and fight tree
  // from vanishing at every check)
  const source = good.tree
    ? { tree: good.tree, text: good.text, sameText: true, version: good.version, seconds: good.treeSeconds, finishedAt: good.finishedAt }
    : state.lastTree
      ? { tree: state.lastTree.tree, text: state.lastTree.text, sameText: state.lastTree.version === good.version, version: state.lastTree.version, seconds: state.lastTree.seconds, finishedAt: state.lastTree.finishedAt }
      : null;
  model.tree = treeInfo(state, good, source);
  if (source) {
    try {
      applyTreeExtras(model, source, { lines, cursorLine, expanded, splitLines });
    } catch (error) {
      model.tree = { ...model.tree, status: 'failed', present: false, stale: false, note: `could not read the checker's branch tree (${error.message})` };
    }
  }
  return model;
};

/**
 * What the branch tree is doing next to the text report shown: the tree is part of the panel when there is one (`source`: the tree of this
 * text, or the last one there was, which is `stale`), and the state of the request for the tree of this text (`state.treeStatus`) when the
 * text shown is the latest one.
 */
const treeInfo = (state, good, source) => {
  const sameResult = state.version === good.version;
  let status = 'none';
  if (good.tree) status = 'done';
  else if (sameResult && state.treeStatus) status = state.treeStatus;
  return {
    status,
    note: !good.tree && sameResult ? state.treeNote || '' : '',
    seconds: source && source.seconds !== null && source.seconds !== undefined ? formatSeconds(source.seconds) : null,
    present: Boolean(source),
    // the tree there is is of an older text than the report: the next one is on its way
    stale: Boolean(source) && !source.sameText,
    finishedAt: source ? source.finishedAt || null : null,
    // when the tree being built was started (the panel counts the time)
    startedAt: status === 'running' && state.treeStartedAt ? state.treeStartedAt : null,
    cut: null
  };
};

/** The text report of a clean run (what `prove <file>` prints) as the panel has it. */
const applyText = (model, good, { lines, cursorLine }) => {
  const report = good.report;
  const shadows = shadowedLines(report.warnings);
  const snapshotLines = splitLines(good.text || '');
  model.mode = 'text';
  model.sampled = Boolean(report.sampled);
  if (report.gauntlet) model.gauntlet = report.gauntlet.map(fight => ({ trainer: fight.trainer, won: fight.won.text, wonValue: fight.won.value }));
  const lineOfSnapshot = snapshotLine => remapLine(snapshotLines, lines, snapshotLine - 1);
  // a row of the cases table starts with its line in the checked text (an `if` line or a line of a block is printed as the whole case, so its
  // words are nowhere in the document): that line, as the document has it now; the words of the case only where that line is gone
  const byWords = locateCases(lines, report.cases);
  const locations = report.cases.map((row, index) => {
    const direct = lineOfSnapshot(row.line);
    return direct >= 0 ? direct : byWords[index];
  });
  // the text report lists the biggest open situations, so planned (a `steer by line N` row) and unplanned are told apart from those,
  // unless its summary line gives the split itself ("planned steer P   unplanned steer U")
  const summary = report.summary;
  const totals = readSteerTotals(
    {
      steer: summary ? summary.steer.value : 0,
      planned: summary && summary.planned ? summary.planned.value : undefined,
      unplanned: summary && summary.unplanned ? summary.unplanned.value : undefined
    },
    report.steer.map(item => ({ p: item.share.value, reason: item.error, planned: item.plannedLine ? { line: item.plannedLine } : undefined }))
  );
  model.cases = report.cases.map((row, index) => caseModel(row, index, locations[index], cursorLine, shadowOf(shadows, row.line, snapshotLines, lines), { lineOfSnapshot, totals }));
  model.cursorCase = model.cases.findIndex(entry => entry.current);
  model.steer = report.steer.map(item => steerModel(item, lineOfSnapshot, lines));
  model.steerMore = report.steerMore;
  model.blockedCases = blockedCaseWarnings(model.cases, model.steer, lines);
  model.plannedSteers = plannedSteers(totals, model.steer, {
    lineOf: lineOfSnapshot,
    textOf: (snapshotLine, current) => {
      const row = report.cases.find(entry => entry.line === snapshotLine);
      if (row) return row.text;
      return current >= 0 ? normalizeLine(logicalLines(lines)[current]) : '';
    },
    formatPercent
  });
  model.summary = summary
    ? {
        unplannedDeath: summary.unplannedDeath.text,
        unplannedDeathValue: summary.unplannedDeath.value,
        // the sampled engine's error on the death number ("15.0% +-1.6%")
        deathError: summary.deathError ? summary.deathError.text : null,
        note: summary.deathError ? '' : summary.unplannedDeathNote,
        win: summary.win.text,
        steer: formatPercent(totals.steer),
        steerValue: totals.steer,
        planned: formatPercent(totals.planned),
        plannedValue: totals.planned,
        // every unplanned steer, the ones after a death included (the checker prints the two apart, and lists them together)
        unplanned: formatPercent(totals.unplanned),
        unplannedValue: totals.unplanned,
        unplannedNoDeath: summary.afterDeath ? summary.unplannedNoDeath.text : null,
        afterDeath: summary.afterDeath ? summary.afterDeath.text : null,
        tooRare: summary.tooRare ? summary.tooRare.text : null,
        tooRareValue: summary.tooRare ? summary.tooRare.value : 0,
        stillGoing: summary.stillGoing ? summary.stillGoing.text : null,
        loss: summary.loss ? summary.loss.text : null
      }
    : null;
  model.deaths = report.deaths.map(entry => ({ mon: entry.mon, share: entry.share.text, value: entry.share.value, planned: entry.planned }));
  model.causes = report.causes.map(entry => {
    const caseIndex = entry.line === null ? -1 : report.cases.findIndex(row => row.line === entry.line);
    const line = caseIndex >= 0 ? locations[caseIndex] : -1;
    return { share: entry.share.text, text: entry.text, line: line >= 0 ? line : null };
  });
};

module.exports = { buildViewModel, splitLines, usageText, formatSeconds };
