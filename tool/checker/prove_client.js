// tool/checker/prove <plan.json> [--ai any|model] [--set key=json]: asks the warm prover server, starting it if needed.
// The socket name hashes the box file and the code's modification times, so a changed box or engine gets a fresh server.
'use strict';
const fs = require('fs'), path = require('path'), net = require('net'), os = require('os'), cp = require('child_process');
if (!process.argv[2] || /^-/.test(process.argv[2])) { console.log('usage: tool/checker/prove x.line [--final | --try ["A vs X"] | --tree [--json] | --prove | --sample | --ai any | -v]   (see docs/reference/checker.md)'); process.exit(0); }
const A = process.argv.slice(2), root = path.join(__dirname, '../..'), LINE = /\.line$/.test(A[0]), plan = LINE ? require('./line').parse(fs.readFileSync(A[0], 'utf8')) : JSON.parse(fs.readFileSync(A[0], 'utf8')); 
A.forEach((a, i) => { if (a === '--set') { const j = A[i + 1].indexOf('='); plan[A[i + 1].slice(0, j)] = JSON.parse(A[i + 1].slice(j + 1)); } });
const g = (k, d) => { const i = A.indexOf('--' + k); return i < 0 || (k === 'try' && (!A[i + 1] || /^-/.test(A[i + 1]))) ? d : A[i + 1]; }, opts = {pop: A.includes('--pop') ? 'only' : undefined, ms: g('ms') ? +g('ms') : A.includes('--final') ? 30000 : undefined, se: g('se') ? +g('se') : A.includes('--final') ? 0.0002 : undefined, islands: g('islands') ? +g('islands') : undefined, popn: g('popn') ? +g('popn') : undefined, seed: g('seed') ? +g('seed') : undefined, ways: A.includes('--ways') || undefined, ai: g('ai', 'model'), eps: +g('eps', A.includes('--final') ? 1e-5 : LINE ? 1e-3 : 1e-6), try: A.includes('--try') ? g('try', 'top') : undefined, stop: A.includes('--full') ? 2 : +g('stop', 0.05), n: +g('n', A.includes('--final') ? 4000 : 400), json: A.includes('--json'), v: A.includes('-v'), tree: A.includes('--tree'), exact: A.includes('--tree') && A.includes('--prove') || undefined, ways: A.includes('--ways'), file: LINE ? A[0] : null};
// turns per fight: --horizon, else the file's turns: header, else 40 for a .line file (a six-mon fight with pivots runs past 20; Brawly needs ~30, 2026-11-28)
const HZ = g('horizon') || (plan.horizon ? String(plan.horizon) : LINE ? '40' : null);
let SAMPLE = !A.includes('--tree') && !A.includes('--pop') && (A.includes('--sample') || (LINE && (plan.fights || []).length > 1) || (LINE && A.includes('--try') && !A.includes('--prove')) || (LINE && (plan.cases.some(c => c.our.length > 1 || c.foes.length > 1) && !A.includes('--prove') && opts.ai !== 'any'))); opts.prove = A.includes('--prove') || opts.ai === 'any' || A.includes('--json') || opts.tree; opts.budget = opts.prove || A.includes('--try') ? 0 : A.includes('--final') ? 12e4 : 3e4;   // doubles: sampled fights; singles: exhaustive. --prove / --sample override
const ms = f => { try { return f + fs.statSync(f).mtimeMs; } catch (e) { return f; } };
const js = d => fs.readdirSync(d).filter(f => f.endsWith('.js')).map(f => ms(path.join(d, f)));
const box = require('./line').resolvePaths(plan, A[0], root);
if (!box) { console.error('ERROR box file not found: ' + plan.box + ' (looked in the plan\'s folder, the folders above it and ' + root + ')'); process.exit(1); }
// the editor (RNB_PROVE_INTERACTIVE) runs on the engine when it is built on this device (./setup) and still matches the sources: a build
// a pull moved past is rebuilt here first (no downloads; about 30 s), and if that fails this check runs on the JS path, same answers
// (engine/js/build.js). RNB_ENGINE=0 keeps it on JS.
if (!process.env.RNB_ENGINE) { try { const EB = require(path.join(root, 'engine', 'js', 'build.js')), st = EB.status(); if (st.ok) process.env.RNB_ENGINE = '1';
  else if (st.state === 'stale') { const r = EB.ensure({log: m => process.stderr.write('engine: ' + m + '\n')}); if (r.ok) process.env.RNB_ENGINE = '1'; else process.stderr.write('engine: the rebuild failed (' + r.error + '); this check runs on the JS path\n'); } }
  catch (e) { process.stderr.write('engine: could not check the build (' + e.message + '); this check runs on the JS path\n'); } }
