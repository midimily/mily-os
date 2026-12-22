// Used only by the operator's interactive Mac launcher. No issuance and no persistent staging.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstatSync,readdirSync,readFileSync,realpathSync} from 'node:fs';
import {request} from 'node:https';
import {join} from 'node:path';
import {digest} from '../../../p0/platform/activation.mjs';
import {verifyReceipt} from '../../../deploy/e045/authority.mjs';
import {parseJson} from '../../../tools/monitoring-kit/input.mjs';
import {site} from './wechat-watch.mjs';
import {trialMs} from './wechat-flow.mjs';

function secure(path,dir=false){
  const s=lstatSync(path);
  assert.equal(realpathSync(path),path);
  assert(s.uid===process.getuid()&&!(s.mode&0o077));
  assert(dir?s.isDirectory():s.isFile()&&s.nlink===1&&s.size>0&&s.size<=4096);
  return path;
}

export function locate(home,pilot,pem,now){
  assert(pilot.state==='configured'&&pilot.generation===1&&pilot.revision==='1.0.0'&&
    pilot.issuedAt<=pilot.committedAt&&pilot.committedAt<=now&&now<pilot.expiresAt&&
    pilot.expiresAt-pilot.issuedAt===trialMs);
  return findSigned(home,pilot,pem);
}

export function renewed(home,old,pem,now){
  const matches=[];
  for(const id of readdirSync(secure(home,true)).filter(x=>/^[0-9a-f]{32}$/.test(x))){
    const file=join(secure(join(home,id),true),'grant.json');
    if(!lstatSync(file,{throwIfNoEntry:false}))continue;
    const a=parseJson(readFileSync(secure(file))).approval;
    if(a.planRevision===old.approval.planRevision&&a.issuedAt>old.approval.issuedAt&&
       a.issuedAt<=now&&a.expiresAt>now)matches.push(a);
  }
  assert.equal(matches.length,1);
  return findSigned(home,matches[0],pem);
}

export function findSigned(home,pilot,pem){
  assert(Number.isSafeInteger(pilot.issuedAt)&&Number.isSafeInteger(pilot.expiresAt));
  const matches=[];
  for(const id of readdirSync(secure(home,true)).filter(x=>/^[0-9a-f]{32}$/.test(x))){
    const dir=secure(join(home,id),true);
    const file=join(dir,'grant.json');
    if(!lstatSync(file,{throwIfNoEntry:false}))continue;
    const bytes=readFileSync(secure(file));
    const grant=parseJson(bytes);
    if(grant.approval?.issuedAt!==pilot.issuedAt)continue;
    const token=readFileSync(secure(join(dir,'collector-token')),'utf8');
    const a=verifyReceipt({grant,token,pem});
    assert(a.expiresAt===pilot.expiresAt&&bytes.equals(Buffer.from(JSON.stringify(grant)+'\n')));
    matches.push({dir,id,token,approval:a,sha:digest(bytes)});
  }
  assert.equal(matches.length,1);
  return matches[0];
}

// No redirects, proxy, POST or user-selectable endpoint. Reuse the signed operator's
// confirmation routine. Never print the path, response, token or plan identifier.
async function readPlan(receipt,rejected){
  const raw=await new Promise((resolve,reject)=>{
    const req=request(site+'/v2/plans/active',{method:'GET',agent:false,rejectUnauthorized:true,
      signal:AbortSignal.timeout(12000),headers:{authorization:'Bearer '+receipt.token}},res=>{
      const chunks=[];
      let size=0;
      res.on('error',reject);
      res.on('data',b=>{size+=b.length;if(size>4096)res.destroy(Error('oversize'));else chunks.push(b);});
      res.on('end',()=>(rejected?[401,403].includes(res.statusCode):res.statusCode===200)?resolve(Buffer.concat(chunks)):reject(Error('plan_refused')));
    });
    req.on('error',reject);
    req.end();
  });
  return raw;
}
export async function probeRenewal(previous,next,kit){
  assert(previous.approval.planRevision===next.approval.planRevision&&
    previous.approval.collectorDigest!==next.approval.collectorDigest&&
    previous.approval.readerDigest!==next.approval.readerDigest&&
    next.approval.expiresAt-next.approval.issuedAt===30*86400000);
  await readPlan(previous,true);
  await probe(next,kit);
}
export async function probe(receipt,kit){
  const raw=await readPlan(receipt,false);
  const signer=receipt.approval.expiresAt-receipt.approval.issuedAt===trialMs?'window.mjs':'owner.mjs';
  const result=parseJson(execFileSync(process.execPath,[join(kit,signer),'confirm',receipt.id],
    {input:raw,timeout:12000,maxBuffer:4096,stdio:['pipe','pipe','ignore']}));
  assert(result.environment==='production'&&result.revision==='1.0.0'&&result.authenticatedPlan===true&&
    result.reported===false&&result.expiresAt===receipt.approval.expiresAt&&result.grantSha256===receipt.sha);
}

export function sftpBatch(){
  // Exclusive remote mkdir and hard-link creation. Existing destinations, even symlinks,
  // fail closed. A partial transfer must be inspected by the operator, never retried blindly.
  const tmp='.incoming-'+randomBytes(16).toString('hex');
  const files=['grant.json','collector-token'];
  return ['cd /etc/viteai-e039','mkdir '+tmp,'chmod 700 '+tmp,
    ...files.flatMap(name=>['put -p '+name+' '+tmp+'/'+name,'chmod 600 '+tmp+'/'+name]),
    ...files.map(name=>'ln '+tmp+'/'+name+' '+name),
    ...files.map(name=>'rm '+tmp+'/'+name),'rmdir '+tmp,'bye',''].join('\n');
}

export function transfer(receipt){
  assert(process.stdin.isTTY&&process.stdout.isTTY);
  assert.equal(digest(readFileSync(secure(join(receipt.dir,'grant.json')))),receipt.sha);
  assert.equal(readFileSync(secure(join(receipt.dir,'collector-token')),'utf8'),receipt.token);
  assert(receipt.approval.expiresAt-Date.now()>trialMs/2);
  execFileSync('/usr/bin/sftp',['-F','/dev/null','-oBatchMode=no','-oStrictHostKeyChecking=yes',
    '-oClearAllForwardings=yes','-oForwardAgent=no','-oControlPath=none','-oConnectTimeout=12',
    '-oNumberOfPasswordPrompts=1','-b','-','root@119.29.100.138'],{cwd:receipt.dir,input:sftpBatch(),
    stdio:['pipe','ignore','inherit'],timeout:90000});
}

export function verifyDelivery(text,receipt,now){
  const lines=text.split(/\r?\n/).filter(s=>s.startsWith('{')).map(s=>JSON.parse(s));
  assert(lines.length===2&&lines[0].grants==='ok'&&lines[1].installation==='vite-ai-production-e039'&&
    lines[1].grant===receipt.sha&&lines[1].expiresAt===receipt.approval.expiresAt&&
    now>=receipt.approval.issuedAt&&receipt.approval.expiresAt-now>trialMs/2);
}
