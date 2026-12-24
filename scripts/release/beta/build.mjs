// Single private installation. Do not put operator material in a distributable artifact.
import {execFileSync} from 'node:child_process';
import {createHash,createPublicKey,randomBytes,sign} from 'node:crypto';
import {cpSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root,readJson} from '../../lib/foundation.mjs';
import {buildKit} from '../../beta/kit.mjs';
import {buildEnvironment} from '../../p0/process.mjs';

process.umask(0o077);
const home=join(root,'.local/beta-invite'),stage=join(home,'stage'),app=join(stage,'app');
const node=realpathSync(join(root,'.local/p0/toolchain/node_modules/node/bin/node'));
const env=buildEnvironment(process.env.PATH);
const run=(...args)=>JSON.parse(execFileSync(node,args,{cwd:root,env,timeout:60000}));
const write=(name,bytes)=>writeFileSync(join(home,name),bytes,{flag:'wx',mode:0o600});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const key=readFileSync(join(root,'.local/release-signing/test-ed25519-private.pem'));
const der=createPublicKey(key).export({format:'der',type:'spki'});
if(sha(der)!=='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160')throw Error('wrong_release_key');
mkdirSync(home);
if(realpathSync(home)!==home)throw Error('unsafe_directory');
mkdirSync(stage);
run('scripts/beta/operator.mjs','keys',join(home,'keys'));
const build=run('scripts/p0/alpha-build.mjs','--beta-invite',join(home,'keys/verify.pem'));
cpSync(build.directory,app,{recursive:true});
cpSync(join(root,'scripts/release/beta/mily-beta.service'),join(stage,'mily-beta.service'));
const maint=join(stage,'maintenance');
mkdirSync(maint);
const kit=buildKit(join(maint,'candidate'));
const {checkout}=readJson('.local/p0/alpha-build.json');
const {buildSync}=createRequire(join(checkout,'packages/workshop-backend/package.json'))('esbuild');
buildSync({entryPoints:[join(root,'scripts/beta/operator.mjs')],bundle:true,platform:'node',target:'node24',
  format:'esm',define:{MILY_BETA_TEST_PUBLIC_KEY:'true'},outfile:join(maint,'scripts/beta/operator.mjs')});
cpSync(join(root,'tools/beta-kit/verify.mjs'),join(maint,'tools/beta-kit/verify.mjs'));
const {hashPassword}=await import(pathToFileURL(join(app,'password.mjs')));
const accounts=[];
for(const username of ['manager','developer','reviewer']){
  const password=randomBytes(24).toString('base64url');
  write(username+'.txt',username+'\n'+password+'\n');
  accounts.push({username,passwordHash:Buffer.from(await hashPassword(username,password)).toString('hex')});
}
write('enroll.json',JSON.stringify({accounts,businesses:[],grants:[]}));
const data=execFileSync('tar',['--format=ustar','-C',stage,'-czf','-','app','maintenance','mily-beta.service'],
  {env:{...env,COPYFILE_DISABLE:'1'},maxBuffer:16*1024*1024});
write('bundle.tgz',data);
write('bundle.sig',sign(null,data,key));
write('public.der',der);
const record={buildId:build.buildId,bytes:data.length,sha256:sha(data),agentSha256:sha(readFileSync(join(app,'agent.zip'))),
  kitKeySha256:kit.keySha256,kitExpiresAt:kit.expiresAt};
write('release.json',JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify(record));