// RNB_ENGINE=1 (engine/; on when it is built, RNB_ENGINE=0 for the JS path): a server of its own, restarted when the engine's code or build changes
const ENG = process.env.RNB_ENGINE && process.env.RNB_ENGINE !== '0' ? 'e' + String(process.env.RNB_ENGINE).replace(/[^a-z0-9]/gi, '') + '-' : '', ed = path.join(root, 'engine');
// sampled fights are played on the engine by the same server (pop.js); a plan it cannot play answers RESAMPLE and goes to the JS sampler's own
// server. RNB_PROVE_JSSAMPLE=1 (tests): the JS sampler at once
if (SAMPLE && ENG && process.env.RNB_PROVE_JSSAMPLE !== '1') { opts.pop = 1; SAMPLE = false; }
// Windows pipe names are machine-wide, while a Unix socket lives in its temp folder (with the registry and the locks, lock.js): on
// Windows the temp folder goes into the name, so servers pair up with their folder the same way on both (and private TMP folders stay private)
const scope = process.platform !== 'win32' ? [] : [(() => { try { return fs.realpathSync.native(os.tmpdir()); } catch (e) { return os.tmpdir(); } })().toLowerCase()];
const h = require('crypto').createHash('md5').update([...scope, ms(box), ...js(__dirname), ...js(path.join(root, 'tool/sim')), ...js(path.join(root, 'tool/lib')),
  ...(ENG ? [...(fs.existsSync(path.join(ed, 'js')) ? js(path.join(ed, 'js')) : []), ms(path.join(ed, 'build/rnb_engine.node')), ms(path.join(ed, 'data/dex.json')), ms(path.join(ed, 'data/aidex.json'))] : [])].join()).digest('hex').slice(0, 12);
// the editor (RNB_PROVE_INTERACTIVE) gets servers of its own ("ui-"), registered apart (lock.js), so other sessions never shut them down
// the server's main-thread heap: at least the memory cap its guard retires it at (lock.js memCap; the editor's is RAM/4, up to 8 GB), so a
// big plan's request finishes and the guard retires the server after it, instead of V8's default ~4 GB heap killing it mid-request
const LK = require('./lock'), HEAPMB = Math.max(4096, Math.ceil(1.25 * LK.memCap(LK.jobs()) / 1048576));
let sock; const setSock = () => { const b = 'rnbprove-' + (process.env.RNB_PROVE_INTERACTIVE ? 'ui-' : '') + ENG + (HZ ? 'h' + HZ : '') + (SAMPLE ? 's-' : '') + h + '.sock'; sock = process.platform === 'win32' ? '\\\\.\\pipe\\' + b : path.join(os.tmpdir(), b); }; setSock(); let tries = 0, retried = 0;
process.stdout.on('error', () => process.exit(0));   // EPIPE: | head
// a server that dies before it answers (V8's heap limit on a big line, a crash) is started again and asked once more. The retry used to
// skip the start, so the client waited 40 s and said "server did not start" (Caitlin's editor server on brawly2, 2026-11-28)
const T0 = Date.now() - Math.round(process.uptime() * 1000);   // the player's time limit is the whole wait (pop.js passes)
function go() { const c = net.connect(sock).setEncoding('utf8').on('connect', () => c.write(JSON.stringify({plan, opts, t0: T0}) + '\n')); let first = true, fin = 0, got = 0; c.on('end', () => { if (!fin && !c.re) { if (!got && !retried) { retried = 1; tries = 0; return setTimeout(go, 400); } console.error('ERROR: the checker stopped before finishing; run the command again'); process.exitCode = 1; } }); c.on('data', x => { x = String(x); if (x.endsWith('\u0004')) { fin = 1; x = x.slice(0, -1); } if (!x) return;  if (first && String(x).startsWith('RESTART')) { c.re = 1; tries = 0; try { fs.unlinkSync(sock); } catch (e) {} setTimeout(go, 150); return; } if (/(^|\n)RESAMPLE\n/.test(String(x))) { c.removeAllListeners('data'); c.removeAllListeners('end'); if (!opts.pop) process.stdout.write('(too many branches to enumerate: sampled fights instead; --prove insists)\n'); SAMPLE = true; setSock(); tries = 0; return go(); } first = false; got = 1; process.stdout.write(x); });
  c.on('error', () => { if (!tries++) { try { fs.unlinkSync(sock); } catch (e) {} cp.spawn(process.execPath, ['--max-semi-space-size=64', '--max-old-space-size=' + HEAPMB, path.join(__dirname, 'prove.js'), '--serve', sock, ...(SAMPLE ? ['--sample'] : []), ...(HZ ? ['--horizon', HZ] : [])], {detached: true, stdio: 'ignore', windowsHide: true, env: Object.assign({}, process.env, {RNB_PROVE_INIT: JSON.stringify({plan})})}).unref(); }
    if (tries > 400) { console.error('server did not start'); process.exit(1); } setTimeout(go, 100); }); }
opts.quick = A.includes('--quick');   // coarse pass first, then the exact one (README)
require('./lock').take(); go();
