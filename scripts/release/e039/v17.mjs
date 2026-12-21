// Optional cross-repository check. Copy only reviewed files into a fresh workspace.
// No credentials or business samples enter the Python subprocess.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {once} from 'node:events';
import {lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {root} from '../../lib/foundation.mjs';
import {reviewedTestManifest} from '../../../tools/monitoring-kit/pilot-policy.mjs';

const source=join(root,'../vite-ai-site/monitoring');
export const manifest=join(source,'candidates/1.2.0/manifest.json');
export const debSha='e6f7b86da6d9a5398aa245f1806811b957b4612d21abfa97fe790d55484205be';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export function signedRuntime(folder=join(source,'../output/deploy/viteai-monitor-v1.7')){
  const deb='viteai-monitor_1.7.0-1_amd64.deb';
  function read(name){
    const file=join(folder,name),st=lstatSync(file);
    assert(st.isFile()&&st.nlink===1&&st.size>0&&st.size<=1048576);
    return readFileSync(file);
  }
  const key=createPublicKey(read('test-public.pem'));
  assert.equal(key.asymmetricKeyType,'ed25519');
  assert.equal(sha(key.export({type:'spki',format:'der'})),'9f536a5b51d4577b72954322b536b90cd3fb8809c8c150325f17c4686bd7a414');
  const sums=read('SHA256SUMS');
  assert(verify(null,sums,key,read('SHA256SUMS.sig')),'invalid v1.7 signature');
  const rows=sums.toString().split('\n').filter(line=>line.endsWith('  '+deb));
  assert.deepEqual(rows,[debSha+'  '+deb]);
  const bytes=read(deb);
  assert.equal(sha(bytes),debSha,'unexpected v1.7 package digest');
  const files=JSON.parse(execFileSync('python3',['-I','-B',join(root,'scripts/release/e039/read-deb.py')],{input:bytes}));
  return Object.fromEntries(Object.entries(files).map(([name,data])=>[name,Buffer.from(data,'base64')]));
}

export function prepareSender(dir,packaged=false) {
  const runtime=packaged?signedRuntime():null;
  const cwd=join(dir,'v17-sender');
  mkdirSync(cwd,{mode:0o700});
  for(const [name,expected] of Object.entries({
    'manifest.json':reviewedTestManifest,
    'agent.py':'e251fcab2047a77b3d5d4aa7213bd922e18dcae3dbb0a8b250dd2908d2fcf3a6',
    'sources.py':'0201537be928dc8bbb355b5a97345920cdf49e29f9011d9183e28671be52d223'
  })){
    const bytes=runtime?runtime[name]:readFileSync(name==='manifest.json'?manifest:join(source,'v17',name));
    assert.equal(sha(bytes),expected,'review v1.7 source before running '+name);
    writeFileSync(join(cwd,name),bytes,{flag:'wx',mode:0o600});
  }
  return cwd;
}

export async function relay(cwd,config,respond,day=false) {
  return offlineRelay(cwd,config,respond,day?'v17-day':'v17');
}

export async function offlineRelay(cwd,config,respond,mode) {
  assert(['v17','v17-day','v18'].includes(mode));
  const script=mode==='v18'?'e045/sender.py':'e039/v17.py';
  const proc=spawn('python3',['-I','-B',join(root,'scripts/release',script),...(mode==='v17-day'?['--day']:[])],{
    cwd,stdio:['pipe','pipe','inherit'],env:{PATH:process.env.PATH,LANG:'C.UTF-8'},timeout:mode==='v17'?15000:120000});
  const lines=createInterface({input:proc.stdout});
  const done=once(proc,'close');
  const reply=data=>proc.stdin.write(JSON.stringify(data)+'\n');
  try{
    reply(config);
    for await(const line of lines){
      assert(line.length<=16384);
      const result=await respond(JSON.parse(line));
      if(result!==undefined)reply(result);
    }
    assert.deepEqual(await done,[0,null]);
  }finally{
    lines.close();
    if(proc.exitCode===null&&proc.signalCode===null)proc.kill();
    await done;
  }
}

export async function exerciseSender(cwd,active,readPlan,send) {
  assert.equal(active.environment,'test');
  let initial,step=0;
  await relay(cwd,active,async ({body})=>{
    const turn=step++;
    assert(turn<4);
    if(turn%2===0){
      assert.equal(body,null);
      return readPlan();
    }
    assert.equal(JSON.parse(body).events.length,4);
    if(turn===1)initial=body;
    else assert.equal(body,initial);
    const ack=await send(body,turn===1);
    assert.equal(ack.status,turn===1?'stored':'duplicate');
    return turn===1?null:ack;
  });
  assert.equal(step,4);
}
