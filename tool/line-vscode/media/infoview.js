/* Webview side of the Line infoview: renders the view model sent by src/infoview.js. No libraries. */
(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const saved = vscode.getState() || {};
  const closedSections = new Set(saved.closed || []);
  /** Which "also" routes the user opened (keyed by situation and route), so a refresh of the panel does not close them again. */
  const openAlso = new Set(saved.alsoOpen || []);
  /** Which "how you get here" dropdowns are open (they start closed: a click opens one), keyed by situation. */
  const openHow = new Set(saved.howOpen || []);
  /** Which death replays the user opened or closed against their default (the two likeliest start open), by cause. */
  const replayChoice = new Map(Object.entries(saved.replay || {}));
  let model = null;

  const persist = () => vscode.setState({ closed: [...closedSections], alsoOpen: [...openAlso].slice(-60), howOpen: [...openHow].slice(-60), replay: Object.fromEntries([...replayChoice].slice(-60)) });

  const escapeHtml = value =>
    String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

  /** Escaped text in which tokens with a hyphen ("->", "1-42", "Raticate-Alola") never break across lines. */
  const nowrap = value => escapeHtml(value).replace(/\S*-\S*/g, token => `<span class="nowrap">${token}</span>`);

  const toneForDeath = value => {
    if (!value) return 'good';
    return value < 0.01 ? 'warn' : 'bad';
  };

  const chip = (label, value, tone, sub = '', title = '') =>
    `<div class="chip ${tone}"${title ? ` title="${escapeHtml(title)}"` : ''}><span class="chip-label">${escapeHtml(label)}</span><span class="chip-value">${escapeHtml(value)}</span>${sub ? `<span class="chip-sub">${escapeHtml(sub)}</span>` : ''}</div>`;

  const clock = milliseconds => (milliseconds ? new Date(milliseconds).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');

  /** A link that jumps to a document line. "line 14" never breaks between the word and the number. */
  const link = (line, text) => `<a data-action="reveal" data-line="${line}" tabindex="0">${escapeHtml(text.replace(/^([Ll]ine) (\d+)$/, '$1\u00a0$2'))}</a>`;
  /** "line 17" as a link when the line is in the document, as plain text when the checker named one that is gone. */
  const lineRef = (line, snapshotLine, word = 'line') => (line === null || line === undefined ? escapeHtml(`${word} ${snapshotLine}`) : link(line, `${word} ${line + 1}`));

  const statusLine = m => {
    if (m.status === 'running') {
      const what = m.waiting ? 'waiting for the checker slot (another run is going on this machine)' : 'checking...';
      return `<div class="status running"><span class="spinner"></span>${what}${m.cases.length ? ' <span class="muted">showing the previous result</span>' : ''}</div>`;
    }
    if (m.error) return `<div class="status failed">checker failed: ${escapeHtml(m.error)}</div>`;
    if (m.status === 'never') return '<div class="status">not checked yet</div>';
    const parts = [];
    if (m.finishedAt) parts.push(`checked ${clock(m.finishedAt)}`);
    if (m.seconds !== null) parts.push(`${m.seconds} s`);
    if (m.mode === 'tree') parts.push('branch tree');
    if (m.mode === 'text') parts.push(m.sampled ? 'sampled fights' : 'text report');
    if (m.args && m.args.length) parts.push(escapeHtml(m.args.join(' ')));
    let line = parts.join(' · ');
    if (m.stale) line += ' · <strong>edited since this run</strong>';
    if (m.problems.some(problem => problem.severity === 'error') && m.cases.length) line += ' · showing the last result that ran';
    return `<div class="status">${line}</div>`;
  };

  const header = m => `
    <header>
      <div class="title"><span class="trainer">${escapeHtml(m.trainer || m.fileName)}</span><span class="file">${escapeHtml(m.trainer ? m.fileName : '')}</span></div>
      <div class="actions">
        <button data-action="check" class="primary" title="Run the checker on the current text">Check</button>
        <button data-action="check-final" title="--final: slower, tighter odds">Final</button>
      </div>
      ${statusLine(m)}
    </header>`;

  /**
   * One problem: a link to its line, then the message. A message that starts with its own line ("line 20 never runs: ...") is not said twice,
   * and the other line it names (the case that matches first) is a link too.
   */
  const problemText = problem => {
    const own = `line ${problem.line + 1}`;
    const start = problem.message.startsWith(own) ? problem.message.slice(own.length) : ` ${problem.message}`;
    let rest = escapeHtml(start);
    const other = problem.related && problem.related.length ? problem.related[0] : null;
    if (other) {
      const name = `line ${other.line + 1}`;
      rest = rest.replace(name, link(other.line, name));
    }
    return `${link(problem.line, own)}${rest}`;
  };

  /** The box at the top lists the errors first and at most this many; the Problems panel of the editor has them all. */
  const MAX_PROBLEMS_SHOWN = 6;

  const problems = m => {
    if (!m.problems.length) return '';
    const errors = m.problems.filter(problem => problem.severity === 'error');
    const tone = errors.length ? '' : ' warning';
    const ordered = [...errors, ...m.problems.filter(problem => problem.severity !== 'error')];
    const items = ordered.slice(0, MAX_PROBLEMS_SHOWN).map(problem => `<li>${problemText(problem)}</li>`);
    if (ordered.length > MAX_PROBLEMS_SHOWN) items.push(`<li class="muted">and ${ordered.length - MAX_PROBLEMS_SHOWN} more: the Problems panel lists them all</li>`);
    return `<div class="problems${tone}" role="alert"><ul>${items.join('')}</ul></div>`;
  };

  const summary = m => {
    if (!m.summary) return '';
    const s = m.summary;
    // the sampled engine says how far its death number can be off ("15.0% ± 1.6%")
    const death = s.deathError ? `${s.unplannedDeath} ± ${s.deathError}` : s.unplannedDeath;
    const chips = [
      chip('Unplanned death', death, toneForDeath(s.unplannedDeathValue), '', m.sampled ? 'Estimated from sampled fights; the number after ± is how far it can be off' : ''),
      chip('Win', s.win, 'quiet')
    ];
    // the plan stops on purpose where a case says `-> steer` (planned); where no case acts it is missing something (unplanned)
    if (s.plannedValue > 0) chips.push(chip('Planned steer', s.planned, 'quiet'));
    // the checker prints the unplanned steers after a death apart; they are unplanned steers like the rest
    let split = '';
    if (s.afterDeath) split = s.unplannedNoDeath === '0%' ? 'all after a death' : `${s.unplannedNoDeath} + ${s.afterDeath} after a death`;
    chips.push(chip('Unplanned steer', s.unplanned, s.unplannedValue ? 'open' : 'good', split));
    if (s.tooRare) chips.push(chip('Too rare to follow', s.tooRare, 'quiet'));
    if (s.stillGoing) chips.push(chip('Still going', s.stillGoing, 'quiet'));
    if (s.loss) chips.push(chip('Loss', s.loss, 'bad'));
    const note = s.note ? `<div class="muted">${escapeHtml(s.note)}</div>` : '';
    const sampled = m.sampled
      ? '<div class="muted">Sampled fights: the plan has too many branches to enumerate, so these numbers are estimates (Final samples more, slower).</div>'
      : '';
    // an exact report that leaves a big share of the fights out (every branch under the cut) is not a count of them
    const leavesOut =
      !m.sampled && s.tooRareValue >= 0.1
        ? `<div class="problems warning" role="alert">This report leaves out ${escapeHtml(s.tooRare)} of the fights (every branch too rare to follow): the numbers above are for the rest only. <code>--sample</code> counts every fight.</div>`
        : '';
    const unaccounted =
      s.unaccountedValue > 0.01
        ? `<div class="problems warning" role="alert">Unaccounted ${escapeHtml(s.unaccounted)}: the checker lost track of this much probability (see the steps marked "odds lost"). Above about 1% do not trust the numbers.</div>`
        : '';
    // a gauntlet: one chip per fight, the share of all fights that won it (the summary above is the whole gauntlet; Win is the last fight won)
    const fights = m.gauntlet
      ? `<div class="chips gauntlet">${m.gauntlet.map((fight, index) => chip(`${index + 1}. ${fight.trainer}`, fight.won, fight.wonValue >= 0.999 ? 'good' : 'quiet', 'won', 'The share of all sampled runs of the gauntlet that won this fight')).join('')}</div>`
      : '';
    return `<div class="chips">${chips.join('')}</div>${fights}${sampled}${leavesOut}${note}${unaccounted}`;
  };

  /** "1 min 23 s": how long the tree has been building. */
  const elapsedText = milliseconds => {
    const seconds = Math.max(0, Math.round(milliseconds / 1000));
    return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  };

  /**
   * What the branch tree is doing next to the report: the numbers above are complete without it, and the routes and the fight tree fill in
   * when it lands, by themselves (a tree of an older text stays until then). Only a tree that failed has a button.
   */
  const treeStatusBlock = m => {
    const tree = m.tree;
    if (!tree) return '';
    const note = tree.note ? ` <span class="muted">${escapeHtml(tree.note)}</span>` : '';
    const old = tree.present && tree.stale ? 'The routes and the fight tree below are from the last tree until it is done.' : '';
    if (tree.status === 'waiting') return `<div class="tree-status"><span class="spinner"></span>The branch tree follows in a moment. ${old || 'The numbers above are complete without it.'}</div>`;
    if (tree.status === 'running') {
      const since = tree.startedAt ? ` <span class="elapsed" data-since="${escapeHtml(String(tree.startedAt))}">${escapeHtml(elapsedText(Date.now() - tree.startedAt))}</span>` : '';
      return `<div class="tree-status"><span class="spinner"></span>Building the branch tree${since}. ${old || 'How you get to each open situation and the fight tree fill in when it is done; the numbers above are complete without it.'}</div>`;
    }
    if (tree.status === 'onsave') return `<div class="tree-status muted">The branch tree is built when you save. ${old || 'The numbers above are complete without it.'}</div>`;
    if (tree.status === 'failed') return `<div class="tree-status failed">The branch tree failed:${note} <button data-action="build-tree" title="Try the branch tree again">Try again</button></div>`;
    if (tree.present && tree.stale) {
      const when = tree.finishedAt ? ` of ${clock(tree.finishedAt)}` : '';
      return `<div class="tree-status muted">The routes and the fight tree below are from the branch tree${when}, before your last edit.</div>`;
    }
    if (tree.present) return '';
    if (tree.note) return `<div class="tree-status muted">No branch tree:${note}</div>`;
    return '';
  };

  /* ---------- routes: how the fight gets to a situation ---------- */

  const routeLineHtml = (pieces, label) =>
    `<div class="route-line">${label}${pieces.map(piece => (piece.line === undefined || piece.line === null ? nowrap(piece.text) : link(piece.line, piece.text))).join('')}</div>`;

  /** One route: a line for the top level, and one for each helper it goes through. */
  const routeLines = (route, label = '') => route.lines.map((pieces, position) => routeLineHtml(pieces, position === 0 ? label : '')).join('');

  /** One side of the matchup: the name in semibold, its HP when it is not full, its status and stat stages in muted parentheses. */
  const sideHtml = side => {
    // a double battle's side: both mons, each with its HP
    if (side.mons) return side.mons.map(mon => sideHtml({ name: mon.name, hp: mon.hp === 'full' ? '' : mon.hp, extras: '' })).join(' + ');
    const hp = side.hp ? ` <span class="muted nowrap">${escapeHtml(side.hp)}</span>` : '';
    const extras = side.extras ? ` <span class="muted nowrap">(${escapeHtml(side.extras)})</span>` : '';
    return `<b>${nowrap(side.name)}</b>${hp}${extras}`;
  };

  /** The plan line that acted on this turn, a small muted link (a send-in after a faint says so, and a helper's turn names the helper). */
  const turnLine = turn => {
    const helper = [turn.forced ? 'send-in' : '', turn.helper || ''].filter(Boolean).map(escapeHtml).join(', ');
    const label = helper ? `${helper}, ` : '';
    const caller = turn.via ? `line ${turn.via.line === null ? turn.via.snapshotLine : turn.via.line + 1}` : '';
    const title = turn.helper && caller ? ` title="${escapeHtml(`${turn.helper}, called by ${caller}`)}"` : '';
    if (turn.line === null || turn.line === undefined) return turn.caseLine ? `<span class="way-line"${title}>${label}line\u00a0${escapeHtml(String(turn.caseLine))}</span>` : '';
    return `<a class="way-line" data-action="reveal" data-line="${turn.line}" tabindex="0"${title}>${label}line\u00a0${turn.line + 1}</a>`;
  };

  /**
   * One turn of a way in, as a block in the panel's own font: the turn number in a gutter, "Us vs Them" with their HP when it is not full and
   * their states, the plan line that acted on the right, and under it one line for each thing that happened, in the order it happened
   * (a faint in red). The chance of this outcome is at the end of the last line, when it is not nearly certain.
   */
  const turnBlock = (turn, previous) => {
    const chance = turn.chanceText
      ? `<span class="way-chance" title="How likely this outcome is at this point of the fight, given how the turn starts">${escapeHtml(turn.chanceText)}</span>`
      : '';
    const last = turn.events.length - 1;
    const body = turn.events
      .map((event, position) => {
        const text = event.parts.map(part => `<span${part.tone === 'faint' ? ' class="way-faint"' : ''}>${nowrap(part.text)}</span>`).join('');
        return `<div class="way-ev"><span class="way-ev-text">${text}</span>${position === last ? chance : ''}</div>`;
      })
      .join('');
    const headChance = turn.events.length ? '' : chance;
    // the send-in after a faint is the same game turn as the step before it: no second number, the block hangs under that turn
    const goesOn = Boolean(previous) && previous.turn === turn.turn;
    return `<li class="way-turn${goesOn ? ' way-more' : ''}"><span class="way-no">${goesOn ? '' : escapeHtml(String(turn.turn))}</span><div class="way-head"><span class="way-matchup">${sideHtml(turn.us)} vs ${sideHtml(turn.them)}</span>${headChance}${turnLine(turn)}</div>${body ? `<div class="way-body">${body}</div>` : ''}</li>`;
  };

  /** A route as a list of turns; a route that has no turns (a reader without them) keeps its summary lines. */
  const routeBody = (route, scope = '') => {
    if (!route.turns || !route.turns.length) return `<div class="route">${routeLines(route)}</div>`;
    const blocks = route.turns.map((turn, position) => turnBlock(turn, route.turns[position - 1]));
    // the turns of a stall are one row that opens ("Primarina ⇄ Torterra ×10")
    const rows = [];
    for (let position = 0; position < blocks.length; ) {
      const fold = (route.folds || []).find(entry => entry.from === position);
      if (fold) {
        const key = `${scope}|loop|${fold.from}|${route.summary}`;
        rows.push(`<li class="way-loop"><details data-also="${escapeHtml(key)}"${openAlso.has(key) ? ' open' : ''}><summary><b>${nowrap(fold.label)} ×${fold.rounds}</b> <span class="muted">turns ${fold.turns[0]}-${fold.turns[1]}</span></summary><ul class="way">${blocks.slice(fold.from, fold.to).join('')}</ul></details></li>`);
        position = fold.to;
      } else rows.push(blocks[position++]);
    }
    return `<ul class="way">${rows.join('')}</ul>`;
  };

  /**
   * "How you get here": a dropdown that opens on a click (and stays open across refreshes of the panel); under its title one muted line says
   * which route this is and how much of the situation the tree sees. Inside, the likeliest way in, turn by turn, and, collapsed, up to two
   * more ("also (5%)"). `scope` keys the open ones. A situation the tree does not reach says so instead.
   */
  const routeBlock = (routes, scope, note = '', coverage = null, { sampled = false, title: heading = 'How you get here' } = {}) => {
    if (!routes || !routes.length) return note ? `<div class="routes"><div class="route-note muted">${escapeHtml(note)}</div></div>` : '';
    const [main, ...others] = routes;
    const key = `${scope}|how`;
    // a route of the sampled report is one fight it played, the heaviest of those that went the same way
    const which = sampled ? `One sampled fight${others.length || main.shareText !== '100.0%' ? `, the most common way (${main.shareText} of them)` : ''}.` : others.length ? `Most likely route, ${main.shareText} of the ways in.` : 'The only route.';
    const seen = coverage ? ` The tree follows ${coverage.seen} of fights here (the report counts ${coverage.counts}).` : '';
    const title = main.pathShareText ? ` title="${escapeHtml(`This exact sequence is ${main.pathShareText} of the ways in: the others differ in what the AI picks and how the rolls go.`)}"` : '';
    const also = others
      .map(other => {
        const alsoKey = `${scope}|${other.summary}`;
        return `<details class="route-also" data-also="${escapeHtml(alsoKey)}"${openAlso.has(alsoKey) ? ' open' : ''}><summary>also (${escapeHtml(other.shareText)})</summary>${routeBody(other, scope)}</details>`;
      })
      .join('');
    return `<div class="routes"><details class="route-how" data-how="${escapeHtml(key)}"${openHow.has(key) ? ' open' : ''}><summary><span class="how-title">${escapeHtml(heading)}</span><span class="how-sub"${title}>${escapeHtml(`${which}${seen}`)}</span></summary><div class="route-body">${routeBody(main, scope)}${also}</div></details></div>`;
  };

  /* ---------- the branch tree ---------- */

  const twisty = (key, expanded) =>
    `<button class="twisty" data-action="toggle" data-key="${escapeHtml(key)}" aria-expanded="${expanded}" title="${expanded ? 'Hide' : 'Show'} the next step">${expanded ? '▾' : '▸'}</button>`;

  const endChip = end => {
    if (end === 'win') return '<span class="dest good">win</span>';
    if (end === 'loss') return '<span class="dest bad">loss</span>';
    if (end === 'cut') return '<span class="dest quiet">too rare to follow</span>';
    if (end === 'open') return '<span class="dest quiet">still going</span>';
    return `<span class="dest quiet">${escapeHtml(end)}</span>`;
  };

  const END_WORDS = { win: 'win', loss: 'loss', cut: 'too rare', open: 'still going' };

  /** The pieces of a decider as html: plain text, and a link for every piece that names a line. */
  const partsHtml = decider => decider.parts.map(part => (part.line === undefined || part.line === null ? nowrap(part.text) : link(part.line, part.text))).join('');

  /** The sentence that says which plan line decides the next step (view model: edge.decider); pieces with a line jump there. */
  const deciderHtml = decider => {
    if (!decider || !decider.parts.length) return '';
    const title = decider.caseText ? ` title="${escapeHtml(decider.caseText)}"` : '';
    return `<span class="decider ${escapeHtml(decider.kind)}"${title}>next: ${partsHtml(decider)}</span>`;
  };

  /** "line 17 can't act (Paras is already in)", or without the line when the checker did not say which case matched. */
  const blockedWords = blocked => `${blocked.snapshotLine === null || blocked.snapshotLine === undefined ? '' : `${lineRef(blocked.line, blocked.snapshotLine)} `}can't act (${escapeHtml(blocked.why)})`;

  const destination = edge => {
    // "not followed by the tree" (what the tree leaves out; the report's numbers count those fights) is already the whole edge text
    if (!edge.next && edge.notFollowed) return '';
    if (!edge.next) {
      // "too rare to follow" and "still going at the horizon" are already the whole edge text: do not say it twice
      const word = END_WORDS[edge.end];
      if (word && edge.text.toLowerCase().includes(word)) return '';
      return `<span class="dest-line">${endChip(edge.end)}</span>`;
    }
    const next = edge.next;
    const decider = deciderHtml(edge.decider);
    if (next.goal && next.blocked) return `<span class="dest-line"><span class="dest blocked" title="A case matches here but cannot act">${blockedWords(next.blocked)}: ${nowrap(next.goalText || '')}</span>${decider}</span>`;
    if (next.goal && next.planned) return `<span class="dest-line"><span class="dest planned" title="A planned steer: the plan stops here on purpose and you play it by hand">planned steer: ${nowrap(next.goalText || '')}</span>${decider}</span>`;
    if (next.goal) return `<span class="dest-line"><span class="dest goal" title="No case matches this yet">unplanned steer: ${nowrap(next.goalText || '')}</span>${decider}</span>`;
    // a checker without "decidedBy" (v1 trees): link the case that acts at the next step instead
    const where = edge.decider || next.line === null ? '' : ` ${link(next.line, `line ${next.line + 1}`)}`;
    const loops = next.loops ? ` <span class="tag" title="The same cases act in turn, round after round: open it for the rounds and the ways out">loop: ${nowrap(next.loops.label)} ×${next.loops.rounds}</span>` : '';
    return `<span class="dest-line"><span class="dest case">step ${next.step}: ${escapeHtml(next.action)}${where}</span>${loops}${decider}</span>`;
  };

  /** What decided this outcome besides plain hits (the AI's pick, crits, flinches, the trainer's send-in). */
  const eventTags = edge =>
    edge.events && edge.events.length
      ? `<span class="events" title="What decided this outcome besides plain hits">${edge.events.map(event => `<span class="event">${escapeHtml(event)}</span>`).join('')}</span>`
      : '';

  const deathTags = edge =>
    edge.deaths
      .map(death => {
        const by = death.by ? ` (${escapeHtml(death.by)}${death.crit ? ', crit' : ''})` : '';
        return `<span class="tag ${death.sack ? '' : 'warn'}">${escapeHtml(death.mon)} faints${by}${death.sack ? ', planned' : ''}</span>`;
      })
      .join('');

  const hitsTitle = edge =>
    edge.hits.map(hit => `${hit.by} ${hit.move}${hit.low === null ? '' : ` ${hit.low === hit.high ? hit.low : `${hit.low}-${hit.high}`}`} on ${hit.target}${hit.crit ? ' (crit)' : ''}`).join('; ');

  const edgeHtml = edge => {
    const canOpen = edge.next && edge.next.expandable;
    const toggle = canOpen ? twisty(edge.next.key, edge.next.expanded) : '<span class="twisty-gap"></span>';
    const nested = edge.next && edge.next.expanded ? `<ul class="tree nested">${nodeHtml(edge.next)}</ul>` : '';
    const title = hitsTitle(edge);
    return `<li class="edge">
      <div class="edge-row">
        ${toggle}
        <span class="pct">${escapeHtml(edge.pText)}</span>
        <span class="edge-text"${title ? ` title="${escapeHtml(title)}"` : ''}>${nowrap(edge.text)}${edge.others ? ` <span class="muted">or ${edge.others} other outcome${edge.others === 1 ? '' : 's'} into the same loop</span>` : ''}</span>
        ${eventTags(edge)}
        ${deathTags(edge)}
        ${destination(edge)}
      </div>
      ${nested}
    </li>`;
  };

  const nodeHead = node => {
    const caseLink = node.line === null ? '' : ` ${link(node.line, `line ${node.line + 1}`)}`;
    let uncovered = '<span class="action quiet">no case</span>';
    if (node.blocked) uncovered = `<span class="action blocked" title="A case matches here but cannot act">${blockedWords(node.blocked)}</span>`;
    else if (node.decider && node.decider.deliberate) uncovered = `<span class="action" title="A planned steer: the plan stops here on purpose">${partsHtml(node.decider)}</span>`;
    const what = node.caseLine ? `<span class="action">${escapeHtml(node.action)}${caseLink}</span>` : uncovered;
    const first = node.first && node.first.who ? `<span class="first" title="${escapeHtml(node.first.why)}">${escapeHtml(node.first.who)} first</span>` : '';
    const ai = node.ai.length ? `<span class="ai-line">AI: ${node.ai.map(pick => `${escapeHtml(pick.move)} ${pick.percent}%`).join(', ')}</span>` : '';
    const lost = node.lostWarn ? `<span class="tag warn" title="The checker's odds bookkeeping lost track of this much probability at this step">odds lost ${escapeHtml(node.lostText)}</span>` : '';
    const happened = (node.events || []).map(event => `<span class="tag event" title="A last-turn event that some case here asks about, and that held">${escapeHtml(event)}</span>`).join('');
    const starts = node.starts > 1 ? `<span class="tag" title="The loop starts on this step from ${node.starts} situations; the HP is the likeliest one's">${node.starts} situations</span>` : '';
    return `<div class="node-head">
      <span class="step">step ${node.step} · turn ${node.turn}</span>
      <span class="pct">${escapeHtml(node.pText)}</span>${lost}${happened}${starts}
      <span class="matchup mono">${nowrap(node.me)} vs ${nowrap(node.foe)}</span>
      ${what}${first}${ai}
    </div>`;
  };

  /** "Dracozolt is out of Draco Meteor, Bolt Beak" */
  const ranOutText = list => {
    const names = [...new Set((list || []).map(entry => entry.name))];
    return names.map(name => `${name} is out of ${list.filter(entry => entry.name === name).map(entry => entry.move).join(', ')}`).join('; ');
  };

  /** One way out of a loop. It leads to one situation (that outcome's row, with when it happens above it), or opens into the several it covers. */
  const loopExitHtml = exit => {
    const dry = exit.ranOut.length ? ` <span class="tag">${escapeHtml(ranOutText(exit.ranOut))}</span>` : '';
    const when = `<span class="loop-when">${escapeHtml(exit.when)}</span>${dry}`;
    if (exit.single) return `<li class="loop-exit"><div class="loop-exit-head">${when}</div><ul class="tree edges">${exit.edges.map(edgeHtml).join('')}</ul></li>`;
    const more = exit.more ? `<li class="hint">and ${exit.more} rarer one${exit.more === 1 ? '' : 's'}</li>` : '';
    const nested = exit.expanded ? `<ul class="tree nested">${exit.edges.map(edgeHtml).join('')}${more}</ul>` : '';
    const goal = exit.next && exit.next.goal;
    const where = destination({ next: exit.next, end: exit.end, text: '', decider: exit.decider, notFollowed: exit.notFollowed });
    return `<li class="loop-exit edge">
      <div class="edge-row">
        ${twisty(exit.key, exit.expanded)}
        <span class="pct">${escapeHtml(exit.pText)}</span>
        <span class="edge-text">${when} <span class="muted">${exit.count} ${goal ? 'versions of this spot' : 'situations'}</span></span>
        ${exit.notFollowed ? '<span class="dest quiet">not followed by the tree</span>' : where}
      </div>
      ${nested}
    </li>`;
  };

  const roundRow = row =>
    `<tr><td>${row.round}</td><td class="nowrap">${escapeHtml(row.turns)}</td><td class="pct">${escapeHtml(row.pText)}</td><td>${row.hp.map(mon => `${nowrap(mon.name)} ${escapeHtml(mon.hp)}`).join(', ')}</td><td>${row.picks.map(pick => `${nowrap(pick.move)} ${pick.percent}%`).join(', ')}${row.ranOut.length ? ` <span class="tag">${escapeHtml(ranOutText(row.ranOut))}</span>` : ''}</td></tr>`;

  /** A loop, folded: the cycle and how often it runs, a table of its rounds behind an arrow, and the ways out of it. */
  const loopHtml = loop => {
    const rounds = loop.open
      ? `<table class="loop-rounds"><thead><tr><th>Round</th><th>Turns</th><th>Fights</th><th>HP as it starts (likeliest)</th><th>The foe uses</th></tr></thead><tbody>${loop.rows.map(roundRow).join('')}</tbody></table>`
      : '';
    return `<div class="loop"><div class="loop-head">${twisty(loop.key, loop.open)}<span class="loop-name">${nowrap(loop.label)} ×${loop.rounds}</span><span class="muted">turns ${escapeHtml(loop.turns)}</span></div>${rounds}<div class="loop-out">How it ends</div><ul class="tree edges">${loop.exits.map(loopExitHtml).join('')}</ul></div>`;
  };

  const nodeHtml = node => `<li class="node">${nodeHead(node)}${node.goal ? routeBlock(node.routes, `node:${node.key}`) : ''}${node.loop ? loopHtml(node.loop) : `<ul class="tree edges">${node.edges.map(edgeHtml).join('')}</ul>`}</li>`;

  const nextChip = part => {
    let label = part.label;
    let tone = 'quiet';
    if (part.kind === 'goal') {
      label = 'unplanned steer';
      tone = 'goal';
    } else if (part.kind === 'planned') {
      label = 'planned steer';
      tone = 'planned';
    } else if (part.kind === 'case') tone = 'case';
    else if (part.kind === 'win') tone = 'good';
    else if (part.kind === 'loss') tone = 'bad';
    else if (part.kind === 'cut') label = 'too rare';
    else if (part.kind === 'open') label = 'still going';
    const body = `<span class="pct">${escapeHtml(part.shareText)}</span> ${escapeHtml(label)}`;
    if (part.kind === 'case' && part.line !== null) return `<a class="next-chip ${tone}" data-action="reveal" data-line="${part.line}" tabindex="0" title="Go to line ${part.line + 1}">${body}</a>`;
    return `<span class="next-chip ${tone}">${body}</span>`;
  };

  const nextBlock = c => (c.next && c.next.length ? `<div class="next"><span class="next-label">What comes next</span>${c.next.map(nextChip).join('')}</div>` : '');

  /* ---------- sections ---------- */

  const sectionOpen = id => !closedSections.has(id);

  const caseCard = m => {
    if (m.cursorCase < 0) {
      const hint = m.cases.length ? 'Put the cursor on a case to see its numbers and where its branches lead.' : 'Nothing to show yet.';
      return `<section class="card"><h2>At the cursor</h2><p class="hint">${hint}</p></section>`;
    }
    const c = m.cases[m.cursorCase];
    const death = c.death ? `<span class="${c.deathValue > 0 ? 'bad' : 'good'}">death ${escapeHtml(c.death)}</span>` : '<span class="good">no death</span>';
    const ai = c.ai.length ? `<div class="ai">AI picks here: ${c.ai.map(move => escapeHtml(move.percent === null ? move.move : `${move.move} ${move.percent}%`)).join(', ')}</div>` : '';
    const places = m.branches.length
      ? `<h3>Where it acts · ${m.branches.length} place${m.branches.length === 1 ? '' : 's'}</h3><ul class="tree">${m.branches.map(nodeHtml).join('')}</ul>`
      : '';
    return `
      <section class="card current">
        <h2>At the cursor · line ${c.line + 1}</h2>
        <div class="case-text">${nowrap(c.text)}</div>
        <div class="facts"><span>reached in ${escapeHtml(c.usage)}</span>${death}</div>
        ${ai}
        ${nextBlock(c)}
        ${places}
      </section>`;
  };

  /**
   * A spot where a case matches but cannot act: which line, why, and the later case that fits it (with a button to move that case above, when that is safe).
   * Not an uncovered goal: the plan is not missing a case, one is in the wrong place.
   */
  const blockedCard = blocked => {
    if (!blocked) return '';
    const known = blocked.snapshotLine !== null && blocked.snapshotLine !== undefined;
    const head = known ? `${lineRef(blocked.line, blocked.snapshotLine, 'Line')} matches here but can't act: ${escapeHtml(blocked.why)}` : `A case matches here but can't act: ${escapeHtml(blocked.why)}`;
    let fits = '';
    if (blocked.fits) {
      const above = known ? ` above ${lineRef(blocked.line, blocked.snapshotLine)}` : '';
      let move = '';
      if (blocked.fits.canMove) {
        // cases for the same mons between the two would stop running if only the fitting case moved, so they go along
        const first = blocked.fits.moveFirst === undefined ? blocked.fits.line : blocked.fits.moveFirst;
        const together = first < blocked.fits.line;
        const what = together ? `lines ${first + 1} to ${blocked.fits.line + 1}` : `line ${blocked.fits.line + 1}`;
        const text = `Move ${what} above line ${blocked.line + 1}`;
        move = ` <button class="move-case" data-action="move-case" data-from="${blocked.fits.line}" data-to="${blocked.line}" title="${text} (one undo brings it back)">${text}</button>`;
        if (together) {
          const companions = first + 1 === blocked.fits.line ? `line ${first + 1} goes` : `lines ${first + 1} to ${blocked.fits.line} go`;
          move += ` <span class="muted">${companions} along: same mons</span>`;
        }
      }
      const whyNot = blocked.fits.whyNot ? ` <span class="muted">(no button: ${escapeHtml(blocked.fits.whyNot)})</span>` : '';
      fits = `<div class="blocked-fits">${lineRef(blocked.fits.line, blocked.fits.snapshotLine, 'Line')} fits this spot: move it${above}${move}${whyNot}</div>`;
    } else if (blocked.fromChecker && known) {
      fits = `<div class="blocked-fits muted">No later case fits this spot either: add one above ${lineRef(blocked.line, blocked.snapshotLine)}</div>`;
    }
    return `<div class="blocked"><div class="blocked-head">${head}</div>${fits}</div>`;
  };

  /** One goal of the steer lists: share, the situation, the card of a case that cannot act, the routes. */
  const steerItem = (item, top) => {
    const width = Math.max(4, Math.round((100 * item.shareValue) / top));
    // a send-in says so once (the send tag of the text report is the same word); the line to start from is its tooltip
    const shown = item.tagChips || (item.needsSend ? item.tags.filter(tag => tag !== 'send') : item.tags);
    const sends = item.needsSend && !item.blocked ? `<span class="tag" title="${escapeHtml(`Needs a send case: ${item.sendLine}`)}">needs a send-in</span>` : '';
    const tags = shown.map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join('') + sends;
    const after = item.afterDeath ? '<span class="tag warn">after a death</span>' : '';
    const versions = item.otherVersions ? `<span class="tag">+${item.otherVersions} more version${item.otherVersions === 1 ? '' : 's'}</span>` : '';
    const error = item.error ? `<span class="tag warn">${escapeHtml(item.error)}</span>` : '';
    // the AI's odds change with our HP: one line per band ("Crawdaunt 62-97: Close Combat 100%"), else the one line
    const pickText = picks => picks.map(pick => `${escapeHtml(pick.move)} ${pick.percent}%`).join(', ');
    const ai = item.aiByHp && item.aiByHp.length
      ? `<div class="party">AI picks by ${escapeHtml(item.sides && item.sides.mon ? item.sides.mon : 'our')} HP:</div>${item.aiByHp.map(band => `<div class="party ai-band">${escapeHtml(band.hp)}: ${pickText(band.picks)}</div>`).join('')}`
      : item.ai && item.ai.length ? `<div class="party">AI picks: ${pickText(item.ai)}</div>` : '';
    const aiMons = item.aiByMon && item.aiByMon.length && !ai
      ? item.aiByMon.map(entry => `<div class="party">${entry.mon ? `${escapeHtml(entry.mon)} picks` : 'AI picks'}: ${entry.picks.map(pick => escapeHtml(pick.percent === null ? pick.move : `${pick.move} ${pick.percent}%`)).join(', ')}</div>`).join('')
      : '';
    const bench = item.bench && item.bench.length ? `<div class="party">bench: ${item.bench.map(entry => `${escapeHtml(entry.name)} ${escapeHtml(entry.hp)}`).join(', ')}</div>` : '';
    const classes = `${item.overBar && !item.planned ? ' over-bar' : ''}${item.blocked ? ' is-blocked' : ''}${item.planned ? ' is-planned' : ''}`;
    // a planned steer carries the case to paste into the plan to cover that spot (the action after "->" is the player's)
    const paste = item.paste
      ? `<div class="paste"><span class="muted">paste:</span> <code class="mono">${nowrap(item.paste.trimEnd())}</code> <button data-action="copy" data-text="${escapeHtml(item.paste)}" title="Copy this line to paste it into the plan">Copy</button></div>`
      : '';
    return `<li class="steer-item${classes}">
          <div class="share"><span class="pct">${escapeHtml(item.share)}</span><span class="bar"><span style="width:${width}%"></span></span></div>
          <div class="what"><span class="situation">${nowrap(item.situation)}</span>${tags}${after}${versions}${error}<span class="turn">${escapeHtml(item.turn)}</span></div>
          ${paste}
          ${blockedCard(item.blocked)}
          ${routeBlock(item.routes, `goal:${item.situation}`, item.routeNote || '', item.routeCoverage || null, { sampled: Boolean(item.routesSampled) })}
          ${ai}${aiMons}${bench}
        </li>`;
  };

  const topShare = items => items.reduce((best, item) => Math.max(best, item.shareValue), 0) || 1;

  /** Unplanned steers: no case matches the situation, or the case that matches cannot act. The plan is missing something. */
  const unplannedSection = m => {
    if (!m.summary && !m.steer.length) return '';
    const items = m.steer.filter(item => !item.planned);
    const open = items.length;
    const share = m.summary && m.summary.unplanned ? ` <span class="muted">· ${escapeHtml(m.summary.unplanned)} of fights</span>` : '';
    const head = open
      ? `Unplanned steer <span class="count">${open} open situation${open === 1 ? '' : 's'}</span>${share}`
      : 'Unplanned steer <span class="count">nothing open</span>';
    const top = topShare(items);
    const rows = items.map(item => steerItem(item, top)).join('');
    const more = m.steerMore ? `<p class="hint">and ${m.steerMore} more (the checker lists the biggest eight)</p>` : '';
    const title = 'Situations no case matches, or where the case that matches cannot act';
    return `<details class="section" data-section="unplanned" ${sectionOpen('unplanned') ? 'open' : ''}><summary title="${title}">${head}</summary><div class="body"><ul class="steer-list">${rows}</ul>${more}</div></details>`;
  };

  /** Planned steers: the plan says `-> steer` on that line, so you play these spots by hand. By line, with the situations that steer there. */
  const plannedSection = m => {
    if (!m.plannedSteers || !m.plannedSteers.length) return '';
    const lines = m.plannedSteers.length;
    const share = m.summary && m.summary.planned ? ` <span class="muted">· ${escapeHtml(m.summary.planned)} of fights</span>` : '';
    const head = `Planned steer <span class="count">${lines} line${lines === 1 ? '' : 's'}</span>${share}`;
    const groups = m.plannedSteers
      .map(entry => {
        const where = entry.line === null ? `line ${entry.snapshotLine === null ? '?' : entry.snapshotLine}` : link(entry.line, `line ${entry.line + 1}`);
        const items = entry.items.map(position => m.steer[position]).filter(Boolean);
        const top = topShare(items);
        const rows = items.length ? `<ul class="steer-list">${items.map(item => steerItem(item, top)).join('')}</ul>` : '';
        return `<div class="planned-line"><span class="pct">${escapeHtml(entry.pText)}</span><span>${where}</span><span class="mono">${nowrap(entry.text)}</span></div>${rows}`;
      })
      .join('');
    return `<details class="section" data-section="planned" ${sectionOpen('planned') ? 'open' : ''}><summary title="The plan stops here on purpose: you play these situations by hand">${head}</summary><div class="body">${groups}</div></details>`;
  };

  /** How a death happens, in one line: the key events (what the dice did), what the mon took and landed. */
  const keyLineHtml = key => {
    if (!key || !key.text) return '';
    const parts = [];
    if (key.events) parts.push(`<span class="key-events">${nowrap(key.events)}</span>`);
    if (key.ledger) parts.push(`<span class="key-ledger">${nowrap(key.ledger)}</span>`);
    if (key.note) parts.push(`<span class="key-note">${escapeHtml(key.note)}</span>`);
    return `<div class="cause-key">${parts.join(' · ')}</div>`;
  };

  /** The replay of a death, one line per step with the plan line that decided it. The two likeliest deaths start open. */
  const traceBlock = (trace, position) => {
    const startsOpen = position < 2;
    const open = replayChoice.has(trace.cause) ? replayChoice.get(trace.cause) : startsOpen;
    const rows = trace.steps
      .map(step => `<div class="replay-step">${step.line === null ? '' : `${link(step.line, `line ${step.line + 1}`)} `}<span class="muted">step ${step.step}</span> ${nowrap(step.text)}</div>`);
    // the rounds of a stall are one row that opens, as in "How you get here"
    for (const fold of [...(trace.folds || [])].reverse()) {
      const key = `replay|${trace.cause}|loop|${fold.from}`;
      const inside = rows.slice(fold.from, fold.to).join('');
      rows.splice(fold.from, fold.to - fold.from, `<details class="replay-loop" data-also="${escapeHtml(key)}"${openAlso.has(key) ? ' open' : ''}><summary><b>${nowrap(fold.label)} ×${fold.rounds}</b> <span class="muted">steps ${trace.steps[fold.from].step}-${trace.steps[fold.to - 1].step}</span></summary>${inside}</details>`);
    }
    const lines = rows.join('');
    const count = trace.steps.length;
    return `${keyLineHtml(trace.key)}<details class="replay" data-replay="${escapeHtml(trace.cause)}" data-default-open="${startsOpen}"${open ? ' open' : ''}><summary>replay (${count} step${count === 1 ? '' : 's'})</summary>${lines}</details>`;
  };

  const deathsSection = m => {
    if (!m.deaths.length) return '';
    const top = m.deaths.reduce((best, entry) => Math.max(best, entry.value), 0) || 1;
    const bars = m.deaths
      .map(entry => {
        const width = Math.max(3, Math.round((100 * entry.value) / top));
        const klass = entry.planned ? 'planned' : 'death';
        return `<li><span>${escapeHtml(entry.mon)}${entry.planned ? ' <span class="muted">(planned)</span>' : ''}</span><span class="bar ${klass}"><span style="width:${width}%"></span></span><span class="pct num">${escapeHtml(entry.share)}</span></li>`;
      })
      .join('');
    const causes = m.causes
      .map((entry, position) => {
        const where = entry.line === null || entry.line === undefined ? '' : link(entry.line, `line ${entry.line + 1}`);
        const trace = entry.trace === null || entry.trace === undefined || !m.traces[entry.trace] ? '' : traceBlock(m.traces[entry.trace], position);
        return `<li class="cause"><span class="pct">${escapeHtml(entry.share)}</span><div class="cause-body"><span class="cause-text">${escapeHtml(entry.text)}${where}</span>${trace}${trace ? '' : routeBlock(entry.routes, `cause:${entry.text}`, '', null, { sampled: true, title: 'How it happens' })}</div></li>`;
      })
      .join('');
    const more = m.causesMore ? `<li class="cause-more"><span></span><span class="muted">${m.causesMore.count} more causes, ${escapeHtml(m.causesMore.share)} together</span></li>` : '';
    const causeBlock = causes ? `<h3>Most likely causes</h3><ul class="cause-list">${causes}${more}</ul>` : '';
    return `<details class="section" data-section="deaths" ${sectionOpen('deaths') ? 'open' : ''}><summary>Deaths <span class="count">${m.deaths.length} mon${m.deaths.length === 1 ? '' : 's'}</span></summary><div class="body"><ul class="death-list">${bars}</ul>${causeBlock}</div></details>`;
  };

  const fightSection = m => {
    if (!m.fightTree) return '';
    // next to the report's numbers (which count every fight) the tree says what it leaves out
    const tree = m.tree && m.tree.present ? m.tree : null;
    const leaves = tree && tree.cut ? `<p class="hint">The tree follows the branches of ${escapeHtml(String(m.bar * 100))}% of fights or more. ${escapeHtml(tree.cut.text)} is not followed by the tree; the numbers above count those fights.</p>` : '';
    const unaccounted = tree && tree.unaccounted ? `<p class="hint">The tree lost track of ${escapeHtml(tree.unaccounted)} of the probability (see the steps marked "odds lost"): its odds are not to be trusted above about 1%.</p>` : '';
    const took = tree && tree.seconds ? ` <span class="muted">${escapeHtml(tree.seconds)} s${tree.stale ? ', before your last edit' : ''}</span>` : '';
    return `<details class="section" data-section="fight" ${sectionOpen('fight') ? 'open' : ''}><summary>Fight tree <span class="muted">from the first turn</span>${took}</summary><div class="body">${leaves}${unaccounted}<ul class="tree">${nodeHtml(m.fightTree)}</ul></div></details>`;
  };

  /** How a case hangs in the plan: a helper's case, an "if" / "then" line under a case, or a plain case. */
  const casePrefix = entry => {
    if (entry.helper) return `<span class="muted">${escapeHtml(entry.helper)} · </span>`;
    if (entry.keyword) return `<span class="muted">${escapeHtml(entry.keyword)} </span>`;
    if (entry.thenLine !== null && entry.thenLine !== undefined) return '<span class="muted">then </span>';
    return '';
  };

  /** How often a case is reached; a case that never runs says which case matches first, as a link. */
  const usageCell = entry => {
    if (entry.shadowedBy) {
      const first = lineRef(entry.shadowedBy.line, entry.shadowedBy.snapshotLine);
      return `<span class="shadowed" title="A case above it matches whatever reaches it, so this one never runs: put the narrower case above it">never runs (${first} first)</span>`;
    }
    // a case that fits spots another case matched first (and could not act in): not "nothing reaches it"
    if (entry.caughtBy) {
      const first = lineRef(entry.caughtBy.line, entry.caughtBy.snapshotLine);
      return `<span class="caught" title="The spots this case fits are matched first by another case, which cannot act in them: put this case above it">caught by ${first} first (${escapeHtml(entry.caughtBy.pText)})</span>`;
    }
    // a `-> steer` case: the plan stops here on purpose, and how often
    if (entry.planned) return `<span class="planned-steer" title="A planned steer: the plan stops here on purpose and you play it by hand">planned steer${entry.planned.pText ? ` ${escapeHtml(entry.planned.pText)}` : ''}</span>`;
    if (!entry.blocked) return escapeHtml(entry.usage);
    const why = entry.blocked.why.map(item => `${item.why} (${item.pText})`).join(', ');
    return `${escapeHtml(entry.usage)} <span class="blocked-note" title="${escapeHtml(`matches but cannot act: ${why}`)}">can't act ${escapeHtml(entry.blocked.pText)}</span>`;
  };

  const casesSection = m => {
    if (!m.cases.length) return '';
    const rows = m.cases
      .map(entry => {
        const classes = ['case-row'];
        if (entry.current) classes.push('current');
        if (entry.unused) classes.push('unused');
        if (entry.line === null) classes.push('missing');
        const action = entry.line === null ? '' : `data-action="reveal" data-line="${entry.line}" tabindex="0"`;
        const line = entry.line === null ? '?' : entry.line + 1;
        return `<tr class="${classes.join(' ')}" ${action}><td class="num">${line}</td><td class="case">${casePrefix(entry)}${nowrap(entry.text)}</td><td class="num">${usageCell(entry)}</td><td class="num">${escapeHtml(entry.death || '')}</td></tr>`;
      })
      .join('');
    return `<details class="section" data-section="cases" ${sectionOpen('cases') ? 'open' : ''}><summary>Cases <span class="count">${m.cases.length}</span></summary><div class="body"><table><thead><tr><th>line</th><th>case</th><th>reached</th><th>death</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
  };

  /* ---------- the flowchart: one box per plan line and matchup, a click on a branch goes on from there ---------- */

  const FLOW_ENDS = { win: 'Win', loss: 'Loss', cut: 'Too rare to follow', open: 'Still going at the last turn' };

  const flowMatchup = box => {
    const side = mon => `<b>${nowrap(mon.name)}</b>${mon.hp && mon.hp !== 'full' ? ` <span class="muted nowrap">${escapeHtml(mon.hp)}</span>` : ''}`;
    return `${side(box.us)} <span class="muted">vs</span> ${side(box.them)}`;
  };

  /** What happened on the way into a box: who fainted, and what tells this branch from the others. */
  const flowReasons = branch => {
    const parts = (branch.deaths || []).map(death => `<span class="${death.sack ? 'muted' : 'flow-death'}">${escapeHtml(death.mon)} faints${death.always ? '' : ` in ${escapeHtml(death.pText)}`}${death.sack ? ' (planned)' : ''}</span>`);
    for (const mon of branch.foeFaints || []) parts.push(`<span>${escapeHtml(mon)} faints</span>`);
    for (const event of branch.events || []) parts.push(`<span>${escapeHtml(event)}</span>`);
    return parts.join('<span class="muted"> · </span>');
  };

  const flowLine = box => (box.line === null || box.line === undefined ? '' : ` ${link(box.line, `line ${box.line + 1}`)}`);

  /** What the plan does in a box, or why it stops there. */
  const flowAction = box => {
    if (box.kind === 'goal') return `<span class="flow-stop">${box.blocked ? `Can't act: ${escapeHtml(box.blocked)}` : 'Unplanned steer'}</span>`;
    if (box.kind === 'planned') return `<span class="flow-plan">Planned steer</span>${flowLine(box)}`;
    const condition = box.condition ? `<span class="muted">${nowrap(box.condition)}</span> ` : '';
    return `${condition}<span class="flow-do">${nowrap(box.action)}</span>${flowLine(box)}`;
  };

  const flowTurns = level => `turn${level.turns.includes('-') ? 's' : ''} ${escapeHtml(level.turns)}`;

  /** A box that was passed: one row, a click goes back to it. Under it, the branch that was taken. */
  const flowPassed = level => {
    const back = `class="flow-past" data-action="flow-back" data-depth="${level.depth}" role="button" tabindex="0" title="Back to this box"`;
    const row = level.kind === 'more'
      ? `<div ${back}><span class="flow-past-text">${level.count} rarer branches</span></div>`
      : `<div ${back}><span class="flow-turn">${flowTurns(level)}</span><span class="flow-past-text">${flowMatchup(level)}</span><span class="flow-past-do">${flowAction(level)}</span></div>`;
    const why = level.took.kind === 'more' ? '' : flowReasons(level.took);
    const others = level.others > 0 ? `<span class="muted">${level.others} other${level.others === 1 ? '' : 's'}</span>` : '';
    // the only way on needs no number
    const pct = level.others > 0 || level.took.p < 0.9995 ? `<span class="flow-pct">${escapeHtml(level.took.pText)}</span>` : '';
    return `${row}<div class="flow-taken">${pct}<span>${why}</span>${others}</div>`;
  };

  const flowCard = branch => {
    const open = branch.opens ? ` data-action="flow-go" data-key="${escapeHtml(branch.key)}" role="button" tabindex="0"` : '';
    const pct = `<div class="flow-pct">${escapeHtml(branch.pText)}</div>`;
    if (branch.kind === 'more') return `<div class="flow-card more"${open}>${pct}<div>${branch.count} rarer branches</div>${branch.withDeath ? '<div class="flow-death">some with a death</div>' : ''}</div>`;
    const why = flowReasons(branch);
    const reason = why ? `<div class="flow-why">${why}</div>` : '';
    if (FLOW_ENDS[branch.kind]) return `<div class="flow-card ${branch.kind}">${pct}${reason}<div class="flow-end">${FLOW_ENDS[branch.kind]}</div></div>`;
    return `<div class="flow-card ${branch.kind}"${open}>${pct}${reason}<div>${flowMatchup(branch)}</div><div>${flowAction(branch)}</div></div>`;
  };

  /** The lines from the open box to its branches, thicker for the likelier ones. (Attributes, no style: the page's CSP has no inline styles.) */
  const flowLines = branches => {
    const paths = branches.map((branch, position) => {
      const x = ((position + 0.5) * 100) / branches.length;
      return `<path class="${escapeHtml(branch.kind)}" d="M50 0 C50 14 ${x} 10 ${x} 24" stroke-width="${(1.5 + 4.5 * Math.sqrt(branch.p)).toFixed(1)}"/>`;
    });
    return `<svg class="flow-lines" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">${paths.join('')}</svg>`;
  };

  const flowHere = level => {
    const fan = level.branches.length ? `${flowLines(level.branches)}<div class="flow-fan n${level.branches.length}">${level.branches.map(flowCard).join('')}</div>` : '';
    if (level.kind === 'more') return `<div class="flow-here"><div class="flow-box">${level.count} rarer branches</div>${fan}</div>`;
    const rounds = level.rounds ? ` <span class="muted">×${level.rounds}</span>` : '';
    const ai = level.ai.length ? `<div class="muted">AI: ${level.ai.map(pick => `${nowrap(pick.move)} ${pick.percent}%`).join(', ')}</div>` : '';
    return `<div class="flow-here"><div class="flow-box"><div class="flow-top"><span>${flowTurns(level)}</span><span>${escapeHtml(level.pText)} of fights</span></div><div class="flow-who">${flowMatchup(level)}</div><div>${flowAction(level)}${rounds}</div>${ai}</div>${fan}</div>`;
  };

  const flowSection = m => {
    if (!m.flow || !m.flow.levels.length) return '';
    const { levels, path, goesOn } = m.flow;
    const last = levels[levels.length - 1];
    const back = path.length ? '' : ' disabled';
    const on = goesOn ? '' : ' disabled';
    const bar = `<div class="flow-bar"><button data-action="flow-back" data-depth="${Math.max(0, path.length - 1)}"${back}>Back</button><button data-action="flow-back" data-depth="0"${back}>Start over</button><button data-action="flow-likeliest"${on} title="Take the likeliest branch each time, as far as the plan goes">Follow the likeliest</button>${path.length ? '' : '<span class="muted">Click a branch to follow it</span>'}</div>`;
    return `<details class="section" data-section="flow" ${sectionOpen('flow') ? 'open' : ''}><summary>Flowchart</summary><div class="body">${bar}<div class="flow">${levels.slice(0, -1).map(flowPassed).join('')}${flowHere(last)}</div></div></details>`;
  };

  const footer = m => (m.notes.length ? `<div class="footer">${m.notes.map(escapeHtml).join('<br>')}</div>` : '');

  const render = () => {
    if (!model) {
      app.innerHTML = '<div class="empty">Open a .line file to see what the checker says about it.</div>';
      return;
    }
    // "At the cursor" card (caseCard) removed: not useful (2026-11-27)
    app.innerHTML = [header(model), problems(model), summary(model), treeStatusBlock(model), unplannedSection(model), plannedSection(model), deathsSection(model), fightSection(model), casesSection(model), flowSection(model), footer(model)].join('');
  };

  /** Set by a click in the flowchart: the next drawing brings the open box into view (and, from the keyboard, puts the focus on its first branch). */
  let flowMoved = null;

  const flowClick = (target, keyboard) => {
    if (!model || !model.flow) return;
    const { path } = model.flow;
    const { action, depth, key } = target.dataset;
    flowMoved = { keyboard };
    if (action === 'flow-go') vscode.postMessage({ type: 'flow', path: [...path, key] });
    else if (action === 'flow-back') vscode.postMessage({ type: 'flow', path: path.slice(0, Number(depth)) });
    else vscode.postMessage({ type: 'flow', path, likeliest: true });
  };

  const showFlowMove = () => {
    if (!flowMoved) return;
    const { keyboard } = flowMoved;
    flowMoved = null;
    const here = app.querySelector ? app.querySelector('.flow-here') : null;
    if (!here) return;
    here.scrollIntoView({ block: 'nearest' });
    const next = keyboard ? here.querySelector('[data-action="flow-go"]') || app.querySelector('.flow-bar button:not([disabled])') : null;
    if (next) next.focus({ preventScroll: true });
  };

  app.addEventListener('click', event => {
    const target = event.target.closest('[data-action]');
    if (!target || target.disabled) return;
    const action = target.dataset.action;
    if (action.startsWith('flow-')) flowClick(target, event.detail === 0);
    else if (action === 'reveal') vscode.postMessage({ type: 'reveal', line: Number(target.dataset.line) });
    else if (action === 'move-case') vscode.postMessage({ type: 'moveCase', from: Number(target.dataset.from), to: Number(target.dataset.to) });
    else if (action === 'toggle') vscode.postMessage({ type: 'toggle', key: target.dataset.key });
    else if (action === 'build-tree') vscode.postMessage({ type: 'buildTree' });
    else if (action === 'copy') vscode.postMessage({ type: 'copy', text: target.dataset.text });
    else if (action === 'check') vscode.postMessage({ type: 'check', final: false });
    else if (action === 'check-final') vscode.postMessage({ type: 'check', final: true });
  });

  app.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target.closest('[data-action="reveal"], [role="button"]');
    if (!target) return;
    event.preventDefault();
    if (target.dataset.action.startsWith('flow-')) {
      flowClick(target, true);
      return;
    }
    vscode.postMessage({ type: 'reveal', line: Number(target.dataset.line) });
  });

  app.addEventListener(
    'toggle',
    event => {
      const dataset = event.target.dataset;
      if (!dataset) return;
      if (dataset.how !== undefined) {
        if (event.target.open) openHow.add(dataset.how);
        else openHow.delete(dataset.how);
        persist();
        return;
      }
      if (dataset.also !== undefined) {
        if (event.target.open) openAlso.add(dataset.also);
        else openAlso.delete(dataset.also);
        persist();
        return;
      }
      if (dataset.replay !== undefined) {
        // only a choice that differs from the default is worth remembering
        if (event.target.open === (dataset.defaultOpen === 'true')) replayChoice.delete(dataset.replay);
        else replayChoice.set(dataset.replay, event.target.open);
        persist();
        return;
      }
      if (!dataset.section) return;
      if (event.target.open) closedSections.delete(dataset.section);
      else closedSections.add(dataset.section);
      persist();
    },
    true
  );

  window.addEventListener('message', event => {
    if (event.data && event.data.type === 'model') {
      model = event.data.model;
      render();
      showFlowMove();
    }
  });

  // the time the tree has been building counts up (the panel is not redrawn for it)
  if (typeof setInterval === 'function' && document.querySelectorAll) {
    setInterval(() => {
      for (const element of document.querySelectorAll('.elapsed')) element.textContent = elapsedText(Date.now() - Number(element.dataset.since));
    }, 1000);
  }

  render();
  vscode.postMessage({ type: 'ready' });
})();
