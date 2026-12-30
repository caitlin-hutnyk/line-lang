'use strict';

/*
 * The webview side of the infoview (media/infoview.js) run in a plain node vm with a stand-in document: the model goes in,
 * the html comes out. No editor, no browser. The model is the real view model built from real v2 checker output.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseTreeOutput } = require('../../src/core/tree');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');

const fixtures = path.join(__dirname, '..', 'fixtures');
const script = fs.readFileSync(path.join(__dirname, '..', '..', 'media', 'infoview.js'), 'utf8');

/** Run the webview script, send it a model, return what it drew and what it would post back to the extension. `saved` is the state the webview was left with. */
const draw = (model, saved = {}) => {
  const app = { innerHTML: '' };
  const handlers = {};
  app.addEventListener = (type, handler) => {
    handlers[type] = handler;
  };
  const posted = [];
  const states = [];
  let onMessage = null;
  const sandbox = {
    acquireVsCodeApi: () => ({ getState: () => saved, setState: state => states.push(JSON.parse(JSON.stringify(state))), postMessage: message => posted.push(message) }),
    document: { getElementById: id => (id === 'app' ? app : null) },
    window: {
      addEventListener: (type, handler) => {
        if (type === 'message') onMessage = handler;
      }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  onMessage({ data: { type: 'model', model } });
  const click = attributes => handlers.click({ target: { closest: () => ({ dataset: attributes, disabled: false }) } });
  const toggle = (dataset, open) => handlers.toggle({ target: { dataset, open } });
  return { html: app.innerHTML, posted, click, toggle, states };
};

/** The text of some html, tags gone (a hyphenated token like "40-42" is wrapped in a span so it never breaks across lines). */
const plain = html => html.replace(/<[^>]+>/g, '');

const richModel = (mutate = tree => tree) => {
  const parsed = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'brawly_v2_rich_tree.json'), 'utf8'));
  const tree = mutate(parsed.tree);
  const planText = fs.readFileSync(path.join(fixtures, 'brawly_v2_rich.line'), 'utf8');
  const state = { status: 'done', version: 3, mode: 'tree', good: { version: 3, text: planText, tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
  return buildViewModel({ fileName: 'brawly_v2_rich.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 6, expanded: new Set(tree.nodes.map(node => node.key)) });
};

test('infoview: the "At the cursor" card is gone, whatever the cursor is on', () => {
  for (const cursorLine of [0, 6, 7, 18]) {
    const model = { ...richModel(), cursorLine };
    const { html } = draw(model);
    assert.ok(html.length > 1000);
    assert.ok(!html.includes('At the cursor'), 'no cursor card');
    assert.ok(!html.includes('class="card'), 'no card at all');
  }
  const noCursor = draw({ ...richModel(), cursorCase: -1 });
  assert.ok(!noCursor.html.includes('At the cursor'));
});

test('infoview: outcome rows say what decides the next turn, as links to the line', () => {
  const { html, click, posted } = draw(richModel());
  // an if line, with its condition
  assert.match(html, /<span class="decider if"[^>]*>next: if <a data-action="reveal" data-line="7" tabindex="0">line\u00a08<\/a>: Masquerain vs Kubfu if flinched<\/span>/);
  // a repeat
  assert.match(html, /<span class="decider repeat"[^>]*>next: repeats <a data-action="reveal" data-line="6" tabindex="0">line\u00a07<\/a><\/span>/);
  // a helper, and the line that called it
  assert.match(html, /next: helper lopunny_entry, <a data-action="reveal" data-line="18" tabindex="0">line\u00a019<\/a> \(called by <a data-action="reveal" data-line="9" tabindex="0">line\u00a010<\/a>\)/);
  // another top-level case
  assert.match(html, /<span class="decider case"[^>]*>next: <a data-action="reveal" data-line="13" tabindex="0">line\u00a014<\/a>: Togedemaru vs Combusken<\/span>/);
  // a deliberate steer
  assert.match(html, /<span class="decider goal"[^>]*>next: planned steer, <a data-action="reveal" data-line="14" tabindex="0">line\u00a015<\/a><\/span>/);
  // the case text is the tooltip
  assert.match(html, /class="decider if" title="Masquerain vs Kubfu if flinched -&gt; Bubble Beam"/);

  click({ action: 'reveal', line: '7' });
  // (through JSON: the vm has its own Object, so a deep comparison would see another prototype)
  assert.deepEqual(JSON.parse(JSON.stringify(posted.filter(message => message.type === 'reveal'))), [{ type: 'reveal', line: 7 }]);
});

test('infoview: edge events and the events that held at a step', () => {
  const { html } = draw(richModel());
  assert.match(html, /<span class="events" title="What decided this outcome besides plain hits"><span class="event">Kubfu Mega Punch<\/span><span class="event">Brawly sends Lopunny<\/span><\/span>/);
  assert.match(html, /<span class="tag event" title="[^"]*">Lopunny came in<\/span>/);
  assert.match(html, /<span class="tag event" title="[^"]*">flinched<\/span>/);
});

test('infoview: goal rows (a goal node in the tree, and the two steer lists) tell a planned steer from an unplanned one', () => {
  const { html } = draw(richModel());
  // the head of a goal node whose steer is planned (a `-> steer` case)
  assert.match(html, /<span class="action" title="A planned steer: the plan stops here on purpose">planned steer, <a data-action="reveal" data-line="14" tabindex="0">line\u00a015<\/a><\/span>/);
  // an ordinary goal node still says no case
  assert.match(html, /<span class="action quiet">no case<\/span>/);

  // a planned steer is under its line in the planned list, with no raw reason; an unplanned one is in the other list
  const plannedList = html.slice(html.indexOf('data-section="planned"'));
  const unplannedList = html.slice(html.indexOf('data-section="unplanned"'), html.indexOf('data-section="planned"'));
  const items = html.split('<li class="steer-item').slice(1);
  const planned = items.find(item => plain(item).includes('Masquerain 40-42 vs Combusken full'));
  assert.ok(planned, 'the planned steer is listed');
  assert.ok(planned.startsWith(' over-bar is-planned') || planned.startsWith(' is-planned'), planned.slice(0, 40));
  assert.ok(!planned.includes('steer by line'), 'the checker\'s reason is not shown as raw text');
  assert.ok(plannedList.includes('Masquerain 40-42 vs Combusken full') && !unplannedList.includes('Masquerain 40-42 vs Combusken full'));
  assert.match(plannedList, /<div class="planned-line"><span class="pct">[\d.]+%<\/span><span><a data-action="reveal" data-line="14" tabindex="0">line\u00a015<\/a><\/span><span class="mono">/);
  const open = items.find(item => plain(item).includes('Masquerain 1-42 vs Lopunny full'));
  assert.ok(open, 'an unplanned situation is in the list');
  assert.ok(!html.includes('data-action="fill"') && !html.includes('class="options"'), 'no Fill button and no Use rows anywhere');
  assert.ok(unplannedList.includes('Masquerain 1-42 vs Lopunny full'));
  assert.ok(!open.includes('planned steer'));
});

test('infoview: a reason that is not a deliberate steer says a case matches but cannot act', () => {
  const model = richModel(tree => {
    const copy = JSON.parse(JSON.stringify(tree));
    copy.goals[0].reason = 'Masquerain cannot use Gust here';
    return copy;
  });
  const { html } = draw(model);
  const first = html.split('<li class="steer-item')[1];
  assert.ok(first.includes('<div class="blocked-head">A case matches here but can\'t act: Masquerain cannot use Gust here</div>'));
  assert.ok(!first.includes('<span class="tag warn">Masquerain cannot use Gust here'), 'not the yellow badge of an ordinary goal');
});

test('infoview: every piece of text from the checker is escaped', () => {
  const model = richModel(tree => {
    const copy = JSON.parse(JSON.stringify(tree));
    for (const entry of copy.cases) if (entry.line === 8) entry.text = 'Masquerain vs <img src=x onerror=alert(1)> & Co if flinched -> Gust';
    for (const edge of copy.edges) if (edge.events && edge.events.length) edge.events[0] = '<script>boom()</script>';
    for (const node of copy.nodes) if (node.events && node.events.length) node.events[0] = '"><b>x</b>';
    return copy;
  });
  const { html } = draw(model);
  assert.ok(!html.includes('<img src=x'), 'case text');
  assert.ok(!html.includes('<script>boom'), 'edge events');
  assert.ok(!html.includes('"><b>x'), 'node events');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt; &amp; Co'));
  assert.ok(html.includes('&lt;script&gt;boom()&lt;/script&gt;'));
});

test('infoview: a v1 tree (no decidedBy) still links the case that acts at the next step', () => {
  const model = richModel(tree => {
    const copy = JSON.parse(JSON.stringify(tree));
    for (const edge of copy.edges) delete edge.decidedBy;
    for (const node of copy.nodes) delete node.decided;
    return copy;
  });
  const { html } = draw(model);
  assert.ok(!html.includes('class="decider'));
  assert.match(html, /<span class="dest case">step \d+: [^<]*<a data-action="reveal" data-line="\d+" tabindex="0">line\u00a0\d+<\/a><\/span>/);
});

/* ---------- routes: how you get to an open situation ---------- */

const routeFixture = () => {
  const parsed = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'brawly_route_tree.json'), 'utf8'));
  const planText = fs.readFileSync(path.join(fixtures, 'brawly_route.line'), 'utf8');
  const state = { status: 'done', version: 3, mode: 'tree', good: { version: 3, text: planText, tree: parsed.tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
  return { tree: parsed.tree, model: expanded => buildViewModel({ fileName: 'brawly_route.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 12, expanded }) };
};

const NBSP = '\u00a0';
const linkTo = (line, number) => `<a data-action="reveal" data-line="${line}" tabindex="0">line${NBSP}${number}</a>`;
const itemFor = (html, situation) => html.split('<li class="steer-item').slice(1).find(item => plain(item).includes(situation));

const wayLink = (line, number, label = '') => `<a class="way-line" data-action="reveal" data-line="${line}" tabindex="0"${label}>line${NBSP}${number}</a>`;

test('infoview: how you get here is a dropdown that starts closed; inside, a block for every turn in the panel\'s own font', () => {
  const { html } = draw(routeFixture().model(new Set()));
  const g2 = itemFor(html, 'Togedemaru 50-56 vs Hitmontop full');
  assert.ok(g2);
  // a dropdown that a click opens: closed to begin with; under its title one muted line says which route this is
  const how = /<details class="route-how" data-how="([^"]*)"( open)?><summary><span class="how-title">(.*?)<\/span><span class="how-sub"([^>]*)>(.*?)<\/span><\/summary>/.exec(g2);
  assert.ok(how);
  assert.equal(how[2], undefined, 'it starts closed');
  assert.equal(how[3], 'How you get here');
  assert.equal(how[5], 'Most likely route, 51% of the ways in.');
  assert.match(how[4], /^ title="This exact sequence is [<>\d.%]+ of the ways in: the others differ in what the AI picks and how the rolls go\."$/);
  assert.ok(!/class="route-line"/.test(g2), 'the compressed chain of steps is gone');
  assert.ok(!/class="route-note/.test(g2), 'and so is the sentence under the list');

  // inside: the main way in, a block for every turn (the list ends where the first "also" dropdown begins)
  const inside = g2.slice(g2.indexOf('<ul class="way">'), g2.indexOf('<details class="route-also"'));
  const blocks = inside.split('<li class="way-turn">').slice(1);
  assert.equal(blocks.length, 7, 'seven turns: the fight goes on until it reaches the situation');
  // (an arrow or a hyphenated word is wrapped in a span so that it never breaks across lines; look at the text without those spans)
  const flat = inside.replace(/<span class="nowrap">(.*?)<\/span>/g, '$1');
  // the turn number in a gutter, "Us vs Them" with the names in semibold, the plan line that acted on the right as a small muted link
  assert.ok(flat.includes(`<li class="way-turn"><span class="way-no">1</span><div class="way-head"><span class="way-matchup"><b>Masquerain</b> vs <b>Kubfu</b></span>${wayLink(12, 13)}</div>`));
  // one line for each thing that happened, in the order it happened; the foe's pick with its odds when it was not certain
  assert.ok(flat.includes('<div class="way-body"><div class="way-ev"><span class="way-ev-text"><span>Kubfu: Mega Punch (50%; Zen Headbutt 47%, Sucker Punch 3%), 17-21</span></span></div><div class="way-ev"><span class="way-ev-text"><span>Masquerain: Gust, 32-38</span></span>'));
  // the chance of the outcome at the end of the last line, with what it is as its tooltip
  assert.ok(/<span class="way-chance" title="How likely this outcome is at this point of the fight, given how the turn starts">46%<\/span><\/div><\/div><\/li>/.test(flat));
  // a faint in red, joined with the send-in that follows it
  assert.ok(flat.includes('<span class="way-faint">Kubfu faints.</span><span> Brawly sends Lopunny.</span>'));
  assert.ok(flat.includes('<span>Masquerain eats its Oran Berry, +10 HP</span>'));
  assert.ok(flat.includes('<span>Masquerain flinches (Zen Headbutt, 20%).</span>'));
  // the helper the route goes through is named in the link, with the line that called it as its tooltip
  assert.ok(flat.includes(wayLink(25, 26, ' title="early_poliwhirl, called by line 17"').replace('>line', '>early_poliwhirl, line')));
  // no monospace in the dropdown, and no "me first" jargon, no "AI picks:" tacked on the end
  assert.ok(!/mono/.test(g2.slice(g2.indexOf('<details class="route-how"'))));
  assert.ok(!/me first|foe first|AI picks/.test(plain(inside)));

  // the other routes are there, collapsed, each with its own turns
  const also = g2.match(/<details class="route-also"[^>]*>/g);
  assert.equal(also.length, 2);
  assert.ok(also.every(tag => !tag.includes(' open')));
  assert.ok(g2.includes('<summary>also (35%)</summary>'));
  assert.ok(g2.includes('<summary>also (12%)</summary>'));
  assert.equal((g2.match(/<ul class="way">/g) || []).length, 3);
});
test('infoview: the dropdowns a user opened stay open when the panel redraws, and the choice is remembered', () => {
  const model = routeFixture().model(new Set());
  const g2 = model.steer.find(item => item.situation === 'Togedemaru 50-56 vs Hitmontop full');
  const key = `goal:${g2.situation}|${g2.routes[1].summary}`;
  const howKey = `goal:${g2.situation}|how`;

  const fresh = draw(model);
  const opened = fresh.toggle({ also: key }, true);
  assert.equal(opened, undefined);
  assert.deepEqual(fresh.states[fresh.states.length - 1], { closed: [], alsoOpen: [key], howOpen: [], replay: {} });
  fresh.toggle({ also: key }, false);
  assert.deepEqual(fresh.states[fresh.states.length - 1].alsoOpen, []);
  fresh.toggle({ how: howKey }, true);
  assert.deepEqual(fresh.states[fresh.states.length - 1].howOpen, [howKey]);
  fresh.toggle({ how: howKey }, false);
  assert.deepEqual(fresh.states[fresh.states.length - 1].howOpen, []);

  const restored = draw(model, { alsoOpen: [key], howOpen: [howKey] });
  const item = itemFor(restored.html, 'Togedemaru 50-56 vs Hitmontop full');
  const tags = item.match(/<details class="route-also"[^>]*>/g);
  assert.equal(tags.filter(tag => tag.includes(' open')).length, 1);
  assert.ok(tags[0].includes(' open'), 'the 35% route is the one that was opened');
  assert.match(item, /<details class="route-how" data-how="[^"]*" open>/);
  // the others stay closed
  const other = itemFor(restored.html, 'Masquerain 1-42 vs Lopunny full') || '';
  assert.ok(!/<details class="route-how"[^>]* open/.test(other));

  // folding a section keeps the opened routes in the saved state
  const both = draw(model, { alsoOpen: [key], howOpen: [howKey] });
  both.toggle({ section: 'deaths' }, false);
  assert.deepEqual(both.states[both.states.length - 1], { closed: ['deaths'], alsoOpen: [key], howOpen: [howKey], replay: {} });
});
test('infoview: a goal in the fight tree opens to show how you get there', () => {
  const { tree, model } = routeFixture();
  const closed = draw(model(new Set()));
  // under the start only the first outcomes show; make the first goal edge visible by opening what leads to it
  const route = [];
  const nodes = new Map(tree.nodes.map(node => [node.id, node]));
  const edges = new Map(tree.edges.map(edge => [edge.id, edge]));
  let current = nodes.get('n1');
  while (!current.goal) {
    route.push(current.key);
    const next = edges.get(current.out.find(id => edges.get(id).end === 'turn' && edges.get(id).to));
    current = nodes.get(next.to);
  }
  assert.ok(route.length >= 2);
  const shut = draw(model(new Set(route)));
  const goalRows = shut.html.split('<div class="edge-row">').slice(1).filter(row => row.includes('class="dest goal"') || row.includes('class="dest planned"'));
  assert.ok(goalRows.length > 0, 'a row that leads to a goal is visible');
  assert.ok(goalRows.every(row => row.includes(`<button class="twisty" data-action="toggle" data-key="${current.key}"`) || row.includes('<button class="twisty"')), 'and it can be opened');
  assert.ok(goalRows.some(row => row.includes('aria-expanded="false"')));
  const fightOnly = html => html.slice(html.indexOf('data-section="fight"'));
  assert.ok(!fightOnly(shut.html).includes('How you get here'), 'a goal in the tree starts closed');
  assert.ok(!fightOnly(closed.html).includes('How you get here'));

  const open = draw(model(new Set([...route, current.key])));
  assert.match(open.html, /<li class="node"><div class="node-head">[\s\S]*?<\/div><div class="routes"><details class="route-how" data-how="[^"]*"><summary><span class="how-title">How you get here<\/span><span class="how-sub"[^>]*>Most likely route, \d+% of the ways in\.<\/span><\/summary>/);
});

/* ---------- deaths: how each one happens ---------- */

/** The words of some html: tags gone, entities back to characters. */
const words = html => plain(html).replace(/&#39;/g, "'").replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

const deathsOf = html => html.slice(html.indexOf('data-section="deaths"'), html.indexOf('data-section="fight"'));
const causeRows = html => deathsOf(html).split('<li class="cause">').slice(1).map(row => row.split('</li>')[0]);
const TOGEDEMARU_CAUSE = 'Togedemaru: Poliwhirl Superpower, step 7 (Togedemaru in)';

test('infoview: each death cause says how it happens, and shows the replay of it with the two likeliest open', () => {
  const { html } = draw(routeFixture().model(new Set()));
  const rows = causeRows(html);
  assert.equal(rows.length, 8, 'the likeliest causes, not dozens');

  // the likeliest death: Togedemaru, frozen on the switch-in
  const first = rows[0];
  assert.equal(plain(first).includes(TOGEDEMARU_CAUSE), true);
  assert.ok(first.includes('<div class="cause-key"><span class="key-events">'));
  assert.ok(words(first).includes("frozen at step 5 by Poliwhirl's Ice Beam as it switched in, still frozen steps 6-7; Masquerain flinched at step 2 · took Ice Beam 6, Superpower 50, Superpower 14 (healed 10), landed nothing"));
  assert.ok(first.includes(`<details class="replay" data-replay="${TOGEDEMARU_CAUSE}" data-default-open="true" open>`));
  assert.ok(first.includes('<summary>replay (7 steps)</summary>'));
  const steps = first.split('<div class="replay-step">').slice(1);
  assert.equal(steps.length, 7);
  // one step per line, the plan line that decided it first, as a link
  assert.ok(steps[4].startsWith(`${linkTo(25, 26)} <span class="muted">step 5</span> `));
  assert.ok(words(steps[4]).includes('Masquerain 19 vs Poliwhirl 59, switch Togedemaru: Togedemaru comes in; Poliwhirl Ice Beam 6 (Togedemaru 54); Togedemaru frozen'));
  assert.ok(steps[6].startsWith(`${linkTo(27, 28)} <span class="muted">step 7</span> `));

  // the second is open too, the third and fourth have their replay closed; the rest have no replay at all
  assert.ok(rows[1].includes('data-default-open="true" open>'));
  for (const row of [rows[2], rows[3]]) {
    assert.ok(row.includes('<details class="replay"'));
    assert.ok(row.includes('data-default-open="false">'));
    assert.ok(!row.includes(' open>'));
    assert.ok(row.includes('<div class="cause-key">'), 'the key line is there even when the replay is closed');
  }
  for (const row of rows.slice(4)) {
    assert.ok(!row.includes('<details'));
    assert.ok(!row.includes('cause-key'));
  }
  assert.ok(deathsOf(html).includes('<li class="cause-more"><span></span><span class="muted">18 more causes, '));
});

test('infoview: a replay the user opened or closed stays that way when the panel redraws', () => {
  const model = routeFixture().model(new Set());
  const [likeliest, , third] = model.traces;
  const fresh = draw(model);

  fresh.toggle({ replay: likeliest.cause, defaultOpen: 'true' }, false);
  assert.deepEqual(fresh.states[fresh.states.length - 1].replay, { [likeliest.cause]: false });
  fresh.toggle({ replay: third.cause, defaultOpen: 'false' }, true);
  assert.deepEqual(fresh.states[fresh.states.length - 1].replay, { [likeliest.cause]: false, [third.cause]: true });
  // back to what it would be anyway: nothing to remember
  fresh.toggle({ replay: likeliest.cause, defaultOpen: 'true' }, true);
  assert.deepEqual(fresh.states[fresh.states.length - 1].replay, { [third.cause]: true });

  const restored = causeRows(draw(model, { replay: { [likeliest.cause]: false, [third.cause]: true } }).html);
  assert.ok(restored[0].includes('data-default-open="true">'), 'the likeliest death was closed');
  assert.ok(!restored[0].includes(' open>'));
  assert.ok(restored[1].includes(' open>'), 'the second is as it was');
  assert.ok(restored[2].includes('data-default-open="false" open>'), 'the third was opened');
});

test('infoview: what the checker says about a death is escaped', () => {
  const model = routeFixture().model(new Set());
  model.traces[0].key = { events: '<img src=x onerror=alert(1)>', ledger: '<script>boom()</script>', note: '"><b>x</b>', text: 'x' };
  model.traces[0].steps[0].text = '<i>step</i> & more';
  const { html } = draw(model);
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<script>boom'));
  assert.ok(!html.includes('"><b>x'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;i&gt;step&lt;/i&gt; &amp; more'));
});

test('infoview: a death without an exact replay says so in the key line', () => {
  const model = routeFixture().model(new Set());
  model.traces[1].key = { events: '', ledger: '', note: 'no exact replay of the dice: these steps follow the tree path, with HP ranges', text: 'no exact replay' };
  const rows = causeRows(draw(model).html);
  assert.ok(rows[1].includes('<span class="key-note">no exact replay of the dice: these steps follow the tree path, with HP ranges</span>'));
  assert.ok(!rows[1].includes('key-events'));
});

/* ---------- the checker's warnings: a case that never runs ---------- */

const warnedModel = () => {
  const { parseReport, warningsFromTree } = require('../../src/core/report');
  const parsed = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'brawly_route_tree.json'), 'utf8'));
  const tree = JSON.parse(JSON.stringify(parsed.tree));
  tree.warnings = JSON.parse(fs.readFileSync(path.join(fixtures, 'warn_shadowed.json'), 'utf8')).warnings;
  const planText = fs.readFileSync(path.join(fixtures, 'brawly_route.line'), 'utf8');
  const state = {
    status: 'done',
    version: 3,
    mode: 'tree',
    text: planText,
    report: { ...parseReport(''), warnings: warningsFromTree(tree) },
    good: { version: 3, text: planText, tree, mode: 'tree', report: parseReport(''), finishedAt: 1, seconds: 1, args: [] }
  };
  return buildViewModel({ fileName: 'brawly_route.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 12, expanded: new Set() });
};

test('infoview: a case that never runs says which case matches first, as a link, instead of "never used"', () => {
  const { html } = draw(warnedModel());
  const rows = html.split('<tr class="case-row').slice(1);
  const row = line => rows.find(entry => entry.includes(`<td class="num">${line}</td>`));
  const shadowed = row(15);
  assert.ok(shadowed.startsWith(' unused'), 'it is drawn as a case nothing reaches');
  assert.ok(shadowed.includes(`<span class="shadowed" title="A case above it matches whatever reaches it, so this one never runs: put the narrower case above it">never runs (${linkTo(13, 14)} first)</span>`));
  assert.ok(!shadowed.includes('never used'));
  assert.ok(row(17).includes(`never runs (${linkTo(12, 13)} first)`));
  // the cases that run are as before
  assert.ok(!row(13).includes('shadowed'));
  assert.ok(row(13).includes('turns per fight'));
});

test('infoview: the problems box tells a warning once, with the case that matches first as a link', () => {
  const { html } = draw(warnedModel());
  const box = html.slice(html.indexOf('<div class="problems warning"'), html.indexOf('</ul></div>', html.indexOf('<div class="problems warning"')));
  assert.ok(box.includes(`<li>${linkTo(14, 15)} never runs: ${linkTo(13, 14)} matches first (put the narrower case above it)</li>`), box);
  assert.ok(!box.includes('line 15</a> line 15'), 'the line is not named twice');
  // a message that does not start with its line keeps its form
  assert.ok(box.includes(`<li>${linkTo(8, 9)} a shadowed warning without its lines</li>`));
  assert.ok(box.includes(`<li>${linkTo(15, 16)} this line has no effect</li>`));
});

test('infoview: the problems box lists the errors first and does not run on', () => {
  const model = warnedModel();
  const many = [];
  for (let line = 0; line < 8; line++) many.push({ line, start: 0, end: 3, severity: 'warning', message: `warning ${line}`, code: 'other', related: [] });
  model.problems = [...many, { line: 20, start: 0, end: 3, severity: 'error', message: 'Masquerian is not in the party', code: 'unknown-mon', related: [] }];
  const { html } = draw(model);
  const box = html.slice(html.indexOf('<div class="problems"'), html.indexOf('</ul></div>', html.indexOf('<div class="problems"')));
  const items = box.split('<li').slice(1);
  assert.equal(items.length, 7, 'six problems and the line that says there are more');
  assert.ok(items[0].includes('Masquerian is not in the party'), 'the error comes first');
  assert.ok(items[1].includes('warning 0'));
  assert.ok(items[6].includes('and 3 more: the Problems panel lists them all'));
  assert.ok(!box.includes('warning 7'));
});

/* ---------- a case that matches a spot but cannot act (brawly2.line) ---------- */

const { realTree: blockedRealTree, contractTree: blockedContractTree, stateFor: blockedStateFor, planText: blockedPlan } = require('./blocked-fixture');

const blockedModel = (tree, documentLines = splitLines(blockedPlan), expanded = new Set()) =>
  buildViewModel({ fileName: 'brawly2.line', lines: documentLines, documentVersion: 3, state: blockedStateFor(tree), cursorLine: 0, expanded });
/** A link whose text starts a sentence: "Line 17". */
const linkToCapital = (line, number) => `<a data-action="reveal" data-line="${line}" tabindex="0">Line${NBSP}${number}</a>`;
const goalItem = (html, situation) => html.split('<li class="steer-item').slice(1).find(item => plain(item).includes(situation));

test('infoview: a goal where a case matches but cannot act is a card of its own: the line, why, the case that fits, and a button to move it', () => {
  const { html, click, posted } = draw(blockedModel(blockedContractTree()));
  const first = goalItem(html, 'Paras 30-38 vs Combusken full');
  assert.ok(first.startsWith(' over-bar is-blocked">'), first.slice(0, 40));
  assert.ok(first.includes(`<div class="blocked"><div class="blocked-head">${linkToCapital(16, 17)} matches here but can't act: Paras is already in</div>`));
  assert.ok(first.includes(`<div class="blocked-fits">${linkToCapital(18, 19)} fits this spot: move it above ${linkTo(16, 17)} <button class="move-case" data-action="move-case" data-from="18" data-to="16" title="Move lines 18 to 19 above line 17 (one undo brings it back)">Move lines 18 to 19 above line 17</button> <span class="muted">line 18 goes along: same mons</span></div>`));
  assert.ok(!first.includes('class="tag warn">Paras is already in'), 'not the yellow badge of an ordinary goal');
  assert.ok(first.includes('AI picks:'), 'what the AI does there is still told');

  const second = goalItem(html, 'Sealeo full vs Combusken full');
  assert.ok(second.includes("matches here but can't act: Paras has fainted"));
  assert.ok(second.includes('data-from="20" data-to="16"'));
  assert.ok(second.includes('>Move line 21 above line 17</button></div>'), 'nothing in between is for the same mons: one line moves, and there is no note');

  click({ action: 'move-case', from: '18', to: '16' });
  assert.deepEqual(JSON.parse(JSON.stringify(posted.filter(message => message.type === 'moveCase'))), [{ type: 'moveCase', from: 18, to: 16 }]);
});

test('infoview: no move button when moving the case could change more than the order, and a line that is gone is plain text', () => {
  const withChild = splitLines(blockedPlan);
  withChild.splice(19, 0, '  if flinched -> Gust');
  const noButton = goalItem(draw(blockedModel(blockedContractTree(), withChild)).html, 'Paras 30-38 vs Combusken full');
  assert.ok(noButton.includes('fits this spot: move it above'));
  assert.ok(!noButton.includes('move-case'));

  const noBlocker = splitLines(blockedPlan).filter((line, index) => index !== 16);
  const gone = goalItem(draw(blockedModel(blockedContractTree(), noBlocker)).html, 'Paras 30-38 vs Combusken full');
  assert.ok(gone.includes("<div class=\"blocked-head\">Line 17 matches here but can't act: Paras is already in</div>"), 'the number the checker named, as text');
  assert.ok(!gone.includes('move-case'));
});

test('infoview: when no later case fits the spot, it says so', () => {
  const tree = blockedContractTree();
  tree.goals[0].blocked.fits = null;
  const first = goalItem(draw(blockedModel(tree)).html, 'Paras 30-38 vs Combusken full');
  assert.ok(first.includes(`<div class="blocked-fits muted">No later case fits this spot either: add one above ${linkTo(16, 17)}</div>`));
  assert.ok(!first.includes('move-case'));
});

test('infoview: a checker that only has the reason still says a case matches but cannot act, without the lines', () => {
  const { html } = draw(blockedModel(blockedRealTree()));
  const first = goalItem(html, 'Paras 30-38 vs Combusken full');
  assert.ok(first.startsWith(' over-bar is-blocked">'));
  assert.ok(first.includes('<div class="blocked"><div class="blocked-head">A case matches here but can\'t act: Paras is already in</div></div>'));
  assert.ok(!first.includes('blocked-fits'));
  assert.ok(!first.includes('move-case'));
  assert.ok(!first.includes('class="tag warn">Paras is already in'));
  // an ordinary goal has no card
  const route = routeFixture().model(new Set());
  const ordinary = draw(route).html.split('<li class="steer-item').slice(1);
  assert.ok(ordinary.some(item => item.startsWith(' over-bar">')), 'an uncovered goal keeps its own look');
  assert.ok(ordinary.every(item => !item.includes('class="blocked"')));
});

test('infoview: the cases table says who caught a case, and how often a case could not act', () => {
  const contract = draw(blockedModel(blockedContractTree())).html;
  const rows = contract.split('<tr class="case-row').slice(1);
  const row = line => rows.find(entry => entry.includes(`<td class="num">${line}</td>`));
  assert.ok(row(19).includes(`<span class="caught" title="The spots this case fits are matched first by another case, which cannot act in them: put this case above it">caught by ${linkTo(16, 17)} first (58.0%)</span>`));
  assert.ok(row(21).includes(`caught by ${linkTo(16, 17)} first (38.9%)`));
  assert.ok(row(17).includes('<span class="blocked-note" title="matches but cannot act: Paras is already in (58.0%), Paras has fainted (38.9%)">can\'t act 96.9%</span>'));
  assert.ok(row(17).includes('98.5% of fights'), 'its own numbers are still there');
  assert.ok(row(18).includes('never used'), 'a case nobody caught is just unused');
  // today's checker does not say
  const real = draw(blockedModel(blockedRealTree())).html;
  assert.ok(!real.includes('class="caught"'));
  assert.ok(!real.includes('blocked-note'));
});

test('infoview: in the fight tree a goal where a case cannot act says so, with the line when the checker gave it', () => {
  const lookFor = tree => {
    const probe = blockedModel(tree);
    // open the nodes on the way to the first goal
    const index = new Map(tree.nodes.map(node => [node.id, node]));
    const edges = new Map(tree.edges.map(edge => [edge.id, edge]));
    const open = new Set();
    let node = tree.nodes[0];
    while (!node.goal) {
      open.add(node.key);
      node = index.get(edges.get(node.out.find(id => edges.get(id).end === 'turn' && edges.get(id).to)).to);
    }
    const model = blockedModel(tree, splitLines(blockedPlan), new Set([...open, node.key]));
    assert.ok(probe);
    // the first goal the fight reaches ("Paras has fainted" here): its reason is what the row has to say
    return { html: draw(model).html, why: tree.goals.find(goal => goal.id === node.goal).reason };
  };
  const fight = html => html.slice(html.indexOf('data-section="fight"'));

  const contract = lookFor(blockedContractTree());
  const contractFight = fight(contract.html);
  assert.ok(contractFight.includes(`<span class="dest blocked" title="A case matches here but cannot act">${linkTo(16, 17)} can't act (${contract.why}): `), 'the row that leads to it');
  assert.ok(contractFight.includes(`<span class="action blocked" title="A case matches here but cannot act">${linkTo(16, 17)} can't act (${contract.why})</span>`), 'its node');
  assert.ok(!contractFight.includes('class="dest goal"'), 'not an ordinary uncovered goal');

  const real = lookFor(blockedRealTree());
  const realFight = fight(real.html);
  assert.ok(realFight.includes(`<span class="dest blocked" title="A case matches here but cannot act">can't act (${real.why}): `));
  assert.ok(realFight.includes(`<span class="action blocked" title="A case matches here but cannot act">can't act (${real.why})</span>`));
});

test('infoview: the reason a case cannot act is escaped', () => {
  const tree = blockedContractTree();
  for (const goal of tree.goals) goal.blocked.why = '<img src=x onerror=alert(1)>';
  tree.cases.find(entry => entry.line === 17).blocked.why[0].why = '<script>boom()</script>';
  const { html } = draw(blockedModel(tree));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<script>boom'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

/* ---------- planned steers (a `-> steer` case) apart from unplanned ones ---------- */

const { planText: plannedPlan, plannedContractTree, movedTree: plannedMovedTree } = require('./planned-fixture');

const plannedModel = (tree = plannedContractTree()) =>
  buildViewModel({ fileName: 'brawly2.line', lines: splitLines(plannedPlan), documentVersion: 3, state: blockedStateFor(tree, plannedPlan), cursorLine: 0, expanded: new Set() });

const chipsOf = html => [...html.matchAll(/<div class="chip ([a-z]*)"><span class="chip-label">([^<]*)<\/span><span class="chip-value">([^<]*)<\/span><\/div>/g)].map(match => [match[2], match[3], match[1]]);

test('infoview: the tiles are planned steer and unplanned steer, and there is no plain steer tile', () => {
  // everything planned: the planned total, and an unplanned one of 0% that reads as good
  const allPlanned = chipsOf(draw(plannedModel()).html);
  const planned = allPlanned.find(chip => chip[0] === 'Planned steer');
  assert.deepEqual([planned[1], planned[2]], ['12.6%', 'quiet']);
  assert.deepEqual(allPlanned.find(chip => chip[0] === 'Unplanned steer').slice(1), ['0%', 'good']);
  assert.ok(!allPlanned.some(chip => chip[0] === 'Steer'));

  // nothing planned: only the unplanned tile, and it is open
  const none = chipsOf(draw(blockedModel(blockedContractTree())).html);
  assert.ok(!none.some(chip => chip[0] === 'Planned steer'), 'no planned tile when nothing steers on purpose');
  assert.deepEqual(none.find(chip => chip[0] === 'Unplanned steer').slice(1), ['96.9%', 'open']);
  assert.ok(!none.some(chip => chip[0] === 'Steer'));

  // both
  const both = chipsOf(draw(routeFixture().model(new Set())).html);
  assert.ok(both.some(chip => chip[0] === 'Planned steer') && both.some(chip => chip[0] === 'Unplanned steer'));
});

test('infoview: the planned steers are a list of their own, by line; the unplanned ones are the open situations; else steer is never said', () => {
  const { html } = draw(plannedModel());
  const planned = html.slice(html.indexOf('data-section="planned"'), html.indexOf('data-section="deaths"'));
  assert.ok(html.includes('Planned steer <span class="count">1 line</span> <span class="muted">· 12.6% of fights</span>'));
  // by line: the share, the line (a link), the case without its action
  assert.ok(planned.includes(`<div class="planned-line"><span class="pct">12.6%</span><span><a data-action="reveal" data-line="23" tabindex="0">line${NBSP}24</a></span><span class="mono">Togedemaru vs Combusken if not first turn</span></div>`));
  // the situations that steer there, with no Fill and no raw reason
  const items = planned.split('<li class="steer-item').slice(1);
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.ok(item.startsWith(' is-planned"') || item.startsWith(' over-bar is-planned"') === false);
    assert.ok(!item.includes('steer by line'));
  }
  assert.ok(!items.some(item => item.includes('over-bar')), 'a planned steer is not drawn as an open one');
  // nothing is open
  assert.ok(html.includes('Unplanned steer <span class="count">nothing open</span>'));
  assert.ok(html.indexOf('data-section="unplanned"') < html.indexOf('data-section="planned"'), 'what is left to plan comes first');

  // an unplanned list says how many and how much, and no planned list when nothing steers on purpose
  const unplanned = draw(blockedModel(blockedContractTree())).html;
  assert.ok(unplanned.includes('Unplanned steer <span class="count">3 open situations</span> <span class="muted">· 96.9% of fights</span>'));
  assert.ok(!unplanned.includes('data-section="planned"'));

  // never else steer, in any wording, whatever the model
  for (const drawn of [html, unplanned, draw(routeFixture().model(new Set())).html, draw(blockedModel(blockedRealTree())).html]) assert.ok(!/else steer/i.test(drawn));
  assert.ok(!/reach else steer/.test(html));
});

test('infoview: the sections are remembered under their new names, and folding the planned list does not touch the other', () => {
  const model = plannedModel();
  const fresh = draw(model);
  fresh.toggle({ section: 'planned' }, false);
  assert.deepEqual(fresh.states[fresh.states.length - 1].closed, ['planned']);
  const reopened = draw(model, { closed: ['planned'] });
  assert.ok(!reopened.html.includes('data-section="planned" open'));
  assert.ok(reopened.html.includes('data-section="unplanned" open'));
});

test('infoview: the cases table says planned steer and how often for a `-> steer` case', () => {
  const { html } = draw(plannedModel());
  const rows = html.split('<tr class="case-row').slice(1);
  const row = rows.find(entry => entry.includes('<td class="num">24</td>'));
  assert.ok(row.includes('<span class="planned-steer" title="A planned steer: the plan stops here on purpose and you play it by hand">planned steer 12.6%</span>'));
  assert.ok(!row.includes('never used'));
  assert.ok(!row.includes(' unused'), 'it runs: the plan stops there');
  // without the share it still says what it is
  const bare = plannedContractTree();
  bare.summary.plannedBy = [];
  bare.cases.find(entry => entry.line === 24).uses = 0;
  const noShare = draw(plannedModel(bare)).html.split('<tr class="case-row').slice(1).find(entry => entry.includes('<td class="num">24</td>'));
  assert.ok(noShare.includes('>planned steer</span>'));
});

test('infoview: a checker without the planned fields gives the same lists, from the reasons of its goals', () => {
  const older = draw(plannedModel(plannedMovedTree())).html;
  const withFields = draw(plannedModel()).html;
  assert.equal(older, withFields);
});

test('infoview: the real output of the checker with the split, both lists side by side', () => {
  const { realSplitTree } = require('./planned-fixture');
  const { html } = draw(plannedModel(realSplitTree()));
  const chips = chipsOf(html);
  assert.deepEqual(chips.find(chip => chip[0] === 'Planned steer').slice(1), ['13.0%', 'quiet']);
  assert.deepEqual(chips.find(chip => chip[0] === 'Unplanned steer').slice(1), ['74.5%', 'open']);
  assert.ok(html.includes('Unplanned steer <span class="count">8 open situations</span> <span class="muted">· 74.5% of fights</span>'));
  assert.ok(html.includes('Planned steer <span class="count">1 line</span> <span class="muted">· 13.0% of fights</span>'));
  const planned = html.slice(html.indexOf('data-section="planned"'), html.indexOf('data-section="deaths"'));
  const unplanned = html.slice(html.indexOf('data-section="unplanned"'), html.indexOf('data-section="planned"'));
  assert.equal(planned.split('<li class="steer-item').length - 1, 2);
  assert.equal(unplanned.split('<li class="steer-item').length - 1, 8);
  assert.equal(unplanned.split('is-blocked').length - 1, 7, 'seven cases that cannot act, one spot no case matches');
  assert.ok(unplanned.includes(`${linkToCapital(26, 27)} matches here but can't act: Togedemaru cannot use Fake Out here`));
  // the panel never says it itself: the only mention is the checker's own warning about the old line
  assert.ok(!/else steer/i.test(words(html).replace("else steer isn't needed any more: spots no case covers are unplanned steers; delete this line", '')));
});

test('infoview: a save-spend warning is a problem with a link to its line and one to the save: line', () => {
  const { parseReport } = require('../../src/core/report');
  const planText = fs.readFileSync(path.join(fixtures, 'save_demo.line'), 'utf8');
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'save_demo_prove.txt'), 'utf8'));
  const state = { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, mode: 'text', finishedAt: 1, seconds: 1, args: [] } };
  const model = buildViewModel({ fileName: 'save_demo.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 0 });
  const { html } = draw(model);
  const box = html.slice(html.indexOf('<div class="problems'), html.indexOf('</ul></div>') + 11);
  assert.ok(box.includes(`<li>${linkTo(8, 9)} this can spend the Fake Out saved for Combusken and Poliwhirl (save: on ${linkTo(4, 5)}); add &quot;Fake Out spare&quot; or a PP count</li>`), box);
  assert.ok(box.includes('class="problems warning"'), 'a warning, not an error');
  // and the never-runs warning beside it
  assert.ok(box.includes(`${linkTo(9, 10)} never runs`));
});

test('infoview: the step after a pivot says it is the send after the line that used the move, with a link', () => {
  const copy = JSON.parse(fs.readFileSync(path.join(fixtures, 'brawly_v2_tree.json'), 'utf8'));
  copy.cases.find(entry => entry.line === 13).text = 'Masquerain vs Kubfu -> U-turn to Fletchinder';
  const edge = copy.edges.find(candidate => candidate.from === 'n1' && candidate.to);
  const send = copy.nodes.find(node => node.id === edge.to);
  Object.assign(send, { case: 13, action: 'send Fletchinder', forced: true, decided: { kind: 'if', line: 13 }, scope: [-13] });
  edge.decidedBy = { kind: 'if', line: 13 };
  const planText = fs.readFileSync(path.join(fixtures, 'brawly_v2.line'), 'utf8');
  const state = { status: 'done', version: 3, mode: 'tree', good: { version: 3, text: planText, tree: copy, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
  const { html } = draw(buildViewModel({ fileName: 'brawly_v2.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 12, expanded: new Set() }));
  // (a hyphenated word is wrapped in a span so that it never breaks across lines; look at the text without those spans)
  const flat = html.replace(/<span class="nowrap">(.*?)<\/span>/g, '$1');
  assert.match(flat, /<span class="decider if"[^>]*>next: send after <a data-action="reveal" data-line="12" tabindex="0">line 13<\/a>: U-turn to Fletchinder<\/span>/);
});

test('infoview: a spot where our mon fainted says it needs a send-in, once, with the line to start from as its tooltip', () => {
  const { parseReport } = require('../../src/core/report');
  const { copy } = (() => {
    const tree = JSON.parse(fs.readFileSync(path.join(fixtures, 'brawly_v2_rich_tree.json'), 'utf8'));
    const goal = tree.goals.find(entry => entry.id === 'g2');
    goal.me.name = 'Linoone-Galar';
    goal.foe.name = 'Solrock';
    return { copy: tree };
  })();
  const planText = fs.readFileSync(path.join(fixtures, 'brawly_v2_rich.line'), 'utf8');
  const state = { status: 'done', version: 3, mode: 'tree', good: { version: 3, text: planText, tree: copy, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
  const { html } = draw(buildViewModel({ fileName: 'x.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 0, expanded: new Set() }));
  const row = html.split('<li class="steer-item').slice(1).find(item => plain(item).includes('Linoone-Galar fainted vs Solrock'));
  assert.ok(row.includes('<span class="tag" title="Needs a send case: Linoone-Galar fainted vs Solrock -&gt; send &lt;mon&gt;">needs a send-in</span>'), row.slice(0, 600));
  assert.equal((row.match(/needs a send-in/g) || []).length, 1);
  // a spot with our mon alive has no such tag, and a planned one neither
  const alive = html.split('<li class="steer-item').slice(1).find(item => plain(item).includes('Masquerain 1-42 vs Lopunny full'));
  assert.ok(!alive.includes('needs a send-in'));
  // the text report row carries a send tag of its own: it is not said twice
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'brawly2_moved_new_prove.txt'), 'utf8'));
  const textPlan = fs.readFileSync(path.join(fixtures, 'brawly2_order.line'), 'utf8');
  const fromText = draw(buildViewModel({ fileName: 'x.line', lines: splitLines(textPlan), documentVersion: 3, state: { status: 'done', version: 3, text: textPlan, report, good: { version: 3, text: textPlan, report, mode: 'text', finishedAt: 1, seconds: 1, args: [] } }, cursorLine: 0 })).html;
  const textRow = fromText.split('<li class="steer-item').slice(1).find(item => plain(item).includes('Togedemaru fainted vs Hitmontop 11-24'));
  assert.ok(textRow.includes('needs a send-in'));
  assert.ok(!textRow.includes('<span class="tag">send</span>'), 'the send tag is the same word as the new one');
});

/* ---------- the CLI's report first, the branch tree after it ---------- */

const { parseReport } = require('../../src/core/report');

const reportModel = ({ planText = '', reportName, tree = null, treeStatus = 'none', treeNote = '', expandAll = false }) => {
  const report = parseReport(fs.readFileSync(path.join(fixtures, reportName), 'utf8'));
  const state = {
    status: 'done',
    version: 1,
    text: planText,
    mode: 'text',
    report,
    tree,
    treeStatus,
    treeNote,
    good: { version: 1, text: planText, mode: 'text', report, tree, treeSeconds: tree ? 3.2 : null, finishedAt: 1, seconds: 44, args: [] }
  };
  const expanded = expandAll && tree ? new Set(tree.nodes.map(node => node.key)) : new Set();
  return buildViewModel({ fileName: 'plan.line', lines: splitLines(planText), documentVersion: 1, state, expanded });
};

test('infoview: the tiles of a sampled report are the CLI\'s numbers, the death with its error and the unplanned steer with its split', () => {
  const { html } = draw(reportModel({ reportName: 'roxanne_sampled_prove.txt', treeStatus: 'offered', treeNote: 'too many branches to enumerate: the numbers are from sampled fights, and the exhaustive tree takes minutes' }));
  const text = plain(html);
  assert.match(text, /Unplanned death15\.0% ± 1\.6%/);
  assert.match(text, /Win61\.9%/);
  assert.match(text, /Planned steer20\.3%/);
  assert.match(text, /Unplanned steer17\.9%11\.5% \+ 6\.4% after a death/);
  assert.ok(!/Open after a death/.test(text), 'the unplanned steer after a death is part of the unplanned steer, not a tile of its own');
  assert.ok(!/\+-1\.6/.test(text), 'the error is told as ±');
  assert.match(text, /Sampled fights: the plan has too many branches to enumerate, so these numbers are estimates/);
  assert.ok(!/too many branches to enumerate: sampled fights instead/.test(text), 'the checker\'s own first line is not repeated in the footer');
  assert.match(text, /sampled fights/);
});

test('infoview: a sampled plan says the tree is on its way (no button): the numbers are complete without it', () => {
  const view = draw(reportModel({ reportName: 'roxanne_sampled_prove.txt', treeStatus: 'waiting' }));
  assert.ok(!/data-action="build-tree"/.test(view.html), 'nobody has to click to get the tree');
  assert.match(plain(view.html), /The branch tree follows in a moment\. The numbers above are complete without it\./);
  assert.ok(!/Fight tree/.test(view.html), 'no tree section until there is a tree');
  // the open situations, the planned ones with the case to paste, are there without the tree
  assert.match(plain(view.html), /Planned steer 2 lines/);
  assert.match(plain(view.html), /paste:\s*Togedemaru 5-57 vs Lunatone 2-87 -&gt;/);
});

test('infoview: a paste line has a Copy button that sends the line, trailing space and all', () => {
  const view = draw(reportModel({ reportName: 'roxanne_sampled_prove.txt', treeStatus: 'offered' }));
  const copy = /<button data-action="copy" data-text="([^"]*)"/.exec(view.html);
  assert.ok(copy);
  assert.equal(copy[1], 'Togedemaru 5-57 vs Lunatone 2-87 -&gt; ');
  view.click({ action: 'copy', text: 'Togedemaru 5-57 vs Lunatone 2-87 -> ' });
  const sent = view.posted.filter(message => message.type === 'copy');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, 'Togedemaru 5-57 vs Lunatone 2-87 -> ');
  // an unplanned steer has nothing to paste
  assert.ok(!/<div class="paste">[^]*ERROR/.test(view.html.split('Unplanned steer')[1].split('Planned steer')[0] || ''));
});

test('infoview: while the tree is being built the panel counts the time; a failed tree can be tried again; a tree of an older text stays until the new one is there', () => {
  const planText = fs.readFileSync(path.join(fixtures, 'brawly_pair.line'), 'utf8');
  const waiting = draw(reportModel({ planText, reportName: 'brawly_pair_prove.txt', treeStatus: 'waiting' })).html;
  assert.match(plain(waiting), /The branch tree follows in a moment\. The numbers above are complete without it\./);
  assert.ok(/class="spinner"/.test(waiting));

  const model = reportModel({ planText, reportName: 'brawly_pair_prove.txt', treeStatus: 'running' });
  model.tree.startedAt = Date.now() - 83000;
  const running = draw(model).html;
  assert.match(plain(running), /Building the branch tree 1 min 2\d s\. How you get to each open situation and the fight tree fill in when it is done; the numbers above are complete without it\./);
  assert.match(running, /<span class="elapsed" data-since="\d+">1 min 2\d s<\/span>/);
  assert.ok(!/data-action="build-tree"/.test(running));

  const failed = draw(reportModel({ planText, reportName: 'brawly_pair_prove.txt', treeStatus: 'failed', treeNote: 'the checker printed no tree' }));
  assert.match(plain(failed.html), /The branch tree failed:\s*the checker printed no tree/);
  assert.match(failed.html, /data-action="build-tree"[^>]*>Try again</);
  const none = draw(reportModel({ planText, reportName: 'brawly_pair_prove.txt', treeStatus: 'none', treeNote: "this checkout's checker has no branch tree yet" }));
  assert.match(plain(none.html).replace(/&#39;/g, "'"), /No branch tree:\s*this checkout's checker has no branch tree yet/);
  assert.ok(!/data-action="build-tree"/.test(none.html));
  // the tree off in the settings says nothing
  assert.ok(!/branch tree/i.test(plain(draw(reportModel({ planText, reportName: 'brawly_pair_prove.txt', treeStatus: 'none' })).html).replace(/Fight tree/g, '')));
});

test('infoview: next to the report\'s numbers the tree says "not followed by the tree", never "too rare to follow"', () => {
  const planText = fs.readFileSync(path.join(fixtures, 'brawly_pair.line'), 'utf8');
  const tree = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'brawly_pair_tree.json'), 'utf8')).tree;
  const { html } = draw(reportModel({ planText, reportName: 'brawly_pair_prove.txt', tree, treeStatus: 'done', expandAll: true }));
  const text = plain(html);
  assert.match(text, /Fight tree\s*from the first turn\s*3\.2 s/);
  assert.match(text, /5\.6% is not followed by the tree; the numbers above count those fights/);
  assert.ok(text.includes('not followed by the tree'));
  // the report's own tile is the checker's wording for its own cut; the tree's rows never say it
  const treePart = html.slice(html.indexOf('data-section="fight"'), html.indexOf('data-section="cases"'));
  assert.ok(!/too rare/.test(plain(treePart)), 'no "too rare" in the tree');
  assert.ok(!/class="tree-status/.test(html), 'a tree that is there needs no status');
  // the tree's numbers are not tiles: the tiles are the report's
  assert.match(text, /Unplanned death1\.1%/);
});

test('infoview host: the build-tree button asks the service for the tree of the document, and Copy puts the line on the clipboard', async () => {
  const { makeVscode, installVscode } = require('./vscode-stub');
  const copied = [];
  const stub = { ...makeVscode(), env: { clipboard: { writeText: async text => copied.push(text) } }, commands: { executeCommand: async () => undefined } };
  const restore = installVscode(stub);
  try {
    delete require.cache[require.resolve('../../src/infoview')];
    const { Infoview } = require('../../src/infoview');
    const built = [];
    const infoview = new Infoview({ extensionUri: {}, service: { buildTree: key => built.push(key) } });
    await infoview.onMessage({ type: 'buildTree' });
    assert.deepEqual(built, [], 'no document yet: nothing to build');
    infoview.documentUri = 'file:///plan.line';
    await infoview.onMessage({ type: 'buildTree' });
    assert.deepEqual(built, ['file:///plan.line']);
    await infoview.onMessage({ type: 'copy', text: 'Togedemaru 5-57 vs Lunatone 2-87 -> ' });
    await infoview.onMessage({ type: 'copy', text: '' });
    await infoview.onMessage({ type: 'copy', text: 42 });
    assert.deepEqual(copied, ['Togedemaru 5-57 vs Lunatone 2-87 -> ']);
  } finally {
    restore();
    delete require.cache[require.resolve('../../src/infoview')];
  }
});

test('infoview: an exact report that leaves most of the fights out says so, and a small cut does not', () => {
  const cut = plain(draw(reportModel({ reportName: 'roxanne_cut_prove.txt' })).html);
  assert.match(cut, /This report leaves out 84\.1% of the fights \(every branch too rare to follow\): the numbers above are for the rest only/);
  assert.match(cut, /Too rare to follow84\.1%/);
  const planText = fs.readFileSync(path.join(fixtures, 'brawly_pair.line'), 'utf8');
  assert.ok(!/leaves out/.test(plain(draw(reportModel({ planText, reportName: 'brawly_pair_prove.txt' })).html)), '5.6% is the checker\'s own cut');
  assert.ok(!/leaves out/.test(plain(draw(reportModel({ reportName: 'roxanne_sampled_prove.txt' })).html)), 'a sampled report counts every fight');
});

test('infoview: on her real plan every open situation has a closed "How you get here"; a spot the tree only covers in part says how much, one it cannot reach says so', () => {
  const tree = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'a4_roxanne_tree.json'), 'utf8')).tree;
  const planText = fs.readFileSync(path.join(fixtures, 'a4_roxanne.line'), 'utf8');
  const html = draw(reportModel({ planText, reportName: 'a4_roxanne_prove.txt', tree, treeStatus: 'done' })).html;
  const rows = html.split('<li class="steer-item').slice(1);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.match(row, /<details class="route-how" data-how="[^"]*"><summary><span class="how-title">How you get here<\/span><span class="how-sub"[^>]*>[^<]+<\/span><\/summary>/, plain(row).slice(0, 60));
  }
  assert.match(plain(rows[0]), /How you get hereMost likely route, 26% of the ways in\. The tree follows 5\.0% of fights here \(the report counts 18\.7%\)\./);
  assert.match(plain(rows[1]), /How you get hereMost likely route, 92% of the ways in\. The tree follows 1\.3% of fights here \(the report counts 18\.1%\)\./);
  assert.match(plain(rows[3]), /How you get hereThe only route\./, 'the spot whose words are the tree\'s own needs no coverage');
  // the spot's chips: the boost of every stat is one
  assert.match(plain(rows[0]), /Carracosta \+1 all stats/);
  assert.ok(!/atk \+1/.test(plain(rows[0])));

  // the way in of the top row: a block per turn, 18 of them; the first is turn 1 of the fight, as the coordinator wrote it
  const top = rows[0].slice(rows[0].indexOf('<ul class="way">'), rows[0].indexOf('</ul>'));
  assert.equal((top.match(/<li class="way-turn[ "]/g) || []).length, 18);
  // the send-in after Octillery faints is the same game turn as the step before it: one "17", and the send-in is labelled as such
  assert.equal((top.match(/class="way-no">17</g) || []).length, 1);
  const sendIn = top.slice(top.lastIndexOf('<li class="way-turn'));
  assert.ok(sendIn.startsWith('<li class="way-turn way-more"><span class="way-no"></span><div class="way-head">'));
  assert.ok(sendIn.includes(wayLink(52, 53).replace('>line', '>send-in, line')));
  assert.ok(sendIn.includes('<span>You send Hitmonlee.</span>'));
  assert.ok(!top.slice(0, top.lastIndexOf('<li class="way-turn')).includes('way-more'), 'no other step is a continuation');
  const flat = top.replace(/<span class="nowrap">(.*?)<\/span>/g, '$1');
  assert.ok(flat.startsWith(`<ul class="way"><li class="way-turn"><span class="way-no">1</span><div class="way-head"><span class="way-matchup"><b>Hitmonlee</b> vs <b>Bisharp</b></span>${wayLink(26, 27)}</div>`));
  assert.ok(flat.includes('<span>Hitmonlee: Double Kick, 48-60 x2</span>'));
  assert.ok(flat.includes('<span class="way-faint">Bisharp faints.</span><span> Roxanne sends Solrock.</span>'));
  assert.ok(flat.includes('<span>You switch to Linoone-Galar.</span>'));
  assert.ok(flat.includes('<span>Solrock: Psycho Cut, fails</span>'));
  // turn 4: HP when it is not full (muted), the foe's stat stage in muted parentheses, the stage a move leaves it at
  assert.ok(flat.includes('<b>Linoone-Galar</b> <span class="muted nowrap">39-45 HP</span> vs <b>Solrock</b> <span class="muted nowrap">(Atk -1)</span>'));
  assert.ok(flat.includes('<span>Linoone-Galar: Baby-Doll Eyes, Solrock Atk -2</span>'));
  assert.ok(flat.includes('<span>Solrock: Rock Slide (84%; Psycho Cut 16%), 13-16</span>'));
  assert.ok(!/AI picks|me first/.test(top));

  // a spot the tree does not reach has a line that says so and no dropdown
  const reduced = JSON.parse(JSON.stringify(tree));
  reduced.goals = reduced.goals.filter(goal => goal.foe.name !== 'Lunatone');
  const none = draw(reportModel({ planText, reportName: 'a4_roxanne_prove.txt', tree: reduced, treeStatus: 'done' })).html;
  const lunatone = none.split('<li class="steer-item').slice(1).find(row => plain(row).includes('Hitmonlee fainted vs Lunatone'));
  assert.ok(!/<details class="route-how"/.test(lunatone));
  assert.match(plain(lunatone), /the branch tree does not reach this spot: each single way here is rarer than 0\.1% of fights, but together they are [\d.]+%/);
});

test('infoview: sampled routes: a spot the tree follows too little of shows a sampled fight, and so does each death cause of a sampled report', () => {
  const planText = fs.readFileSync(path.join(fixtures, 'singles_ways.line'), 'utf8');
  const html = draw(reportModel({ planText, reportName: 'singles_ways.txt', treeStatus: 'none' })).html;
  const spot = plain(html.split('<li class="steer-item')[1]);
  assert.match(spot, /How you get hereOne sampled fight, the most common way \([\d.]+% of them\)\./);
  assert.match(spot, /Houndoom: Foul Play, \d+/);
  const causes = html.slice(html.indexOf('Most likely causes'));
  assert.match(plain(causes).replace(/\u00a0/g, ' '), /Salazzle: Glalie Freeze-Dry, turn \d+line 19How it happensOne sampled fight/);
  assert.match(plain(causes), /Salazzle faints\./);
});

test('infoview: the tree\'s routes stay where it follows enough of a spot, a sampled one replaces them where it does not', () => {
  const { parseReport } = require('../../src/core/report');
  const planText = fs.readFileSync(path.join(fixtures, 'a4_roxanne.line'), 'utf8');
  const { tree } = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'a4_roxanne_tree.json'), 'utf8'));
  const modelWith = share => {
    const report = parseReport(fs.readFileSync(path.join(fixtures, 'a4_roxanne_prove.txt'), 'utf8'));
    const item = report.steer[0];
    if (share) item.share = { text: `${100 * share}%`, value: share, bound: '' };
    item.ways = [{ share: { text: '60.0%', value: 0.6 }, turns: [{ turn: 1, us: [{ name: 'Hitmonlee', hp: 'full' }], them: [{ name: 'Bisharp', hp: 'full' }], caseLine: 27, sendIn: false, action: 'Double Kick', events: ['Hitmonlee Double Kick 50'] }] }];
    const good = { version: 1, text: planText, report, tree, finishedAt: 1, seconds: 1, args: [] };
    return buildViewModel({ fileName: 'a4.line', lines: splitLines(planText), documentVersion: 1, state: { status: 'done', version: 1, text: planText, mode: 'text', report, tree, treeStatus: 'done', good }, cursorLine: 0 }).steer[0];
  };
  const enough = modelWith(null);
  assert.equal(enough.routesSampled, false);
  assert.ok(enough.routes[0].turns.length > 1, 'the tree\'s route');
  const little = modelWith(0.9);
  assert.equal(little.routesSampled, true);
  assert.deepEqual(little.routes.map(route => route.shareText), ['60.0%']);
});

test('infoview: an open spot of a double battle shows each AI mon\'s picks (from the report; doubles have no tree)', () => {
  const { parseReport } = require('../../src/core/report');
  const planText = fs.readFileSync(path.join(fixtures, 'ginamia_doubles.line'), 'utf8');
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'ginamia_doubles_prove.txt'), 'utf8'));
  const state = { status: 'done', version: 1, text: planText, mode: 'text', report, tree: null, treeStatus: 'none', treeNote: '', good: { version: 1, text: planText, mode: 'text', report, tree: null, treeSeconds: null, finishedAt: 1, seconds: 1, args: [] } };
  const { html } = draw(buildViewModel({ fileName: 'ginamia_doubles.line', lines: splitLines(planText), documentVersion: 1, state }));
  const text = plain(html);
  assert.match(text, /Dedenne picks: Dazzling Gleam 68%, Electroweb 32%/);
  assert.match(text, /Clefairy picks: Follow Me 50%, Helping Hand 50%/);
});

