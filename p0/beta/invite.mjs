// Test owner authorizes an immutable catalog, never arbitrary manifests.
import {DatabaseSync} from 'node:sqlite';
import {sign,verify} from 'node:crypto';
import {join} from 'node:path';
import {lstatSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {digest} from '../platform/activation.mjs';
import {PlatformRegistry,validatePolicy} from '../platform/registry.mjs';
import {exact} from '../collector/application-protocol.mjs';
import {readJson} from '../../tools/monitoring-kit/input.mjs';
import {validateProposal} from '../../tools/monitoring-kit/exchange.mjs';
import {readTerms,day} from './renewal.mjs';
import {stagePackages,checkPackages,packages} from './packages.mjs';

const check=(ok,message='invalid_invitation')=>{if(!ok)throw Error(message);};
const id=v=>typeof v==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(v);
const who=v=>typeof v==='string'&&/^[a-z][a-z0-9_]{0,127}$/.test(v);
const audience='mily-os/invitation/v1';
const bytes=value=>Buffer.from(JSON.stringify(value));
const exists=file=>lstatSync(file,{throwIfNoEntry:false});

export function safe(path,directory=false){
  const s=lstatSync(path);
  check(realpathSync(path)===path&&s.uid===process.getuid()&&!(s.mode&0o077)&&
    (directory?s.isDirectory():s.isFile()&&s.nlink===1),'unsafe_invitation');
  return s;
}

function validate(spec,proposal){
  check(exact(spec,['businessId','environment','installationId','subject','reviewer','kitKeySha256','manifestSha256','maxDailyPoints','maxSeries']));
  const {manifest,report,sha256}=validateProposal(proposal);
  check(proposal.base_sha256===null&&spec.manifestSha256===sha256&&manifest.project_key===spec.businessId&&
    id(spec.installationId)&&who(spec.subject)&&who(spec.reviewer)&&spec.subject!==spec.reviewer&&
    ['test','staging'].includes(spec.environment)&&spec.environment===proposal.environment);
  check(manifest.resources.length<=32&&manifest.resources.every(r=>manifest.definitions.some(d=>d.resource===r.key))&&
    Number(manifest.revision.split('.')[2])<=999952&&report.series<=spec.maxSeries&&report.dailyPoints<=spec.maxDailyPoints,
    'invalid_catalog_budget');
  return manifest;
}

function checkInvitation(instance,spec,proposal){
  const manifest=validate(spec,proposal);
  const {businessId,environment,subject,reviewer,installationId,maxSeries,maxDailyPoints}=spec;
  const sources=manifest.definitions.map(d=>({resource:d.resource,template:d.template,alias:d.source_alias,
    minimumSeconds:d.interval_seconds}));
  const policy={businessId,environment,installationId,ttlMs:180000,maxSeries,maxDailyPoints,sources};
  validatePolicy(policy);
  const db=new DatabaseSync(join(instance,'identity.sqlite'),{readOnly:true});
  try{
    for(const account of [subject,reviewer])check(db.prepare(`SELECT 1 FROM grants JOIN users USING(subject)
      WHERE business_id=? AND environment=? AND subject=? AND enabled=1 AND sync_pending=0`)
      .get(businessId,environment,account),'reader_not_authorized');
  }finally{db.close();}
  const root=join(instance,environment+'-products'),target=join(root,businessId);
  if(exists(root)){
    safe(root,true);
    check(!exists(target)&&readdirSync(root).filter(id).length<32,'installation_exists');
  }
  return {root,target,manifest,policy};
}

export function previewInvitation(instance,spec,proposal,kit){
  const {manifest}=checkInvitation(instance,spec,proposal);
  check(checkPackages(kit,spec.kitKeySha256)>=Date.now()+day,'kit_expires_first');
  const {businessId,environment,installationId,subject,reviewer,maxSeries,maxDailyPoints,manifestSha256}=spec;
  const {series,dailyPoints}=validateProposal(proposal).report;
  return {businessId,environment,installationId,subject,reviewer,manifestSha256,
    metrics:manifest.definitions.map(d=>d.id),series,maxSeries,dailyPoints,maxDailyPoints,
    validForHours:24,invited:false,reported:false};
}

export function issueInvitation(instance,spec,proposal,owner,credential,kit,prepared=false){
  const {root,target,policy}=checkInvitation(instance,spec,proposal);
  const {businessId,environment,installationId}=spec;
  if(!exists(root))mkdirSync(root,{mode:0o700});
  safe(root,true);
  const stage=mkdtempSync(join(root,'.invitation-')),folder=join(stage,'resources');
  let wrote=false;
  try{
    mkdirSync(folder,{mode:0o700});
    const hashes=stagePackages(kit,join(folder,'packages'),spec.kitKeySha256);
    const registry=new PlatformRegistry(join(folder,'platform.sqlite'));
    let roles;
    try{
      roles=registry.enroll(policy);
      registry.revoke(installationId,'analyst');
    }finally{registry.close();}
    const control=new DatabaseSync(join(folder,'platform.sqlite'));
    try{
      control.exec(`CREATE TABLE invite_control(id INTEGER PRIMARY KEY CHECK(id=1),paused INTEGER NOT NULL,
        epoch INTEGER NOT NULL, changed INTEGER NOT NULL) STRICT;
        INSERT INTO invite_control VALUES(1,0,0,0);
        CREATE TABLE invite_renewals(generation INTEGER PRIMARY KEY CHECK(generation BETWEEN 2 AND 30),
          record TEXT NOT NULL,signature TEXT NOT NULL,activated INTEGER,actor TEXT,
          CHECK((activated IS NULL)=(actor IS NULL))) STRICT`);
    }finally{control.close();}
    const {collector,publisher,reviewer:reviewKey,reader}=roles;
    const issuedAt=Date.now(),expiresAt=issuedAt+day;
    check(packages(join(folder,'packages'),hashes).info.expiresAt>=expiresAt,'kit_expires_first');
    const payload={audience,spec,issuedAt,expiresAt,hashes,proposal,collectorDigest:digest(collector),publisher,reviewKey,reader};
    const signature=sign(null,bytes(payload),owner).toString('base64');
    writeFileSync(join(folder,prepared?'prepared.json':'invite.json'),bytes({payload,signature}),{mode:0o600,flag:'wx',flush:true});
    writeFileSync(credential,collector,{mode:0o600,flag:'wx',flush:true});
    wrote=true;
    renameSync(stage,target);
    return {businessId,environment,installationId,expiresAt,invited:!prepared,reported:false};
  }catch(error){
    if(wrote)rmSync(credential);
    rmSync(stage,{recursive:true,force:true});
    throw error;
  }
}

function signedBase(folder,key,businessId,environment,prepared){
  safe(folder,true);
  const path=join(folder,prepared?'prepared.json':'invite.json'),file=safe(path);
  const {value:{payload,signature}}=readJson(path,2*1024*1024);
  check(payload.audience===audience&&verify(null,bytes(payload),key,Buffer.from(signature,'base64')),'invalid_signature');
  const {spec,issuedAt,expiresAt}=payload;
  check(spec.businessId===businessId&&spec.environment===environment&&expiresAt-issuedAt===day);
  const manifest=validate(spec,payload.proposal);
  return {payload,manifest,path,file};
}

export function readInvitation(folder,key,businessId,environment,prepared=false){
  const {payload,manifest,path,file}=signedBase(folder,key,businessId,environment,prepared);
  const database=join(folder,'platform.sqlite'),db=safe(database);
  const store=new DatabaseSync(database,{readOnly:true});
  let term,pending;
  try{
    store.exec('PRAGMA trusted_schema=OFF; BEGIN');
    ({term,pending}=readTerms(store,payload,key));
    check(!prepared||term.generation===1&&!pending,'invalid_renewal');
  }finally{store.close();}
  function current(){
    try{
      const now=Date.now(),live=safe(path),store=safe(database);
      return now>=term.issuedAt&&now<term.expiresAt&&live.ino===file.ino&&live.dev===file.dev&&live.ctimeMs===file.ctimeMs&&
        store.dev===db.dev&&store.ino===db.ino&&!exists(join(folder,'withdrawn.json'));
    }catch{return false;}
  }
  return {payload,current,manifest,database,term,pending};
}

export function checkInvitationStore(db,payload,term=payload){
  const {spec,reader,publisher,reviewKey}=payload;
  check(db.prepare('PRAGMA quick_check').get().quick_check==='ok'&&!db.prepare('PRAGMA foreign_key_check').get(),
    'invalid_store');
  const rows=db.prepare('SELECT role,token_hash FROM e033_roles WHERE installation=?').all(spec.installationId);
  const pinned={collector:term.collectorDigest,reader:digest(reader),publisher:digest(publisher),reviewer:digest(reviewKey)};
  check(rows.length===4&&rows.every(row=>pinned[row.role]===row.token_hash),'invalid_grants');
}

export function releaseInvitation(instance,scope,key,db){
  const {businessId,environment}=scope;
  check(id(businessId)&&['test','staging'].includes(environment));
  const folder=join(instance,environment+'-products',businessId,'resources');
  const {payload,current,database}=readInvitation(folder,key,businessId,environment,true);
  const {subject,reviewer}=payload.spec;
  for(const account of [subject,reviewer])check(db.prepare(`SELECT 1 FROM grants JOIN users USING(subject)
    WHERE business_id=? AND environment=? AND subject=? AND enabled=1 AND sync_pending=0`)
    .get(businessId,environment,account),'reader_not_authorized');
  const store=new DatabaseSync(database,{readOnly:true});
  try{
    store.exec('PRAGMA trusted_schema=OFF');
    checkInvitationStore(store,payload);
    check(!store.prepare('SELECT 1 FROM e033_changes LIMIT 1').get()&&
      store.prepare('SELECT paused FROM invite_control WHERE id=1').get()?.paused===0,'invalid_store');
  }finally{store.close();}
  packages(join(folder,'packages'),payload.hashes);
  check(current()&&!exists(join(folder,'invite.json'))&&!exists(join(folder,'activation.json')));
  renameSync(join(folder,'prepared.json'),join(folder,'invite.json'));
}

export function withdraw(instance,businessId,environment,key,prepared=false){
  check(id(businessId)&&['test','staging'].includes(environment));
  const folder=join(instance,environment+'-products',businessId,'resources');
  // A damaged successor chain must not prevent local revocation of a verified base.
  signedBase(folder,key,businessId,environment,prepared);
  check(!exists(join(folder,'withdrawn.json'))&&!exists(join(folder,prepared?'invite.json':'prepared.json')));
  renameSync(join(folder,prepared?'prepared.json':'invite.json'),join(folder,'withdrawn.json'));
  return {businessId,environment,withdrawn:true};
}
