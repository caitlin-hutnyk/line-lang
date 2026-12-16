// Share links: a .line file and the box it reads, deflated into the URL's fragment (#share=...), so a link needs no server and the plan
// never leaves the browser except as the link itself. Opening a link puts both into /workspace/shared/<name>/ and opens the line.
const b64url = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
export const encode = async payload => b64url(await pipe(new TextEncoder().encode(JSON.stringify(payload)), new CompressionStream('deflate-raw')));
export const decode = async s => JSON.parse(new TextDecoder().decode(await pipe(unb64url(s), new DecompressionStream('deflate-raw'))));
const BOX = /^(box:[ \t]*)(\S.*?)[ \t]*$/m;
const dirname = p => p.replace(/\/[^/]*$/, '') || '/';
const join = (dir, rel) => { const out = []; for (const part of (rel.startsWith('/') ? rel : dir + '/' + rel).split('/')) { if (part === '..') out.pop(); else if (part && part !== '.') out.push(part); } return '/' + out.join('/'); };
// the payload for a document: its text and, when its box can be read, that file (no box: line: the box.txt next to it, the checker's default)
export const payloadFor = async (vscode, doc) => {
  const text = doc.getText(), name = doc.uri.path.split('/').pop(), m = BOX.exec(text), rel = m ? m[2] : 'box.txt';
  let box = null;
  try { box = { name: rel.split('/').pop(), text: new TextDecoder().decode(await vscode.workspace.fs.readFile(doc.uri.with({ path: join(dirname(doc.uri.path), rel) }))) }; } catch (e) { box = null; }
  return { v: 1, name, line: text, box };
};
// a received payload into the workspace (a fresh folder when one of that name holds something else); returns the line's Uri
export const importShared = async (vscode, p) => {
  const base = (p.name || 'shared.line').replace(/\.line$/, '').replace(/[^\w.-]+/g, '-') || 'shared';
  const line = p.box ? p.line.replace(BOX, (all, key) => key + p.box.name) : p.line;
  const enc = new TextEncoder(), dec = new TextDecoder();
  for (let k = 1; ; k++) {
    const dir = vscode.Uri.file(`/workspace/shared/${base}${k > 1 ? '-' + k : ''}`), file = vscode.Uri.joinPath(dir, base + '.line');
    let existing = null; try { existing = dec.decode(await vscode.workspace.fs.readFile(file)); } catch (e) {}
    if (existing !== null && existing !== line) continue;
    await vscode.workspace.fs.writeFile(file, enc.encode(line));
    if (p.box) await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, p.box.name), enc.encode(p.box.text));
    return file;
  }
};
