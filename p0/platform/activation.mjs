// A deployment owner approves one installation and its current credentials.
// The key verifying this approval is pinned in the server bundle, never read from
// the instance or accepted from a producer. No signing capability runs on B.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {lstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {readPrivate} from './private-file.mjs';
import {checkPilot,checkBot} from './production.mjs';

export const digest=value=>createHash('sha256').update(value).digest('hex');
const id=s=>typeof s==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(s);
const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&
  Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const fields=['format','audience','businessId','environment','installationId','subject','resources',
  'manifestSha256','planRevision','collectorDigest','readerDigest','issuedAt','expiresAt'];
function demand(ok){if(!ok)throw Error('invalid_activation');}

export function approvalBytes(p,environment='test',bot=false) {
  demand(exact(p,fields)&&p.format===1&&p.environment===environment);
  if(bot){demand(environment==='production');checkBot(p);}
  else if(environment==='production')checkPilot(p);
  else demand(['test','staging'].includes(environment)&&p.audience==='mily-os/resource-'+environment+'/v1');
  demand(
    id(p.businessId)&&id(p.installationId)&&typeof p.subject==='string'&&/^[a-z][a-z0-9_]{0,127}$/.test(p.subject)&&
    Array.isArray(p.resources)&&p.resources.length>=1&&p.resources.length<=32&&
    p.resources.every((name,i)=>id(name)&&(!i||name>p.resources[i-1]))&&
    [p.manifestSha256,p.planRevision,p.collectorDigest,p.readerDigest].every(hash)&&p.collectorDigest!==p.readerDigest&&
    Number.isSafeInteger(p.issuedAt)&&p.issuedAt>0&&Number.isSafeInteger(p.expiresAt)&&
    p.expiresAt>p.issuedAt&&p.expiresAt-p.issuedAt<=30*86400000);
  return Buffer.from(JSON.stringify(Object.fromEntries(fields.map(k=>[k,p[k]]))));
}

function privatePath(path,folder) {
  const s=lstatSync(path);
  demand(realpathSync(path)===path&&s.uid===process.getuid()&&!(s.mode&0o077)&&
    (folder?s.isDirectory():s.isFile()&&s.nlink===1&&s.size>0&&s.size<=64*1024*1024));
  return s;
}

export function verifyApproval(raw,pem,environment='test',bot=false) {
  demand(exact(raw,['approval','signature','reader'])&&hash(raw.reader)&&typeof raw.signature==='string');
  const key=createPublicKey(pem),sig=Buffer.from(raw.signature,'base64');
  const approval=raw.approval;
  demand(key.asymmetricKeyType==='ed25519'&&sig.length===64&&sig.toString('base64')===raw.signature&&
    verify(null,approvalBytes(approval,environment,bot),key,sig)&&digest(raw.reader)===approval.readerDigest);
  Object.freeze(approval.resources);
  return Object.freeze(approval);
}

export function openActivation(dir,pem,clock=Date.now,environment='test',bot=false) {
  const file=join(dir,'activation.json'),database=join(dir,'platform.sqlite');
  privatePath(dir,true);
  const db=privatePath(database,false);
  const raw=readPrivate(file);
  const approval=verifyApproval(raw,pem,environment,bot);
  const stamp=digest(JSON.stringify(raw));
  const {businessId,installationId,subject,resources}=approval;
  const scope={businessId,environment,installationId};
  // A changed file, removed activation, expiry or database swap must take effect
  // even for a request whose body was still being read during the change.
  function current() {
    const now=clock();
    if(!(now>=approval.issuedAt&&now<approval.expiresAt))return false;
    try {
      privatePath(dir,true);
      const live=privatePath(database,false);
      return live.ino===db.ino&&live.dev===db.dev&&digest(JSON.stringify(readPrivate(file)))===stamp;
    } catch {return false;}
  }
  demand(current());
  return {approval,scope,bindings:[{...scope,subject,resources,reader:raw.reader}],current,database};
}
