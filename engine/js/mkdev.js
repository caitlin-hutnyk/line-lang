#!/usr/bin/env node
// Writes engine/build/prove_dev.js: tool/checker/prove.js plus the phase-1 engine hook (hookSource), with paths pointing back at tool/checker.
// Until the hook lands in prove.js itself (after line-checker-speed merges), checker runs on the engine go through this copy:
//   RNB_ENGINE=shadow tools/node/bin/node engine/build/prove_dev.js plan.line --eps 1e-3 --jobs 1
'use strict';
const fs = require('fs'), path = require('path');
const REPO = path.join(__dirname, '..', '..'), CK = path.join(REPO, 'tool', 'checker');

// the hook itself (what goes into prove.js): a binding for engine/js/checker_run.js, run() -> run0() + a wrapper, and the facade at the restore line
function hookSource(src) {
  const one = (a, b) => { const n = src.split(a).length - 1; if (n !== 1) throw new Error(`prove.js hook: expected one "${a.slice(0, 60)}", found ${n}`); src = src.replace(a, b); };
  one('function run(snap, hp, tape, rollv, wantSnap) {', `// ---------- C++ engine (engine/, docs/design/fast_engine.md): RNB_ENGINE=1 runs what it can on the engine, RNB_ENGINE=shadow runs both and compares;
// off when unset or 0. Fights it cannot run (and a missing build) run on JS with a one-line notice (engineNotice) ----------
const ENGON = !!process.env.RNB_ENGINE && process.env.RNB_ENGINE !== '0'; let ENG = null, ENGERR = '';
if (ENGON) try { ENG = require(path.join(ROOT, '..', 'engine', 'js', 'checker_run.js')).bind({src: __filename, ROOT, S, SN, R, AI, Stop, line,
  choose: (...a) => choose(...a), chanceLabel: (...a) => chanceLabel(...a), readsHP: o => readsHP(o),
  get POS() { return POS; }, get REC() { return REC; }, get EV() { return EV; }, get ACTED() { return ACTED; }, get FRD() { return FRD; }, get RUNS() { return RUNS; }, set RUNS(v) { RUNS = v; },
  get INERT() { return INERT; }, get PINCH() { return PINCH; }, get HALF() { return HALF; }, get QUART() { return QUART; }, get PLAN() { return PLAN; }, get MODE() { return MODE; }, get DBL() { return DBL; }});
} catch (e) { ENGERR = 'not built (' + String(e.message).split('\\n')[0].slice(0, 100) + '); build it with: cd engine && make'; }
const engineNotice = () => (!ENGON ? '' : ENGERR ? \`(engine: \${ENGERR}; this check runs on JS)\` : ENG.notice());
let ENGRUN = false;
function run(snap, hp, tape, rollv, wantSnap) { return ENG ? ENG.run(run0, snap, hp, tape, rollv, wantSnap, v => { ENGRUN = v; }) : run0(snap, hp, tape, rollv, wantSnap); }
function run0(snap, hp, tape, rollv, wantSnap) {`);
  // replay() (the --tree path describer) reads the full battle log and the battle object after run(): it runs on JS
  for (const RP of ['const r = run(snap, hp, tape, rollv || new Map(), wantSnap); return Object.assign(r, {log: BAT.log']) if (src.includes(RP)) one(RP, RP.replace('const r = run(', 'const r = run0('));
  // the restore statement: the merged form (restoreFast + ps), the line-checker-speed form, or the old line-planner form
  const R1 = 'let ps; if (FASTRS) { BAT = SN.restoreFast(snap); ps = SN.template(snap).b; } else {', R2 = 'if (FASTRS) BAT = SN.restoreFast(snap); else {', R3 = 'BAT = SN.restore(Object.assign({}, ps, {log: ps.log.slice()}));';
  if (src.includes(R1)) one(R1, 'let ps; if (ENGRUN && (BAT = ENG.open(snap, hp))) ps = BAT.psLike; else if (FASTRS) { BAT = SN.restoreFast(snap); ps = SN.template(snap).b; } else {');
  else if (src.includes(R2)) one(R2, 'if (ENGRUN && (BAT = ENG.open(snap, hp))) {} else if (FASTRS) BAT = SN.restoreFast(snap); else {');
  else one(R3, 'BAT = (ENGRUN && ENG.open(snap, hp)) || SN.restore(Object.assign({}, ps, {log: ps.log.slice()}));');
  // the notice, once per request: the server (before the work starts) and a direct run
  const S1 = "if (DBL && !opts.prove && mode !== 'any') return w('RESAMPLE\\n');";
  if (src.includes(S1)) one(S1, S1 + " { const n = engineNotice(); if (n) w(n + '\\n'); }");
  const M1 = "(async () => { const n = +arg('repeat', 1), m = +arg('mode2', 0);";
  if (src.includes(M1)) one(M1, "{ const n = engineNotice(); if (n) process.stdout.write(n + '\\n'); } " + M1);
  return src;
}
function devCopy(src, ck = CK) {   // the same file run from engine/build: relative requires and __dirname point at tool/checker
  return src.replace(/require\('\.\//g, `require(${JSON.stringify(ck + '/')} + '`).replace(/__dirname/g, JSON.stringify(ck));
}
// mkdev.js [--src prove.js --ck tool/checker dir --out file]: another checkout's prove.js (e.g. a branch exported with git archive)
// mkdev.js --apply: put the hook into tool/checker/prove.js itself (once line-checker-speed has merged; refuses a file that already has it)
if (require.main === module && process.argv.includes('--apply')) {
  const f = path.join(CK, 'prove.js'), src = fs.readFileSync(f, 'utf8');
  if (src.includes('engine/js/checker_run') || src.includes("'engine', 'js', 'checker_run.js'")) { console.log('prove.js already has the engine hook'); process.exit(0); }
  fs.writeFileSync(f, hookSource(src)); console.log('hooked ' + path.relative(REPO, f)); process.exit(0);
}
if (require.main === module) {
  const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
  const ck = path.resolve(arg('ck', CK)), out = path.resolve(arg('out', path.join(__dirname, '..', 'build', 'prove_dev.js')));
  fs.mkdirSync(path.dirname(out), {recursive: true});
  fs.writeFileSync(out, devCopy(hookSource(fs.readFileSync(path.resolve(arg('src', path.join(ck, 'prove.js'))), 'utf8')), ck));
  console.log('wrote ' + out);
}
module.exports = {hookSource, devCopy};
