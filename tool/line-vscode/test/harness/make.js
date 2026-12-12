'use strict';

/*
 * Builds a self-contained page that renders the infoview outside an editor (for looking at the layout):
 *   node test/harness/make.js   ->  test/.tmp/harness/index.html
 * It runs the real view-model code on the fixtures and stubs the few VS Code pieces the page needs
 * (acquireVsCodeApi, the theme variables). Dark and light themes can be switched on the page.
 */

const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');

const root = path.resolve(__dirname, '..', '..');
const fixtures = path.join(root, 'test', 'fixtures');
const planText = fs.readFileSync(path.join(fixtures, 'brawly.line'), 'utf8');
const lines = splitLines(planText);
const treeJson = JSON.parse(fs.readFileSync(path.join(fixtures, 'brawly_tree.json'), 'utf8'));
const textReport = parseReport(fs.readFileSync(path.join(fixtures, 'brawly_prove.txt'), 'utf8'));
const typoReport = parseReport(fs.readFileSync(path.join(fixtures, 'err_typo_case_mon.txt'), 'utf8'));

const finishedAt = Date.now();
const good = (extra) => ({ version: 3, text: planText, finishedAt, seconds: 3.2, args: [], ...extra });
const treeState = { status: 'done', version: 3, text: planText, mode: 'tree', report: parseReport(''), tree: treeJson, good: good({ mode: 'tree', report: parseReport(''), tree: treeJson }) };
const textState = { status: 'done', version: 3, text: planText, mode: 'text', report: textReport, good: good({ mode: 'text', report: textReport, tree: null }) };
const typoText = planText.replace('Masquerain any vs Kubfu', 'Masquerian any vs Kubfu');
const brokenState = { ...textState, version: 4, text: typoText, report: typoReport };

const base = { fileName: 'brawly.line', lines, documentVersion: 3 };

/** Real output of the v2 checker (if lines, helpers, events, -> steer) for the plans next to it. */
const v2Scenario = (treeName, planName, cursorLine) => {
  const v2Text = fs.readFileSync(path.join(fixtures, planName), 'utf8');
  const v2Tree = require('../../src/core/tree').parseTreeOutput(fs.readFileSync(path.join(fixtures, treeName), 'utf8')).tree;
  const v2Lines = splitLines(v2Text);
  const state = { status: 'done', version: 3, text: v2Text, mode: 'tree', report: parseReport(''), tree: v2Tree, good: good({ text: v2Text, mode: 'tree', report: parseReport(''), tree: v2Tree }) };
  const model = extra => buildViewModel({ fileName: planName, lines: v2Lines, documentVersion: 3, state, cursorLine, ...extra });
  return { closed: model({}), open: model({ expanded: new Set(v2Tree.nodes.slice(0, 40).map(node => node.key)) }) };
};

/** A case that matches a spot but cannot act: the card, the table cells, the problems box. `contract` is the tree with the fields the checker adds. */
const blockedScenario = (contract, edit) => {
  const fixture = require('../unit/blocked-fixture');
  const tree = contract ? fixture.contractTree() : fixture.realTree();
  const documentLines = edit ? edit(splitLines(fixture.planText)) : splitLines(fixture.planText);
  const model = extra => buildViewModel({ fileName: 'brawly2.line', lines: documentLines, documentVersion: 3, state: fixture.stateFor(tree), cursorLine: 0, ...extra });
  return { closed: model({}), open: model({ expanded: new Set(tree.nodes.slice(0, 40).map(node => node.key)) }) };
};

/** A plan whose only steer is a `-> steer` case (planned): the planned list under its line, nothing unplanned. */
const plannedScenario = () => {
  const planned = require('../unit/planned-fixture');
  const fixture = require('../unit/blocked-fixture');
  const model = buildViewModel({ fileName: 'brawly2.line', lines: splitLines(planned.planText), documentVersion: 3, state: fixture.stateFor(planned.plannedContractTree(), planned.planText), cursorLine: 23 });
  return { closed: model };
};

