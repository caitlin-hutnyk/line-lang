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
  let model = null;

  const persist = () => vscode.setState({ closed: [...closedSections], alsoOpen: [...openAlso].slice(-60), howOpen: [...openHow].slice(-60) });

  const escapeHtml = value =>
    String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

  /** Escaped text in which tokens with a hyphen ("->", "1-42", "Raticate-Alola") never break across lines. */
  const nowrap = value => escapeHtml(value).replace(/\S*-\S*/g, token => `<span class="nowrap">${token}</span>`);

  const toneForDeath = value => {
    if (!value) return 'good';
    return value < 0.01 ? 'warn' : 'bad';
  };

  /** The fights the plan wins or hands to you on purpose: over 99% is green, over 90% yellow. */
  const toneForWin = value => (value >= 0.99 ? 'good' : value >= 0.9 ? 'warn' : 'bad');

  const chip = (label, value, tone, sub = '', title = '') =>
    `<div class="chip ${tone}"${title ? ` title="${escapeHtml(title)}"` : ''}><span class="chip-label">${escapeHtml(label)}</span><span class="chip-value">${escapeHtml(value)}</span>${sub ? `<span class="chip-sub">${escapeHtml(sub)}</span>` : ''}</div>`;

  const clock = milliseconds => (milliseconds ? new Date(milliseconds).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');

  /** A link that jumps to a document line. "line 14" never breaks between the word and the number. */
  const link = (line, text) => `<a data-action="reveal" data-line="${line}" tabindex="0">${escapeHtml(text.replace(/^([Ll]ine) (\d+)$/, '$1\u00a0$2'))}</a>`;
  /** "line 17" as a link when the line is in the document, as plain text when the checker named one that is gone. */
  const lineRef = (line, snapshotLine, word = 'line') => (line === null || line === undefined ? escapeHtml(`${word} ${snapshotLine}`) : link(line, `${word} ${line + 1}`));

  const statusLine = m => {
    if (m.status === 'running') {
      const what = m.waiting ? 'waiting for another check to finish' : 'checking...';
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
    if (ordered.length > MAX_PROBLEMS_SHOWN) items.push(`<li class="muted">+ ${ordered.length - MAX_PROBLEMS_SHOWN} more in the Problems panel</li>`);
    return `<div class="problems${tone}" role="alert"><ul>${items.join('')}</ul></div>`;
  };

  const summary = m => {
    if (!m.summary) return '';
    const s = m.summary;
    // the sampled engine says how far off its death number can be ("± 1.6%")
    const error = s.deathError ? `± ${s.deathError}` : '';
    const chips = [
      chip('Unplanned death', s.unplannedDeath, toneForDeath(s.unplannedDeathValue), error, m.sampled ? 'Estimated from sampled fights: the number after ± is how far off it can be, and Final narrows it' : s.note),
      chip('Win', s.win, toneForWin(s.winValue + (s.plannedValue || 0)))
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
    // an exact report that leaves a big share of the fights out (every branch under the cut) is not a count of them
    const leavesOut =
      !m.sampled && s.tooRareValue >= 0.1
        ? `<div class="problems warning" role="alert">These numbers leave out ${escapeHtml(s.tooRare)} of the fights, in branches too rare to follow. <code>--sample</code> counts every fight.</div>`
        : '';
    const unaccounted =
      s.unaccountedValue > 0.01
        ? `<div class="problems warning" role="alert">The checker lost track of ${escapeHtml(s.unaccounted)} of the fights: do not trust these numbers.</div>`
        : '';
    // a gauntlet: one chip per fight, the share of all fights that won it (the summary above is the whole gauntlet; Win is the last fight won)
    const fights = m.gauntlet
      ? `<div class="chips gauntlet">${m.gauntlet.map((fight, index) => chip(`${index + 1}. ${fight.trainer}`, fight.won, fight.wonValue >= 0.999 ? 'good' : 'quiet', 'won', 'The share of all sampled runs of the gauntlet that won this fight')).join('')}</div>`
      : '';
    return `<div class="chips">${chips.join('')}</div>${fights}${leavesOut}${unaccounted}`;
  };

  /** "1 min 23 s": how long the tree has been building. */
  const elapsedText = milliseconds => {
    const seconds = Math.max(0, Math.round(milliseconds / 1000));
    return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  };

  /**
   * What the branch tree is doing next to the report: the numbers above are complete without it, and the rest fills in
   * when it lands, by themselves (a tree of an older text stays until then). Only a tree that failed has a button.
   */
  const treeStatusBlock = m => {
    const tree = m.tree;
    if (!tree) return '';
    const note = tree.note ? ` <span class="muted">${escapeHtml(tree.note)}</span>` : '';
    const old = tree.present && tree.stale ? 'Ways in and overview are from the last one.' : '';
    if (tree.status === 'waiting') return `<div class="tree-status"><span class="spinner"></span><span>Branch tree next. ${old}</span></div>`;
    if (tree.status === 'running') {
      const since = tree.startedAt ? ` <span class="elapsed" data-since="${escapeHtml(String(tree.startedAt))}">${escapeHtml(elapsedText(Date.now() - tree.startedAt))}</span>` : '';
      return `<div class="tree-status"><span class="spinner"></span><span>Building the branch tree${since}. ${old}</span></div>`;
    }
    if (tree.status === 'onsave') return `<div class="tree-status muted">Save to build the branch tree. ${old}</div>`;
    if (tree.status === 'failed') return `<div class="tree-status failed">The branch tree failed:${note} <button data-action="build-tree" title="Try the branch tree again">Try again</button></div>`;
    if (tree.present && tree.stale) {
      const when = tree.finishedAt ? ` of ${clock(tree.finishedAt)}` : '';
      return `<div class="tree-status muted">Ways in and overview are from the branch tree${when}, before your last edit.</div>`;
    }
    if (tree.present && tree.unaccounted) return `<div class="tree-status">The branch tree lost track of ${escapeHtml(tree.unaccounted)} of the fights: do not trust the ways in above about 1%.</div>`;
    if (tree.present) return '';
    if (tree.note) return `<div class="tree-status muted" title="${escapeHtml(tree.note)}">No branch tree: ${escapeHtml(tree.note.split('; ')[0])}</div>`;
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

  /** A row of a turn: who on the left, what it did on the right. */
  const turnRow = row => {
    const cells = (who, what, tone = '') => `<div class="way-row${tone}"><span class="way-who">${nowrap(who)}</span><span class="way-what">${what}</span></div>`;
    const soft = text => `<span class="way-soft">${nowrap(text)}</span>`;
    if (row.kind === 'move') {
      const what = [`<b>${nowrap(row.move)}</b>`];
      if (row.failure) what.push(`<span class="way-failed">${escapeHtml(row.failure)}</span>`);
      if (row.damage) what.push(nowrap(row.damage));
      if (row.crit) what.push('<span class="way-crit">crit</span>');
      if (row.changes) what.push(soft(row.changes));
      if (row.odds) what.push(`<span class="way-soft" title="How likely the AI picks this move, and what else it could pick">(${nowrap(row.odds.replace('; ', ', else '))})</span>`);
      return cells(row.who, what.join(' '));
    }
    if (row.kind === 'switch') return cells('You', `${row.sent ? 'send' : 'switch to'} <b>${nowrap(row.who)}</b>`);
    if (row.kind === 'faint') return cells(row.who, `faints${row.next ? ` <span class="way-next">→ <b>${nowrap(row.next)}</b></span>` : ''}`, row.ours ? ' way-lost' : ' way-won');
    if (row.kind === 'asides') return cells('', row.notes.map(note => `<span class="way-soft way-note">${escapeHtml(`${note.who} ${note.text}`.trim())}</span>`).join('<span class="way-soft"> · </span>'));
    return row.who ? cells(row.who, nowrap(row.text)) : `<div class="way-row"><span class="way-what way-wide">${nowrap(row.text)}</span></div>`;
  };

  /** Under this chance a turn is an unlucky one, and its number stands out. */
  const UNLIKELY = 0.1;

  /**
   * One turn of a way in: the turn number in a gutter, "Us vs Them" with their HP when it is not full and their states, on the right how likely
   * this outcome is (when it is not nearly certain) and the plan line that acted, and under it a row for each thing a mon did, in order.
   */
  const turnBlock = (turn, previous) => {
    const chance = turn.chanceText
      ? `<span class="way-chance${turn.chance < UNLIKELY ? ' is-unlikely' : ''}" title="How likely this outcome is at this point of the fight, given how the turn starts">${escapeHtml(turn.chanceText)}</span>`
      : '';
    // a double battle's turn has no rows: its events, as the checker words them
    const body = turn.rows
      ? turn.rows.map(turnRow).join('')
      : turn.events.map(event => `<div>${event.parts.map(part => `<span${part.tone === 'faint' ? ' class="way-faint"' : ''}>${nowrap(part.text)}</span>`).join('')}</div>`).join('');
    // the send-in after a faint is the same game turn as the step before it: no second number, the block hangs under that turn
    const goesOn = Boolean(previous) && previous.turn === turn.turn;
    return `<li class="way-turn${goesOn ? ' way-more' : ''}"><span class="way-no">${goesOn ? '' : escapeHtml(String(turn.turn))}</span><div class="way-head"><span class="way-matchup">${sideHtml(turn.us)} <span class="muted">vs</span> ${sideHtml(turn.them)}</span><span class="way-side">${chance}${turnLine(turn)}</span></div>${body ? `<div class="way-body">${body}</div>` : ''}</li>`;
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

  /** Which way a drawer tells, as its tooltip. */
  const routeTitle = (routes, sampled) => {
    if (!routes || !routes.length) return '';
    const [main, ...others] = routes;
    if (sampled) return `One sampled fight${others.length || main.shareText !== '100.0%' ? `, the most common way (${main.shareText} of them)` : ''}.`;
    return `${others.length ? `The likeliest way, ${main.shareText} of the ways in.` : 'The only way in.'}${main.pathShareText ? ` This exact sequence is ${main.pathShareText}: the others differ in the AI's picks and the rolls.` : ''}`;
  };

  /**
   * A drawer that tells how the fight gets somewhere: closed until a click (and open across refreshes of the panel), the likeliest way in,
   * turn by turn, and, collapsed, up to two more ("another way, 5%"). `scope` keys the open ones, `head` is the html of its row.
   */
  const routeDrawer = (routes, scope, head, title) => {
    if (!routes || !routes.length) return '';
    const [main, ...others] = routes;
    const key = `${scope}|how`;
    const also = others
      .map(other => {
        const alsoKey = `${scope}|${other.summary}`;
        return `<details class="route-also" data-also="${escapeHtml(alsoKey)}"${openAlso.has(alsoKey) ? ' open' : ''}><summary>another way, ${escapeHtml(other.shareText)}</summary>${routeBody(other, scope)}</details>`;
      })
      .join('');
    return `<details class="route-how" data-how="${escapeHtml(key)}"${openHow.has(key) ? ' open' : ''}><summary title="${escapeHtml(title)}">${head}</summary><div class="route-body">${routeBody(main, scope)}${also}</div></details>`;
  };

  /** "How you get here" under an open situation. One the tree does not reach says so instead. */
  const routeBlock = (routes, scope, note = '', coverage = null, sampled = false) => {
    if (!routes || !routes.length) return note ? `<div class="routes"><div class="route-note muted">${escapeHtml(note)}</div></div>` : '';
    const seen = coverage ? ` The tree follows ${coverage.seen} of fights here (the report counts ${coverage.counts}).` : '';
    const which = sampled ? 'a sampled fight' : routes.length > 1 ? `likeliest way, ${routes[0].shareText}` : '';
    const head = `<span class="how-title">How you get here</span>${which ? `<span class="turn">${escapeHtml(which)}</span>` : ''}`;
    return `<div class="routes">${routeDrawer(routes, scope, head, `${routeTitle(routes, sampled)}${seen}`)}</div>`;
  };

  /* ---------- the overview: the plan as the fight goes, a block per enemy ---------- */

  /** What the plan does, a link to its line that looks like text. */
  const overviewDo = (entry, tag = 'b') =>
    entry.line === null || entry.line === undefined ? `<${tag}>${nowrap(entry.text)}</${tag}>` : `<a class="ov-do" data-action="reveal" data-line="${entry.line}" tabindex="0" title="line ${entry.line + 1}">${nowrap(entry.text)}</a>`;

  const overviewPiece = (entry, position) => {
    const before = position === 0 ? '' : entry.kind === 'in' ? ' <span class="muted">→</span> ' : ', ';
    // how long it goes on, and what it waits for: "×8 until Blizzard runs out", "10 turns until Focus Blast runs out"
    const count = entry.turns ? ` <span class="ov-turns" title="How many turns this mostly takes">${entry.swap ? `${escapeHtml(entry.turns)} turns` : `×${escapeHtml(entry.turns)}`}</span>` : '';
    const long = `${count}${entry.until ? ` <span class="ov-until">${escapeHtml(entry.until)}</span>` : ''}`;
    if (entry.swap) return `${before}<b>${overviewDo(entry, 'span')}</b>${long}`;
    if (entry.kind === 'mon') return `${before}<b>${nowrap(entry.text)}</b>`;
    if (entry.kind === 'faint') return `${before}<span class="ov-death">${nowrap(entry.text)}</span>`;
    const again = entry.again ? ' <span class="muted">(repeat)</span>' : '';
    return `${before}${entry.kind === 'in' ? `<b>${overviewDo(entry, 'span')}</b>` : overviewDo(entry, 'span')}${again}${long}`;
  };

  /** One thing that can go differently: how often, what, why, and what the plan does then. */
  const overviewLine = line => {
    const why = line.why ? ` <span class="muted">(${escapeHtml(line.why)})</span>` : '';
    const planned = line.sack ? ' <span class="muted">(planned)</span>' : '';
    const text = line.kind === 'death' && !line.sack ? `<span class="ov-death">${nowrap(line.text)}</span>` : nowrap(line.text);
    const then = !line.then || !line.then.text ? '' : line.then.kind === 'open' ? `: <span class="ov-open">${escapeHtml(line.then.text)}</span>` : `: ${overviewDo(line.then, 'span')}`;
    return `<li><span class="ov-pct">${escapeHtml(line.pText)}</span><span>${text}${planned}${why}${then}</span></li>`;
  };

  /** A turn of a double battle: the board most fights are on, a row per mon of ours, and under it what can be different. */
  const overviewTurn = turn => {
    const boards = turn.main.map(board => {
      const target = board.line === null || board.line === undefined ? '' : ` data-action="reveal" data-line="${board.line}" tabindex="0" title="line ${board.line + 1}"`;
      const mons = board.mons
        .map(mon => `<div class="ov-mon"><b>${nowrap(mon.name)}</b><span>${mon.action ? (target ? `<a class="ov-do"${target}>${nowrap(mon.action)}</a>` : nowrap(mon.action)) : ''}</span></div>`)
        .join('');
      const open = board.text ? `<div>${board.kind === 'open' ? `<span class="ov-open">${escapeHtml(board.text)}</span>` : overviewDo(board, 'span')}</div>` : '';
      return `<div class="ov-board"><div class="ov-vs">vs ${escapeHtml(board.foes)}${board.pText ? ` <span class="ov-share" title="The share of fights that are on this board">${escapeHtml(board.pText)}</span>` : ''}</div>${mons}${open}</div>`;
    });
    const more = turn.more ? `<li><span class="ov-pct"></span><span class="muted">+ ${turn.more} rarer board${turn.more === 1 ? '' : 's'}</span></li>` : '';
    const lines = turn.lines.length || more ? `<ul class="ov-lines">${turn.lines.map(overviewLine).join('')}${more}</ul>` : '';
    const tail = turn.main.length || !turn.pText ? '' : `<div class="hint">${escapeHtml(turn.pText)} of fights get here</div>`;
    const number = turn.to === null ? `Turn ${turn.from}+` : turn.to > turn.from ? `Turns ${turn.from}-${turn.to}` : `Turn ${turn.from}`;
    const stall = turn.main.length > 1 ? '<div class="hint">in turn, over and over:</div>' : '';
    return `${turn.fight ? `<div class="ov-fight">${escapeHtml(turn.fight)}</div>` : ''}<div class="ov-block ov-turn"><div class="ov-foe">${nowrap(number)}</div><div>${stall}${boards.join('')}${tail}${lines}</div></div>`;
  };

  const overviewSection = m => {
    const turns = (m.overview && m.overview.turns) || [];
    if (!m.overview || !(m.overview.blocks.length || turns.length)) return '';
    const blocks = m.overview.blocks
      .map(block => {
        const share = block.pText ? ` <span class="muted" title="The share of fights that get to this enemy">${escapeHtml(block.pText)}</span>` : '';
        const rules = block.rules.map(rule => `<li><span class="ov-pct"></span><span>${overviewDo(rule, 'span')} ${nowrap(rule.when)}</span></li>`);
        const lines = [...rules, ...block.lines.map(overviewLine)];
        return `<div class="ov-block"><div class="ov-foe">${nowrap(block.foe)}${share}</div><div><div>${block.pieces.map(overviewPiece).join('')}</div>${lines.length ? `<ul class="ov-lines">${lines.join('')}</ul>` : ''}</div></div>`;
      })
      .join('') + turns.map(overviewTurn).join('');
    const rare = m.overview.rare ? `<p class="hint">+ ${m.overview.rare} rarer case${m.overview.rare === 1 ? '' : 's'}</p>` : '';
    const others = m.overview.orders.map(other => `<li><span class="ov-pct">${escapeHtml(other.pText)}</span><span>${other.foes.map(nowrap).join(' → ')}</span></li>`).join('');
    const order = m.overview.orderText ? `<div class="ov-order"><span class="hint">Enemies in their most common order, ${escapeHtml(m.overview.orderText)} of fights.${others ? ' Otherwise:' : ''}</span>${others ? `<ul class="ov-lines">${others}</ul>` : ''}</div>` : '';
    const partly = m.overview.followedText ? `<p class="hint">This fight branches a lot: only ${escapeHtml(m.overview.followedText)} of fights are drawn to their end, so the later turns show less than there is. Deaths above has the full numbers.</p>` : '';
    const old = m.tree && m.tree.stale ? ' <span class="muted">before your last edit</span>' : '';
    return `<details class="section" data-section="overview" ${sectionOpen('overview') ? 'open' : ''}><summary title="${turns.length ? 'What the plan normally does on each turn, and what can go differently' : 'What the plan normally does against each enemy, in the order they come in, and what can go differently'}">Overview${old}</summary><div class="body">${partly}${order}${blocks}${rare}</div></details>`;
  };

  /* ---------- sections ---------- */

  const sectionOpen = id => !closedSections.has(id);

  /**
   * A spot where a case matches but cannot act: which line, why, and the later case that fits it (with a button to move that case above, when that is safe).
   * Not an uncovered goal: the plan is not missing a case, one is in the wrong place.
   */
  const blockedCard = blocked => {
    if (!blocked) return '';
    const known = blocked.snapshotLine !== null && blocked.snapshotLine !== undefined;
    const head = known ? `${lineRef(blocked.line, blocked.snapshotLine, 'Line')} matches but can't act: ${escapeHtml(blocked.why)}` : `A case matches but can't act: ${escapeHtml(blocked.why)}`;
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
      // moving it as it is would break another case: say that it fits, not to move it
      fits = blocked.fits.whyNot
        ? `<div class="blocked-fits" title="${escapeHtml(`Not safe to move${known ? ' up' : ''}: ${blocked.fits.whyNot}`)}">${lineRef(blocked.fits.line, blocked.fits.snapshotLine, 'Line')} fits this spot, but comes too late</div>`
        : `<div class="blocked-fits">${lineRef(blocked.fits.line, blocked.fits.snapshotLine, 'Line')} fits this spot: move it${above}${move}</div>`;
    } else if (blocked.fromChecker && known) {
      fits = `<div class="blocked-fits muted">No later case fits: add one above ${lineRef(blocked.line, blocked.snapshotLine)}</div>`;
    }
    return `<div class="blocked"><div class="blocked-head">${head}</div>${fits}</div>`;
  };

  /** One goal of the steer lists: share, the situation, the card of a case that cannot act, the routes. */
  const steerItem = item => {
    // one chip per mon with everything about it; "X fainted vs Y" already says that it is a send-in after a death
    const fainted = / fainted\b/.test(item.situation);
    const states = item.states
      .map(state => `<span class="tag"${state.title ? ` title="${escapeHtml(state.title)}"` : ''}>${state.who ? `<b>${escapeHtml(state.who)}</b> ` : ''}${state.parts.map(part => `<span class="nowrap">${escapeHtml(part)}</span>`).join(', ')}</span>`)
      .join('');
    const sendTitle = item.needsSend && !item.blocked ? ` title="${escapeHtml(`Needs a send case: ${item.sendLine}`)}"` : '';
    const sends = sendTitle && !fainted ? `<span class="tag"${sendTitle}>needs a send-in</span>` : '';
    const after = item.afterDeath && !fainted ? '<span class="tag">after a death</span>' : '';
    const versions = item.otherVersions
      ? `<span class="tag-more" title="The same spot with other stat stages or effects, counted in this row">+${item.otherVersions} variant${item.otherVersions === 1 ? '' : 's'}</span>`
      : '';
    const error = item.error ? `<span class="tag warn">${escapeHtml(item.error)}</span>` : '';
    // the AI's odds change with our HP: one line per band ("Crawdaunt 62-97: Close Combat 100%"), else the one line
    const pickText = picks => picks.filter(pick => pick.percent > 0).map(pick => `${escapeHtml(pick.move)} ${pick.percent}%`).join(', ');
    const ai = item.aiByHp && item.aiByHp.length
      ? `<div class="party">AI picks by ${escapeHtml(item.sides && item.sides.mon ? item.sides.mon : 'our')} HP:</div>${item.aiByHp.map(band => `<div class="party ai-band">${escapeHtml(band.hp)}: ${pickText(band.picks)}</div>`).join('')}`
      : item.ai && item.ai.length ? `<div class="party">AI picks: ${pickText(item.ai)}</div>` : '';
    const aiMons = item.aiByMon && item.aiByMon.length && !ai
      ? item.aiByMon.map(entry => `<div class="party">${entry.mon ? `${escapeHtml(entry.mon)} picks` : 'AI picks'}: ${entry.picks.map(pick => escapeHtml(pick.percent === null ? pick.move : `${pick.move} ${pick.percent}%`)).join(', ')}</div>`).join('')
      : '';
    const bench = item.bench && item.bench.length ? `<div class="party">bench: ${item.bench.map(entry => `${escapeHtml(entry.name)} ${escapeHtml(entry.hp)}`).join(', ')}</div>` : '';
    const chips = `${states}${sends}${after}${error}${versions}`;
    const classes = `${item.overBar && !item.planned ? ' over-bar' : ''}${item.blocked ? ' is-blocked' : ''}${item.planned ? ' is-planned' : ''}`;
    // a planned steer carries the case to paste into the plan to cover that spot (the action after "->" is the player's)
    const paste = item.paste
      ? `<div class="paste"><span class="muted">paste:</span> <code class="mono">${nowrap(item.paste.trimEnd())}</code> <button data-action="copy" data-text="${escapeHtml(item.paste)}" title="Copy this line to paste it into the plan">Copy</button></div>`
      : '';
    return `<li class="steer-item${classes}">
          <span class="pct">${escapeHtml(item.share)}</span>
          <div class="what"><span class="situation"${fainted ? sendTitle : ''}>${nowrap(item.situation)}</span><span class="turn">${escapeHtml(item.turn)}</span>${chips ? `<div class="tags">${chips}</div>` : ''}</div>
          ${paste}
          ${blockedCard(item.blocked)}
          ${ai}${aiMons}${bench}
          ${routeBlock(item.routes, `goal:${item.situation}`, item.routeNote || '', item.routeCoverage || null, Boolean(item.routesSampled))}
        </li>`;
  };

  /** Open situations rarer than this are folded away until you ask for them. */
  const RARE_CASE = 0.001;

  /** Unplanned steers: no case matches the situation, or the case that matches cannot act. The plan is missing something. */
  const unplannedSection = m => {
    if (!m.summary && !m.steer.length) return '';
    const items = m.steer.filter(item => !item.planned);
    const open = items.length;
    const head = open
      ? `Unplanned steer <span class="count">${open} open situation${open === 1 ? '' : 's'}</span>`
      : 'Unplanned steer <span class="count">nothing open</span>';
    const list = some => (some.length ? `<ul class="steer-list">${some.map(item => steerItem(item)).join('')}</ul>` : '');
    const rare = items.filter(item => item.shareValue < RARE_CASE);
    const key = `rare:${m.fileName}`;
    // the checker lists the biggest ones only, and says how many more there are
    const more = m.steerMore ? `<p class="hint" title="The checker lists the biggest ones only">+ ${m.steerMore} more not listed</p>` : '';
    const fold = rare.length
      ? `<details class="rare" data-how="${escapeHtml(key)}"${openHow.has(key) ? ' open' : ''}><summary>${rare.length} case${rare.length === 1 ? '' : 's'} under 0.1%</summary>${list(rare)}${more}</details>`
      : more;
    const title = 'Situations no case matches, or where the case that matches cannot act';
    return `<details class="section" data-section="unplanned" ${sectionOpen('unplanned') ? 'open' : ''}><summary title="${title}">${head}</summary><div class="body">${list(items.filter(item => !rare.includes(item)))}${fold}</div></details>`;
  };

  /** Planned steers: the plan says `-> steer` on that line, so you play these spots by hand. By line, with the situations that steer there. */
  const plannedSection = m => {
    if (!m.plannedSteers || !m.plannedSteers.length) return '';
    const lines = m.plannedSteers.length;
    const head = `Planned steer <span class="count">${lines} line${lines === 1 ? '' : 's'}</span>`;
    const groups = m.plannedSteers
      .map(entry => {
        const where = entry.line === null ? `line ${entry.snapshotLine === null ? '?' : entry.snapshotLine}` : link(entry.line, `line ${entry.line + 1}`);
        const items = entry.items.map(position => m.steer[position]).filter(Boolean);
        const rows = items.length ? `<ul class="steer-list">${items.map(item => steerItem(item)).join('')}</ul>` : '';
        return `<div class="planned-line"><span class="pct">${escapeHtml(entry.pText)}</span><span>${where}</span><span class="mono">${nowrap(entry.text)}</span></div>${rows}`;
      })
      .join('');
    return `<details class="section" data-section="planned" ${sectionOpen('planned') ? 'open' : ''}><summary title="The plan stops here on purpose: you play these situations by hand">${head}</summary><div class="body">${groups}</div></details>`;
  };

  /** The share of fights at which a death's bar is full. */
  const FULL_BAR = 0.25;

  /**
   * How bad a death is, at a glance: the root of the share, so 0.3%, 1% and 5% are a tenth, a fifth and nearly half of the bar and can be told
   * apart. An SVG because the panel's security policy drops inline styles.
   */
  const deathBar = death => {
    const width = Math.max(1.5, 100 * Math.min(1, Math.sqrt(death.value / FULL_BAR)));
    return `<svg class="death-bar${death.planned ? ' is-planned' : ''}" aria-hidden="true"><rect class="track" width="100%" height="100%" rx="3"/><rect class="fill" width="${width.toFixed(1)}%" height="100%" rx="3"/></svg>`;
  };

  /** The mons that die, and under each what kills it: a drawer with the way there, turn by turn. */
  const deathsSection = m => {
    if (!m.deaths.length) return '';
    const mons = m.deaths
      .map(death => {
        const ways = death.ways
          .map(way => {
            const share = `<span class="pct">${escapeHtml(way.share)}</span>`;
            const turns = way.turns ? `<span class="turn">${escapeHtml(way.turns)}</span>` : '';
            const head = `${share}<span><span class="how-title">${nowrap(way.title)}</span>${turns}</span>`;
            const drawer = routeDrawer(way.routes, `death:${death.mon}:${way.title}`, head, routeTitle(way.routes, way.sampled));
            // no way to tell: the row alone, with the line that acted
            return `<li>${drawer || `<div class="death-row">${head.slice(0, -'</span>'.length)}${way.line === null ? '' : ` ${link(way.line, `line ${way.line + 1}`)}`}</span></div>`}</li>`;
          })
          .join('');
        const more = death.more ? `<li class="death-more muted">+ ${death.more} rarer way${death.more === 1 ? '' : 's'}</li>` : '';
        const planned = death.planned ? ' <span class="muted">planned</span>' : '';
        return `<li class="death"><div class="death-mon"><span class="pct">${escapeHtml(death.share)}</span><span><b>${nowrap(death.mon)}</b>${planned}</span>${deathBar(death)}</div>${ways || more ? `<ul class="routes">${ways}${more}</ul>` : ''}</li>`;
      })
      .join('');
    return `<details class="section" data-section="deaths" ${sectionOpen('deaths') ? 'open' : ''}><summary>Deaths <span class="count">${m.deaths.length} mon${m.deaths.length === 1 ? '' : 's'}</span></summary><div class="body"><ul class="death-list">${mons}</ul></div></details>`;
  };

  const footer = m => (m.notes.length ? `<div class="footer">${m.notes.map(escapeHtml).join('<br>')}</div>` : '');

  const render = () => {
    if (!model) {
      app.innerHTML = '<div class="empty">Open a .line file to see what the checker says about it.</div>';
      return;
    }
    app.innerHTML = [header, problems, summary, treeStatusBlock, unplannedSection, plannedSection, deathsSection, overviewSection, footer].map(draw => draw(model)).join('');
  };

  app.addEventListener('click', event => {
    const target = event.target.closest('[data-action]');
    if (!target || target.disabled) return;
    const action = target.dataset.action;
    if (action === 'reveal') vscode.postMessage({ type: 'reveal', line: Number(target.dataset.line) });
    else if (action === 'move-case') vscode.postMessage({ type: 'moveCase', from: Number(target.dataset.from), to: Number(target.dataset.to) });
    else if (action === 'build-tree') vscode.postMessage({ type: 'buildTree' });
    else if (action === 'copy') vscode.postMessage({ type: 'copy', text: target.dataset.text });
    else if (action === 'check') vscode.postMessage({ type: 'check', final: false });
    else if (action === 'check-final') vscode.postMessage({ type: 'check', final: true });
  });

  app.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target.closest('[data-action="reveal"]');
    if (!target) return;
    event.preventDefault();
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
