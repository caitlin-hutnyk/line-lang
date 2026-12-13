// Readable-ish and writable-ish streams: enough for child.stdout.on('data'), socket.write / end, process.stdout.write.
const { Emitter } = require('./emitter');
class Readable extends Emitter { setEncoding() { return this; } pause() { return this; } resume() { return this; } pipe(w) { this.on('data', d => w.write(d)); return w; } destroy() { return this; } }
module.exports = { Readable };
