// The files engine/data/dex.json is exported from (engine/Makefile deps): their hash goes into dex.json, and the checker path refuses a
// dex.json whose hash no longer matches (run `make` in engine/ after changing them).
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const REPO = path.join(__dirname, '..', '..');
const FILES = ['engine/gen/export.js', 'engine/gen/inert_items.js', 'tool/sim/rnbmod.js', 'tool/lib/data.js'];
exports.hash = () => { const h = crypto.createHash('sha1'); for (const f of FILES) h.update(fs.readFileSync(path.join(REPO, f))); return h.digest('hex'); };
