// Local developer tool, never part of the platform deployment.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {digest} from '../../../p0/platform/activation.mjs';
import {parseJson} from '../../../tools/monitoring-kit/input.mjs';
import {prepareSender,manifest,debSha} from './v17.mjs';
import {checkFiles,compareTest,archiveSha,modelSha,kitSha} from './evidence.mjs';
import {pilotDay} from './pilot-day.mjs';

function pinned(path,max,expected){
  const st=lstatSync(path);
  assert(st.isFile()&&st.nlink===1&&st.size>0&&st.size<=max&&realpathSync(path)===path);
  const bytes=readFileSync(path);
  assert.equal(digest(bytes),expected,'input changed, review before replay');
  return bytes;
}

process.umask(0o077);
const dir=mkdtempSync(join(realpathSync(tmpdir()),'e039-handoff-'));
const vite=join(root,'../vite-ai-site');
function run(mode,input){
  return parseJson(execFileSync('python3',['-I','-B',join(root,'scripts/release/e039/offline-peer.py'),mode],
    {input,cwd:dir,timeout:30000,maxBuffer:300000,env:{PATH:process.env.PATH,LANG:'C.UTF-8'}}));
}
try{
  pinned(join(root,'artifacts/e039-pilot-kit/mily-os-pilot-kit-e039-dcb4c8a81720.tar.gz'),1048576,kitSha);
  const zip=pinned(join(vite,'output/deploy/viteai-e039-offline-evidence.zip'),65536,archiveSha);
  const [report,example]=run('read',zip).map(raw=>Buffer.from(raw,'base64'));
  const {expected,batch}=checkFiles(report,example);
  compareTest(manifest);
  const model=pinned(join(vite,'monitoring/e039/pilot.py'),65536,modelSha);
  renameSync(prepareSender(dir,true),join(dir,'v17'));
  mkdirSync(join(dir,'e039'));
  writeFileSync(join(dir,'e039/pilot.py'),model,{flag:'wx'});
  const start=(Math.floor(Date.now()/86400000)+1)*86400000+35000;
  const trace=run(String(start));
  assert.equal(trace.example,expected.batchSha256);
  const platform=await pilotDay(dir,trace,batch,start);
  const receipt={format:1,kind:'e039_offline_review',issuer:'mily-os',activated:false,productionHealth:'unknown',
    archiveSha256:archiveSha,modelSha256:modelSha,testPackageSha256:debSha,...expected,platform};
  const raw=JSON.stringify(receipt,null,2)+'\n';
  const sha256=digest(raw);
  const folder=join(root,'artifacts/e039-handoff');
  mkdirSync(folder,{recursive:true,mode:0o700});
  assert.equal(realpathSync(folder),folder);
  const file=join(folder,'mily-os-e039-offline-review-'+sha256.slice(0,12)+'.json');
  try{writeFileSync(file,raw,{flag:'wx',flush:true,mode:0o600});}
  catch(e){
    if(e.code!=='EEXIST')throw e;
    pinned(file,8192,sha256);
  }
  console.log(JSON.stringify({file,sha256,offline:true,reported:false,productionReady:false,platform}));
}finally{rmSync(dir,{recursive:true,force:true});}