test('infoview: a gauntlet shows one chip per fight under the summary, and every trainer in the title', () => {
  const { parseReport } = require('../../src/core/report');
  const planText = fs.readFileSync(path.join(fixtures, 'gauntlet.line'), 'utf8');
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'gauntlet_prove.txt'), 'utf8'));
  const state = { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, mode: 'text', finishedAt: 1, seconds: 1, args: ['--sample'] } };
  const { html } = draw(buildViewModel({ fileName: 'gauntlet.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 0 }));
  const fights = html.slice(html.indexOf('<div class="chips gauntlet">'));
  assert.ok(html.includes('<div class="chips gauntlet">'), 'the fight chips');
  assert.ok(plain(fights).startsWith('1. Winstrate Victor100.0%won2. Winstrate Victoria0%won'), plain(fights).slice(0, 120));
  assert.ok(plain(html).includes('Winstrate Victor &gt; Winstrate Victoria'), 'the title names both trainers');
  assert.ok(!plain(html).includes('gauntlet: Winstrate'), 'the raw line is not a footer note');
});

test('infoview: the flowchart is the last section; a click on a branch goes on, one on a passed box goes back', () => {
  const { html, click, posted } = draw(richModel());
  assert.ok(html.indexOf('data-section="flow"') > html.indexOf('data-section="cases"'));
  const flow = html.slice(html.indexOf('data-section="flow"'));
  assert.ok(!/ style="/.test(flow), 'the page has no inline styles (CSP)');
  assert.match(plain(flow), /turns 1-4.*Masquerain vs Kubfu/s);
  const key = richModel().flow.levels[0].branches.find(branch => branch.opens).key;
  click({ action: 'flow-go', key });
  assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1))), { type: 'flow', path: [key] });
  click({ action: 'flow-likeliest' });
  assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1))), { type: 'flow', path: [], likeliest: true });
});

