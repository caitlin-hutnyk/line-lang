// which Node built-ins the checker's dependency graph pulls in (platform node marks them external)
const esbuild = require('esbuild'), path = require('path');
esbuild.build({ entryPoints: [path.join(__dirname, '../tool/checker/prove.js')], bundle: true, platform: 'node', write: false, metafile: true, logLevel: 'silent',
  external: ['*.node'] }).then(r => {
  const ext = new Set(); for (const [, o] of Object.entries(r.metafile.inputs)) for (const i of o.imports) if (i.external) ext.add(i.path);
  console.log('externals:', [...ext].sort().join(' '));
  const ins = Object.entries(r.metafile.inputs).map(([f, o]) => [f, o.bytes]).sort((a, b) => b[1] - a[1]);
  console.log('inputs:', ins.length, 'bytes:', ins.reduce((a, b) => a + b[1], 0));
  console.log(ins.filter(([f]) => !f.includes('node_modules')).map(([f, b]) => b + ' ' + f.replace(/^\.\.\//, '')).join('\n'));
}).catch(e => { console.log(e.errors ? e.errors.slice(0, 20).map(x => x.text + ' @ ' + (x.location && x.location.file + ':' + x.location.line)).join('\n') : e); });
