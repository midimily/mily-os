// Build a test-only copy. The signed E025 gate and E030-B web binary stay untouched.
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from '../../lib/foundation.mjs';

function pinned(file,hash) {
  const bytes=readFileSync(file);
  if(createHash('sha256').update(bytes).digest('hex')!==hash) throw Error('unexpected_pilot_source');
  return bytes;
}

export function prepareWeb(directory,enabled) {
  const app=join(root,'artifacts/e030-overview/E030B/app');
  const write=(name,data)=>writeFileSync(join(directory,name),data,{flag:'wx',mode:0o600});
  const web=pinned(join(app,'server.mjs'),'75108ddd380a0f9d70c207b942774b3b5ae1cdf190475defbfb8d27ea3f44e3a');
  write('server.mjs',web);
  for(const file of ['release.json','app.js','index.html','style.css']) write(file,readFileSync(join(app,file)));
  let gate=pinned(join(app,'https-guard.mjs'),'04704800c48dc3f6b33c6e5aaf684c9113ff56b0baedd6915268dd3cd855fc60').toString();
  // The only new non-empty request is the bounded v2 batch. Keep v1 limits,
  // login, SNI, origin, audit and TLS renewal as shipped.
  const marker='(collector ? 4096 : login ? 512 : 0)';
  if(gate.split(marker).length!==2) throw Error('unexpected_body_guard');
  if(enabled) gate=gate.replace(marker,
    "(req.method === 'POST' && req.url === '/collector/v2/batches' ? 8192 : collector ? 4096 : login ? 512 : 0)");
  write('local-gate.mjs',gate);
  const source=JSON.stringify(pathToFileURL(join(root,'scripts/release/e033e/mount.mjs')).href);
  write('https-guard.mjs',enabled?
    "import {createLoopbackServer} from './local-gate.mjs';\nimport {mount} from "+source+
    ";\nexport const createServer=(options,handler)=>mount(createLoopbackServer,options,handler);\n":
    "export {createLoopbackServer as createServer} from './local-gate.mjs';\n");
}