test('infoview: the way through the flowchart is kept per document, and a message that is no path is ignored', async () => {
  const { makeVscode, installVscode } = require('./vscode-stub');
  const restore = installVscode(makeVscode());
  delete require.cache[require.resolve('../../src/infoview')];
  const { Infoview } = require('../../src/infoview');
  restore();
  delete require.cache[require.resolve('../../src/infoview')];
  const infoview = new Infoview({ extensionUri: {}, service: {} });
  infoview.buildModel = () => {
    const flow = infoview.flows.get(infoview.documentUri);
    // what buildViewModel answers: the path it was given, or the likeliest way on from it
    return { flow: { levels: [], path: flow.likeliest ? [...flow.path, 'next', 'end'] : flow.path } };
  };
  infoview.documentUri = 'file:///a.line';
  await infoview.onMessage({ type: 'flow', path: ['first'] });
  assert.deepEqual(infoview.flows.get('file:///a.line').path, ['first']);
  await infoview.onMessage({ type: 'flow', path: ['first'], likeliest: true });
  assert.deepEqual(infoview.flows.get('file:///a.line'), { path: ['first', 'next', 'end'] });
  infoview.documentUri = 'file:///b.line';
  await infoview.onMessage({ type: 'flow', path: [] });
  await infoview.onMessage({ type: 'flow', path: 'first' });
  await infoview.onMessage({ type: 'flow', path: [1] });
  assert.deepEqual(infoview.flows.get('file:///b.line').path, []);
  assert.deepEqual(infoview.flows.get('file:///a.line').path, ['first', 'next', 'end']);
});
