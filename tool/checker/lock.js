// One checker run at a time on this machine (RNB_PROVE_SLOTS; big machines get 2-3) (six at once forced a reboot, 2026-11-24), at low priority, with at most two warm servers.
// Plus one slot only for the editor (RNB_PROVE_INTERACTIVE, set by tool/line-vscode): a person's checks never queue behind agents' and batch runs
// (edits waited 60-100 s behind other sessions, 2026-11-27); two editor checks at once still take turns on it.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), SLOTS = Math.max(1, +process.env.RNB_PROVE_SLOTS || Math.min(3, Math.floor(os.cpus().length / 6), Math.floor(os.totalmem() / 12e9))), UI = !!process.env.RNB_PROVE_INTERACTIVE, FS_ = UI ? [path.join(os.tmpdir(), 'rnbprove.lock.ui')] : Array.from({length: SLOTS}, (_, i) => path.join(os.tmpdir(), 'rnbprove.lock' + (i || ''))), P = path.join(os.tmpdir(), 'rnbprove.pids');
const alive = p => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const nap = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Worker threads for one checker run: the machine's cores split between the lock slots, 2..8 (12 cores, 2 slots: 6). RNB_PROVE_JOBS overrides.
exports.SLOTS = SLOTS; exports.jobs = () => Math.max(1, +process.env.RNB_PROVE_JOBS || (UI ? Math.max(2, Math.min(10, os.cpus().length - 2)) : Math.max(2, Math.min(8, Math.floor(os.cpus().length / SLOTS)))));   // the editor's server: cores less two
// A warm server exits after a request once its memory passes this (it used to be a fixed 1.2 GB, calibrated for 4 workers; Brawly passed
// it on every request, so every save restarted the server). V8 keeps freed pages, so RSS stays well above the live heaps (~150 MB a worker).
// the editor's own server gets more room (a quarter of RAM, at most 8 GB): one editor check runs at a time, and over the cap a server retires
// after every request, so each save paid ~30 s reloading its cache (Caitlin's brawly2 at 40 turns: 4.6 GB, 2026-11-28)
exports.memCap = jobs => { const base = (0.6 + 0.3 * jobs) * 1e9; return UI ? Math.max(base, Math.min(8e9, os.totalmem() / 4)) : base; };
exports.nice = () => { if (UI) return; try { os.setPriority(0, 10); } catch (e) {} };   // the editor's checks run before batch work
exports.take = () => { if (process.env.RNB_PROVE_NOLOCK) return; let said = 0, F = null;
  while (!F) { for (const f of FS_) { try { fs.writeFileSync(f, String(process.pid), {flag: 'wx'}); F = f; break; } catch (e) { let p = 0; try { p = +fs.readFileSync(f, 'utf8'); } catch (e2) { continue; }
      if (p && !alive(p)) try { fs.unlinkSync(f); } catch (e2) {} } }
    if (!F) { if (!said++) process.stderr.write(UI ? '(waiting: the previous editor check is still running)\n' : '(waiting: another checker run is going on this machine)\n'); nap(200); } }
  process.env.RNB_PROVE_NOLOCK = '1'; process.on('exit', () => { try { if (+fs.readFileSync(F, 'utf8') === process.pid) fs.unlinkSync(F); } catch (e) {} }); for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGALRM']) try { process.on(s, () => process.exit(130)); } catch (e) {} };
// a new server retires the oldest so at most `max` stay warm. The editor's servers (RNB_PROVE_INTERACTIVE) keep their own list, so other sessions'
// servers never shut one down mid-check; and only a PID that still runs prove.js is ever retired: a recycled PID left in the list can be any
// process (a Claude session got SIGTERMed, 2026-11-27). On Windows there is no ps, so the old behaviour stays there.
const isServer = p => { if (process.platform === 'win32') return true; try { return /prove\.js/.test(require('child_process').execFileSync('ps', ['-o', 'command=', '-p', String(p)], {encoding: 'utf8'})); } catch (e) { return false; } };
exports.register = (max = 2) => { const PF = UI ? path.join(os.tmpdir(), 'rnbprove.ui.pids') : P, cap = UI ? 2 : max; let l = [];
  try { l = fs.readFileSync(PF, 'utf8').split(/\s+/).map(Number).filter(p => p && p !== process.pid && alive(p) && isServer(p)); } catch (e) {}
  while (l.length >= cap) { try { process.kill(l.shift()); } catch (e) {} } fs.writeFileSync(PF, [...l, process.pid].join('\n')); };
