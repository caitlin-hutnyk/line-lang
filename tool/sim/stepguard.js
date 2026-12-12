'use strict';
// One-decision-per-call guard for the hand-played steppers (BUG-11, 2026-11-10; playtest-card skill).
// The steppers replay --do from the seed each call. Per (trainer, party, seed, start args, box) key we remember the decisions of the last
// accepted call (one small file per key in the OS temp dir, so parallel testers don't race).
// A call may add at most ONE decision beyond that (same or shorter = re-read; a new key starts at 0 or 1).
// BUG-110 (s26, rival testers): a call may not CHANGE a decision already played (peek at the outcome, then rewrite it). A decision the
// stepper refused (ERROR, nothing played) is undone by `undo()`, so a typo can be retyped. Branch restarts with a different earlier
// decision are an author's tool: RNB_REPLAY=1 skips every check and never OVERWRITES a seed's record (BUG-314: a branch replay recorded as played history made the main line's next call refuse);
// BUG-392: on a seed with no record yet, a replay creates it, so a replayed prefix can be continued one decision at a time.
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
let saved = null, createdByReplay = false;
// BUG-832: every refusal below prints the exact retry: the same command with RNB_FRESH=1 and ONE decision (never a bare refusal)
const q = s => /^[\w@%+=:,./-]+$/.test(s) ? s : '"' + String(s).replace(/"/g, '\\"') + '"';
function freshCmd(argv, list) {
  // BUG-903: a fight-local helper (step_r2.sh ...) exports RNB_HELPER_CMD='<helper as invoked, up to the seed>'; the retry is then the HELPER command, not a raw step2.js line
  if (process.env.RNB_HELPER_CMD) return 'RNB_FRESH=1 ' + process.env.RNB_HELPER_CMD + ' ' + q(list && list.length ? list[0] : '');
  const out = []; for (let i = 2; i < argv.length; i++) { if (argv[i] === '--do') { out.push('--do', q(list && list.length ? list[0] : '')); i++; } else out.push(q(argv[i])); }
  return 'RNB_FRESH=1 ' + path.basename(argv[1] || 'step.js') + ' ' + out.join(' ');
}   // {file, before} for undo()
function check(argv, reqs) {
  const list = Array.isArray(reqs) ? reqs.map(x => String(x).trim()) : null; let n = list ? list.length : reqs;
  const pick = k => { const i = argv.indexOf('--' + k); return i < 0 ? '' : argv[i + 1]; };
  const thens = argv.map((a, i) => a === '--then' ? argv[i + 1] : null).filter(Boolean);
  const keyObj = { script: path.basename(argv[1] || ''), trainer: argv[2], party: pick('party'), seed: pick('seed') || '1',
    start: pick('start'), startAi: pick('start-ai'), startFoe: pick('start-foe'), foeActive: pick('foe-active'), patch: pick('patch'),
    sideP: pick('start-pside') || pick('pside'), sideA: pick('start-aside') || pick('aside'), force: pick('force'), aiSend: pick('ai-send'), then: thens, box: process.env.RNB_BOX || '' };   // BUG-688: the key is seed + args only: RNB_AI_MOVE / RNB_FORCE (BUG-D66 had them in it) changed it between calls of one seed, so N-1 decisions read as a new seed
  const h = crypto.createHash('sha1').update(JSON.stringify(keyObj)).digest('hex').slice(0, 16);
  const dir = path.join(os.tmpdir(), 'rnb_stepguard'), file = path.join(dir, h + '.json');
  let prev = null, prevD = null, mixed = true, raw = null, wseq, prevFresh = false, forceIgnored, forceFired, forceNotedWarned;
  try { raw = fs.readFileSync(file, 'utf8'); const st = JSON.parse(raw); prev = st.n; prevD = st.d || null; mixed = !!st.seedMix; wseq = st.wseq; prevFresh = !!st.fresh; forceIgnored = st.forceIgnored; forceFired = st.forceFired; forceNotedWarned = st.forceNotedWarned; } catch (e) { prev = null; }
  // BUG-640: an EMPTY --do on a seed with stored history = read-only re-read: replay the stored decisions in place (the caller array reqs is
  // mutated, so the stepper replays them too) and print the current board; no new decision, nothing refused. A new seed with an empty --do is unchanged.
  if (list && list.length === 0 && prevD && prevD.length > 0) { console.log('NOTE BUG-743: empty --do on a seed with a STORED history of ' + prevD.length + ' decision(s) (' + (() => { try { return 'stored ' + Math.round((Date.now() - fs.statSync(file).mtimeMs) / 60000) + ' min ago'; } catch (e) { return 'age unknown'; } })() + '): showing THAT board, last: "' + prevD[prevD.length - 1] + '". To start over on this seed use RNB_FRESH=1 with ONE decision.'); for (const d of prevD) { list.push(String(d)); reqs.push(String(d)); } n = list.length; }
  // BUG-98 (s26): battle seeds are now mixed (sim.js battleSeed). A seed started before that fix keeps the old seeding so an in-progress
  // play-test replays the same board; new seeds get the mix.
  if (prev != null && !mixed) { process.env.RNB_BATTLE_SEED_LEGACY = '1'; console.log('NOTE seed started before BUG-98: replaying with the old battle seeding'); }
  // BUG-408: RNB_FRESH=1 / --fresh = re-playing a seed on a REPAIRED card: the seed's old record is archived (copied to <record>.old.<n>, never deleted)
  // and a NEW history starts: from then on the normal guard applies (one new decision per call, no rewriting the new history). The first fresh
  // call carries at most ONE decision (like any new seed) and is refused WITHOUT archiving when it carries more.
  // BUG-589: play-test briefs tell testers to repeat the same env prefix (RNB_FRESH=1) on every call. A fresh call whose --do EXTENDS the history that a
  // fresh call itself started for this seed (record marked fresh, its decisions a prefix of this --do) is a normal continuation: no archive, no error.
  // BUG-926: RNB_REPLAY=1 wins over RNB_FRESH=1 (wrappers export RNB_FRESH=1; a replay must reuse the stored history, never archive it)
  let fresh = (process.env.RNB_FRESH === '1' || argv.includes('--fresh')) && process.env.RNB_REPLAY !== '1';
  let freshHist = false;
  if (fresh && prevFresh && prevD && list && prevD.length <= n && prevD.every((d, i) => String(d).replace(/\s+/g, ' ') === list[i].replace(/\s+/g, ' '))) { fresh = false; freshHist = true; console.log('NOTE RNB_FRESH: continuing the fresh history this seed already started (no new archive)'); }
  let archived = null;
  if (fresh) {
    // BUG-890: a fresh RERUN of the stored history's prefix is allowed in one call: the leading decisions equal the stored (old) record's and at most ONE decision
    // is new or replaced (the probe-and-replay: same call, last decision replaced). BUG-832's guard still holds for what it protects: a fresh call can never
    // play several UNSEEN decisions in a row (every decision beyond the first must already have been played on this seed and its board seen).
    const nrm = x => String(x).replace(/s+/g, ' ');
    let matched = 0; if (list && prevD) while (matched < n && matched < prevD.length && nrm(prevD[matched]) === nrm(list[matched])) matched++;
    const prefixRerun = n > 1 && matched >= 1 && n - matched <= 1;
    if (n > 1 && !prefixRerun) { console.log('ERROR RNB_FRESH starts a new history: this --do has ' + n + ' decisions, ' + (prevD ? 'only the first ' + matched + ' match the stored history (' + prevD.length + ' decisions)' : 'there is no stored history to replay') + '; a fresh call may carry at most ONE new decision (a rerun of the stored prefix plus one new/replaced decision is allowed, BUG-890; the old record was NOT archived). Add one decision, read the board, then the next.'); process.exit(3); }
    if (raw != null) { let k = 1; while (fs.existsSync(file + '.old.' + k)) k++; try { fs.writeFileSync(file + '.old.' + k, raw); archived = file + '.old.' + k; } catch (e) { /* best-effort */ } }
    prev = n > 1 ? n - 1 : null; prevD = null; wseq = undefined; mixed = true; freshHist = true;   // BUG-890: n-1 = the replayed prefix counts as seen forceIgnored = undefined; forceFired = undefined; forceNotedWarned = undefined;
    console.log('NOTE RNB_FRESH: new history for this seed' + (archived ? ' (old record kept as ' + path.basename(archived) + ')' : ' (no old record)'));
  }
  const replay = process.env.RNB_REPLAY === '1' && !fresh;
  // BUG-592: a call with FEWER decisions than the seed's stored history used to rewind the board silently (hand-typed long strings drifted).
  // It is refused with the stored history unless RNB_REWIND=1 (a deliberate rewind: the old record is archived like BUG-408 and the shorter list becomes the history).
  let rewound = false;
  if (!replay && !fresh && list && prevD && n < prevD.length) {
    if (process.env.RNB_REWIND !== '1') {   // BUG-743: a 1-decision call no longer silently drops a stored history either (was BUG-658's NOTE): RNB_FRESH=1 / RNB_REWIND=1 say so explicitly
      console.log(`ERROR this --do has ${n} decisions but the stored history for this seed has ${prevD.length}: running it would silently rewind the board. ` +
        `Last 3 stored decisions: ${prevD.slice(-3).map((d, i) => '#' + (prevD.length - Math.min(3, prevD.length) + i + 1) + ' "' + d + '"').join(', ')}. ` +
        `Send the FULL history (all ${prevD.length} decisions) plus ONE new decision, OR to start a NEW play-test on this seed (the record is from an earlier test) send exactly: ${freshCmd(argv, list)}  (BUG-832; old record is archived; a deliberate rewind: RNB_REWIND=1).`);
      process.exit(3);
    }
    let k = 1; while (fs.existsSync(file + '.old.' + k)) k++; try { fs.writeFileSync(file + '.old.' + k, raw); archived = file + '.old.' + k; } catch (e) { /* best-effort */ }
    const oldLen = prevD.length; prev = null; prevD = null; rewound = true;
    console.log((process.env.RNB_REWIND === '1' ? 'NOTE RNB_REWIND' : 'NOTE BUG-658/697: this 1-decision --do STARTED A NEW HISTORY for this seed; an OLD record of ' + oldLen + ' decisions (' + (() => { try { return 'stored ' + Math.round((Date.now() - fs.statSync(file).mtimeMs) / 60000) + ' min ago'; } catch (e) { return 'age unknown'; } })() + ', from an earlier session on this seed) was dropped. If you meant to CONTINUE that game, resend all ' + oldLen + ' decisions plus the new one') + ' [history now ' + n + ' decision(s); old record kept as ' + (archived ? path.basename(archived) : 'none') + ')');
  }
  const allowed = prev == null ? 1 : prev + 1;
  if (!replay && !rewound && n > allowed) {
    console.log(`ERROR one decision per call: this --do has ${n} decisions, the previous call for this seed had ${prev == null ? 'none (new seed)' : prev}; ` +
      `at most ${allowed} allowed. Add ONE decision, read the board, then add the next. (Authors replaying a known prefix: RNB_REPLAY=1. A NEW play-test on this seed: ${freshCmd(argv, list)})`);
    process.exit(3);
  }
  if (!replay && list && prevD) {
    const j = list.slice(0, Math.min(n, prevD.length)).findIndex((d, i) => d.replace(/\s+/g, ' ') !== String(prevD[i]).replace(/\s+/g, ' '));
    if (j >= 0) {
      // BUG-843: a malformed decision (a '|' in a SINGLES fight, step1 only) is not a rewrite: name the real problem first, restart advice only when the history really disagrees
      if (/step1.js$/.test(argv[1] || '') && String(list[j]).includes('|')) {
        const parts = String(list[j]).split('|').map(x => x.trim()).filter(Boolean);
        console.log(`ERROR decision #${j + 1} "${list[j]}" has a '|': singles takes ONE action per decision and decisions are separated by ';'. Send '<history> ; ${parts[parts.length - 1]}' (the earlier decisions unchanged, one new decision). Nothing was played and the stored history is intact; no restart needed.`);
        process.exit(3);
      }
      console.log(`ERROR decision #${j + 1} was already played as "${prevD[j]}"; this call changes it to "${list[j]}". A played turn can't be rewritten ` +
        `after seeing its outcome: keep the decisions as played (if the plan was misapplied, note it as a GUESS and play on from the real board). Re-playing this seed on a repaired card / a NEW play-test of this seed: send exactly ${freshCmd(argv, list)} (BUG-832: archives this history and starts a new one).`);
      process.exit(3);
    }
  }
  // BUG-593: a replay whose decisions EXTEND the stored record (the record's decisions are a prefix of this --do) stores the longer history
  const norm = x => String(x).replace(/\s+/g, ' ');
  const replayExtends = replay && prev != null && list && prevD && n > prev && prevD.every((d, i) => norm(d) === norm(list[i]));
  saved = { file, before: raw };
  // BUG-833: a call that ends non-zero (error, crash, refused decision) never leaves its decision in the record, whichever path exited
  process.on('exit', code => { if (code) undo(); }); createdByReplay = (replay && prev == null) || replayExtends;
  // BUG-314 (supersedes BUG-D70): a replay is read-only, it never writes the seed's record (a branch replay used to overwrite the main line's history)
  // BUG-392: ...but a replay on a seed with NO record yet starts one (nothing to clobber), so the next normal call may add exactly one decision to it
  if (!replay || prev == null || replayExtends) try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ n, d: list, fresh: (freshHist || prevFresh) || undefined, key: keyObj, at: new Date().toISOString(), seedMix: process.env.RNB_BATTLE_SEED_LEGACY !== '1', wseq, forceIgnored, forceFired, forceNotedWarned })); } catch (e) { /* guard state is best-effort */ }
  if (replay && prev != null && !replayExtends && n > prev + 1) console.log(`NOTE RNB_REPLAY=1: replayed ${n} decisions (the stored record holds ${prev}: replays are read-only, BUG-314, so it counts the last NON-replay call); one-decision guard skipped`);
}
// the stepper refused a decision (nothing played): restore the previous record so the tester can retype it
function undo() {
  if (!saved || (process.env.RNB_REPLAY === '1' && !createdByReplay)) return;
  try { if (saved.before == null) fs.unlinkSync(saved.file); else fs.writeFileSync(saved.file, saved.before); } catch (e) { /* best-effort */ }
}
// small per-seed memory kept in the same record (BUG-111: which worst-case lines earlier calls already printed)
function get(field) { if (!saved) return undefined; try { return JSON.parse(fs.readFileSync(saved.file, 'utf8'))[field]; } catch (e) { return undefined; } }
function set(field, val) { if (!saved || process.env.RNB_REPLAY === '1') return; try { const st = JSON.parse(fs.readFileSync(saved.file, 'utf8')); st[field] = val; fs.writeFileSync(saved.file, JSON.stringify(st)); } catch (e) { /* best-effort */ } }
module.exports = { check, undo, get, set };
