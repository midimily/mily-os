// Separate, signed maintenance kit. Does not rebuild or replace E049.
import assert from 'node:assert/strict';
import {createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,lstatSync,realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root,readJson} from '../../lib/foundation.mjs';
import {privateFile} from '../../../deploy/test-kit/policy.mjs';
import {digest} from '../../../p0/platform/activation.mjs';
import {createProposal} from '../../../tools/monitoring-kit/exchange.mjs';
import {readCandidate,signed} from '../e045/peer.mjs';

process.chdir(root);
process.umask(0o077);
const pin='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160';
const dashboard=process.argv[2]==='--e050';
assert.deepEqual(process.argv.slice(2),dashboard?['--e050']:[]);
const edition=dashboard?'e050':'e049';
const platform=resolve('artifacts/'+edition+'-platform');
const info=JSON.parse(signed(platform,'release-index.json','test-signing-public.pem',pin));
assert.equal(info.releaseId,dashboard?'e050-c6ef1ebff0667346cead9d03':'e049-8991974bfd505950d7657794');
assert.equal(info.sha256,dashboard?'89a202bdc68410d79b4d788c43f2b87f155b623a4502f943fe062f70896683f7':'6180f173b903e57ad1f0ed099359dd7b96529ceb16d36c55a66fa0e72d834436');
assert.equal(digest(signed(platform,info.archive,'test-signing-public.pem',pin,4194304)),info.sha256);
const key=path=>createPrivateKey(readFileSync(privateFile(resolve(path))));
const issuer=key('.local/release-signing/test-ed25519-private.pem');
assert.equal(digest(createPublicKey(issuer).export({type:'spki',format:'der'})),pin);
const testPem=createPublicKey(key('.local/e034-owner/owner.pem')).export({type:'spki',format:'pem'});
const production=readCandidate(testPem).toString();
assert.equal(digest(testPem),info.operatorKey);
assert.equal(digest(production),info.productionOperatorKey);
const dir=resolve('artifacts/'+edition+'-bot');
mkdirSync(dir,{recursive:true,mode:0o700});
assert(realpathSync(dir)===dir&&lstatSync(dir).uid===process.getuid()&&!(lstatSync(dir).mode&0o077));
const require=createRequire(join(readJson('.local/p0/alpha-build.json').checkout,'packages/workshop-backend/package.json'));
const {build}=await import(pathToFileURL(require.resolve('esbuild')));
const define={MILY_OPERATOR_PUBLIC_KEY:JSON.stringify(testPem),MILY_PRODUCTION_PUBLIC_KEY:JSON.stringify(production),
  MILY_BOT_PROPOSAL:JSON.stringify(createProposal('production','-',resolve('docs/integration/e049/manifest.json')))};
const files={};
for(const path of ['deploy/e049/bot-cli.mjs','scripts/release/e049/owner.mjs']){
  const r=await build({absWorkingDir:root,entryPoints:[path],write:false,platform:'node',format:'esm',target:'node22',
    define,bundle:true,minify:true});
  files[path.split('/').at(-1)]=r.outputFiles[0].contents;
}
files['register.py']=readFileSync('deploy/e049/register.py');
if(dashboard){
  const template=files['register.py'].toString();
  assert.equal(template.split(info.from).length,2);
  assert.equal(digest(files['bot-cli.mjs']),info.tooling['bot-cli.mjs']);
  files['register.py']=Buffer.from(template.replace(info.from,info.releaseId));
}
const inventory=Buffer.from(Object.keys(files).sort().map(f=>digest(files[f])+'  '+f+'\n').join(''));
for(const [name,bytes] of Object.entries({...files,SHA256SUMS:inventory,'SHA256SUMS.sig':sign(null,inventory,issuer)})){
  const path=join(dir,name),st=lstatSync(path,{throwIfNoEntry:false});
  assert(!st||st.isFile()&&st.nlink===1&&st.uid===process.getuid());
  writeFileSync(path,bytes,{mode:0o600});
}
console.log(JSON.stringify({release:info.releaseId,inventory:digest(inventory),grantIssued:false}));