/** A case that can spend the PP a `save:` line keeps back: the warning with its line and the save: line as links (real text report). */
const saveScenario = () => {
  const planText = fs.readFileSync(path.join(fixtures, 'save_demo.line'), 'utf8');
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'save_demo_prove.txt'), 'utf8'));
  const state = { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, mode: 'text', finishedAt: Date.now(), seconds: 3.2, args: [] } };
  return { closed: buildViewModel({ fileName: 'save_demo.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 8 }) };
};

const scenarios = {
  'save: a case that can spend the PP a save: line keeps back (warning)': saveScenario(),
  'steer: only planned steers (a -> steer case)': plannedScenario(),
  'blocked: a case matches but cannot act (checker fields: lines, case that fits, move button)': blockedScenario(true),
  'blocked: the case to move has lines under it (no button, says why)': blockedScenario(true, documentLines => [...documentLines.slice(0, 19), '  if flinched -> Gust', ...documentLines.slice(19)]),
  'blocked: a checker without the new fields (only the reason)': blockedScenario(false),
  'v2 tree: her real line (routes to each goal)': v2Scenario('brawly_route_tree.json', 'brawly_route.line', 12),
  'v2 tree: sandbox plan (one if line)': v2Scenario('brawly_v2_tree.json', 'brawly_v2.line', 12),
  'v2 tree: rich plan (helper, events, steer)': v2Scenario('brawly_v2_rich_tree.json', 'brawly_v2_rich.line', 6),
  'tree: cursor on case 13': { closed: buildViewModel({ ...base, state: treeState, cursorLine: 12 }), open: buildViewModel({ ...base, state: treeState, cursorLine: 12, expanded: new Set(['k2']) }) },
  'tree: cursor elsewhere': { closed: buildViewModel({ ...base, state: treeState, cursorLine: 2 }) },
  'text report (older checker or doubles)': { closed: buildViewModel({ ...base, state: textState, cursorLine: 14 }) },
  'plan error while typing': { closed: buildViewModel({ ...base, lines: splitLines(typoText), documentVersion: 4, state: brokenState, cursorLine: 12 }) },
  'running': { closed: buildViewModel({ ...base, state: { ...treeState, status: 'running', waiting: true }, cursorLine: 12 }) }
};

const dark = `--vscode-font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; --vscode-font-size: 13px; --vscode-editor-font-family: Menlo, Monaco, monospace;
--vscode-foreground:#cccccc; --vscode-editor-background:#1f1f1f; --vscode-descriptionForeground:#9d9d9d; --vscode-widget-border:#454545; --vscode-panel-border:#2b2b2b;
--vscode-editorWidget-background:#202020; --vscode-textLink-foreground:#4daafc; --vscode-focusBorder:#0078d4; --vscode-button-background:#0078d4; --vscode-button-foreground:#ffffff;
--vscode-button-secondaryBackground:#313131; --vscode-button-secondaryForeground:#cccccc; --vscode-button-hoverBackground:#026ec1; --vscode-button-secondaryHoverBackground:#3c3c3c;
--vscode-errorForeground:#f85149; --vscode-editorError-foreground:#f14c4c; --vscode-editorWarning-foreground:#cca700; --vscode-testing-iconPassed:#73c991;
--vscode-badge-background:#616161; --vscode-badge-foreground:#ffffff; --vscode-list-hoverBackground:#2a2d2e; --vscode-list-activeSelectionBackground:#04395e; --vscode-list-activeSelectionForeground:#ffffff;
--vscode-inputValidation-errorBackground:#5a1d1d; --vscode-inputValidation-errorBorder:#be1100; --vscode-inputValidation-warningBackground:#352a05; --vscode-inputValidation-warningBorder:#9d8400;
--vscode-textBlockQuote-background:#2a2a2a; --vscode-toolbar-hoverBackground:#5a5d5e50;`;
const light = `--vscode-font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; --vscode-font-size: 13px; --vscode-editor-font-family: Menlo, Monaco, monospace;
--vscode-foreground:#3b3b3b; --vscode-editor-background:#ffffff; --vscode-descriptionForeground:#717171; --vscode-widget-border:#c8c8c8; --vscode-panel-border:#e5e5e5;
--vscode-editorWidget-background:#f8f8f8; --vscode-textLink-foreground:#005fb8; --vscode-focusBorder:#005fb8; --vscode-button-background:#005fb8; --vscode-button-foreground:#ffffff;
--vscode-button-secondaryBackground:#e5e5e5; --vscode-button-secondaryForeground:#3b3b3b; --vscode-button-hoverBackground:#0258a8; --vscode-button-secondaryHoverBackground:#cccccc;
--vscode-errorForeground:#a1260d; --vscode-editorError-foreground:#e51400; --vscode-editorWarning-foreground:#bf8803; --vscode-testing-iconPassed:#388a34;
--vscode-badge-background:#cccccc; --vscode-badge-foreground:#3b3b3b; --vscode-list-hoverBackground:#f2f2f2; --vscode-list-activeSelectionBackground:#e4e6f1; --vscode-list-activeSelectionForeground:#000000;
--vscode-inputValidation-errorBackground:#f2dede; --vscode-inputValidation-errorBorder:#be1100; --vscode-inputValidation-warningBackground:#f6f5d2; --vscode-inputValidation-warningBorder:#b89500;
--vscode-textBlockQuote-background:#f0f0f0; --vscode-toolbar-hoverBackground:#b8b8b850;`;

const css = fs.readFileSync(path.join(root, 'media', 'infoview.css'), 'utf8');
const script = fs.readFileSync(path.join(root, 'media', 'infoview.js'), 'utf8');

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Line infoview harness</title>
<style>
body.dark { ${dark} background: #1f1f1f; }
body.light { ${light} background: #ffffff; }
#bar { position: fixed; z-index: 10; top: 0; left: 0; right: 0; display: flex; gap: 8px; align-items: center; padding: 6px 10px; font: 12px sans-serif; background: #333; color: #ddd; }
#bar select, #bar button { font: inherit; }
#frame { margin-top: 38px; max-width: 520px; }
${css}
</style></head>
<body class="dark">
<div id="bar"><label>scenario <select id="scenario"></select></label><label><input type="checkbox" id="theme"> light</label><span id="log"></span></div>
<div id="frame"><div id="app"></div></div>
<script>
const SCENARIOS = ${JSON.stringify(scenarios)};
const sent = [];
let current = null, opened = false;
window.acquireVsCodeApi = () => ({
  getState: () => null, setState: () => {},
  postMessage: message => {
    if (message.type === 'ready') return send();
    sent.push(message);
    document.getElementById('log').textContent = 'sent: ' + JSON.stringify(message);
    if (message.type === 'toggle') { opened = !opened; send(); }
  }
});
function send() {
  const scenario = SCENARIOS[current];
  const model = (opened && scenario.open) ? scenario.open : scenario.closed;
  window.postMessage({ type: 'model', model }, '*');
}
const select = document.getElementById('scenario');
for (const name of Object.keys(SCENARIOS)) select.add(new Option(name, name));
select.onchange = () => { current = select.value; opened = false; send(); };
document.getElementById('theme').onchange = event => { document.body.className = event.target.checked ? 'light' : 'dark'; };
current = select.value;
</script>
<script>${script}</script>
<script>send();</script>
</body></html>
`;

const out = path.join(root, 'test', '.tmp', 'harness');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'index.html'), page);
console.log(`wrote ${path.join(out, 'index.html')} (${Object.keys(scenarios).length} scenarios)`);
