// Local operator only. No signing key is included in the release or handled by the web server.
import {DatabaseSync} from 'node:sqlite';
import {createPrivateKey,createPublicKey,randomBytes,sign} from 'node:crypto';
import {copyFileSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,renameSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {checkActiveInstance,invalidate} from '../alpha/recovery.mjs';
import {checkState,config,lock,read,regular,verifyRelease} from '../alpha/release.mjs';
import {readPrivate} from '../platform/private-file.mjs';
import {approvalBytes,digest,openActivation,verifyApproval} from '../platform/activation.mjs';
import {PlatformRegistry} from '../platform/registry.mjs';
import {exact} from '../collector/application-protocol.mjs';
import {validateProposal} from '../../tools/monitoring-kit/exchange.mjs';
import {environments,privateDirectory,productKey,productLimit} from './catalog.mjs';
import {registerIntake,auditedOperation} from './intake.mjs';
import {readInvitation,checkInvitationStore} from './invite.mjs';
import {audience,day,encode,requireReaders,checkLifetime,publicRenewal} from './renewal.mjs';
import {packages} from './packages.mjs';

const subjectId=s=>typeof s==='string' && /^[a-z][a-z0-9_]{0,127}$/.test(s);
function check(condition,message='invalid_test_scope') {
  if(!condition)throw Error(message);
}
export function operate(instance,fn,{online=false,inspect=false,requireIntake=false,requireConsole=false}={}) {
  privateDirectory(instance);
  const release=verifyRelease(read(regular(join(instance,'current.json'))).current);
  const site=config(read(regular(join(instance,'config.json'))));
  check(release.betaTest?.multi===1 && release.betaTest.publicKey && site.listenHost==='127.0.0.1' &&
    new URL(site.origin).hostname==='localhost','beta_test_instance_required');
  check(!requireIntake||release.betaTest.intake===1,'intake_build_required');
  check(!requireConsole||release.betaTest.console===1,'console_build_required');
  const unlock=lock(instance,'activity',!online);
  let mutex;
  try {
    if(online&&!inspect){
      const path=join(instance,'intake.sqlite');
      if(lstatSync(path,{throwIfNoEntry:false}))regular(path);
      mutex=new DatabaseSync(path);
      mutex.exec('BEGIN EXCLUSIVE');
    }
    checkState(instance,release);
    if(inspect)checkActiveInstance(instance);
    else invalidate(instance,release);
    return fn(release.betaTest.publicKey,release.betaTest);
  } finally { mutex?.close();unlock(); }
}

// One initial grant, no update or re-enrollment path. Audit and grant commit together.
export function registerProduct(instance,spec) {
  const accounts=[spec?.subject];
  if(Object.hasOwn(spec??{},'reviewer')){
    check(subjectId(spec.reviewer)&&spec.reviewer!==spec.subject);
    accounts.push(spec.reviewer);
  }
  check(exact(spec,['businessId','environment','name','subject',...(accounts.length===2?['reviewer']:[])]) && environments.includes(spec.environment) &&
    productKey(spec.businessId)&&subjectId(spec.subject)&&typeof spec.name==='string'&&
    spec.name.trim().length>0&&spec.name.length<=128&&!/[\p{Cc}\p{Cf}]/u.test(spec.name));
  const {businessId,environment,name,subject}=spec;
  const db=new DatabaseSync(regular(join(instance,'identity.sqlite')));
  try {
    db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    for(const account of accounts)check(db.prepare('SELECT 1 FROM users WHERE subject=? AND enabled=1 AND sync_pending=0').get(account),'account_unavailable');
    check(!db.prepare('SELECT 1 FROM businesses WHERE id=? AND environment=?').get(businessId,environment),'product_exists');
    check(db.prepare('SELECT count(*) n FROM businesses').get().n<productLimit,'test_product_limit');
    db.prepare('INSERT INTO businesses(id,environment,name) VALUES(?,?,?)').run(businessId,environment,name);
    registerIntake(db,spec);
    for(const account of accounts){
      db.prepare('INSERT INTO grants(subject,business_id,environment) VALUES(?,?,?)').run(account,businessId,environment);
      db.prepare('INSERT INTO audit(at,actor,action,scopes_json,target) VALUES(?,?,?,?,?)')
        .run(Math.floor(Date.now()/1000),'local-operator','test.product.enroll',JSON.stringify([{businessId,environment}]),account);
    }
    db.exec('COMMIT');
    return {registered:true,businessId,environment};
  } finally { db.close(); }
}

function checkReader(instance,subject,id,environment) {
  const db=new DatabaseSync(regular(join(instance,'identity.sqlite')),{readOnly:true});
  try {
    check(db.prepare(`SELECT 1 FROM grants JOIN users USING(subject)
      WHERE subject=? AND business_id=? AND environment=? AND enabled=1 AND sync_pending=0`).get(subject,id,environment),
    'reader_not_authorized');
  } finally { db.close(); }
}

export function loadOwner(file,publicKey) {
  const st=lstatSync(regular(file));
  check(st.uid===process.getuid() && !(st.mode&0o077) && st.nlink===1 && st.size<=4096 &&
    realpathSync(file)===file,'unsafe_test_key');
  const key=createPrivateKey(readFileSync(file));
  check(key.asymmetricKeyType==='ed25519'&&createPublicKey(key).export({type:'spki',format:'pem'})===publicKey,
    'test_issuer_mismatch');
  return key;
}

// Prepare a single successor. The current verifier stays in force until
// the scoped manager confirms it on the running test instance.
export function prepareRenewal(instance,scope,generation,owner,credential){
  const {businessId,environment}=scope;
  check(productKey(businessId)&&environments.includes(environment));
  const key=createPublicKey(owner);
  const folder=join(instance,environment+'-products',businessId,'resources');
  return auditedOperation(instance,scope,'prepare-renewal',control=>{
    const {database,term,payload,current,pending}=readInvitation(folder,key,businessId,environment);
    check(current(),'invitation_inactive');
    check(term.generation===generation&&!pending,'stale_renewal');
    requireReaders(control,payload.spec);
    const expiresAt=term.expiresAt+day;
    check(packages(join(folder,'packages'),payload.hashes).info.expiresAt>=expiresAt,'kit_expires_first');
    const token=credential?randomBytes(32).toString('hex'):null;
    const record={audience,previous:term.id,generation:generation+1,issuedAt:Date.now(),expiresAt,
      collectorDigest:token?digest(token):term.collectorDigest,nonce:randomBytes(32).toString('hex')};
    const signature=sign(null,encode(record),owner).toString('base64');
    const db=new DatabaseSync(database);
    let wrote=false;
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=500; BEGIN IMMEDIATE');
      checkInvitationStore(db,payload,term);
      checkLifetime(db,payload,term,expiresAt);
      db.prepare('INSERT INTO invite_renewals(generation,record,signature) VALUES(?,?,?)')
        .run(record.generation,JSON.stringify(record),signature);
      if(token){
        writeFileSync(credential,token,{mode:0o600,flag:'wx',flush:true});
        wrote=true;
      }
      check(current(),'invitation_inactive');
      db.exec('COMMIT');
    }catch(error){
      if(wrote)rmSync(credential);
      throw error;
    }finally{db.close();}
    return {businessId,environment,active:false,...publicRenewal(term,{...record,id:digest(encode(record))})};
  });
}

// A renewal cannot change the reviewed plan, reader, scope or quota. An expired
// signature can identify a prior installation, but never authorizes an HTTP read.
function priorBinding(destination,spec,pem){
  const dir=join(destination,'resources');
  privateDirectory(destination);
  privateDirectory(dir);
  const previous=verifyApproval(readPrivate(join(dir,'activation.json')),pem,spec.environment);
  check(['businessId','environment','subject','installationId','manifestSha256'].every(k=>previous[k]===spec[k]),
    'renewal_scope_changed');
  const file=regular(join(dir,'platform.sqlite'));
  for(const suffix of ['-wal','-journal'])check(!lstatSync(file+suffix,{throwIfNoEntry:false})?.size,'database_busy');
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const policy=JSON.parse(db.prepare('SELECT policy FROM e033_scopes WHERE installation=?').get(spec.installationId).policy);
    check(spec.maxDailyPoints===policy.maxDailyPoints&&spec.maxSeries===policy.maxSeries,'renewal_quota_changed');
    for(const role of ['collector','reader']){
      const row=db.prepare('SELECT token_hash FROM e033_roles WHERE installation=? AND role=?').get(spec.installationId,role);
      check(row?.token_hash===previous[role+'Digest'],'grant_revoked');
    }
  } finally {db.close();}
  return {file,planRevision:previous.planRevision};
}

export function activateMetrics(instance,spec,proposal,key,credentialFile,generation=0) {
  check(Number.isSafeInteger(generation)&&generation>=0,'invalid_generation');
  check(exact(spec,['businessId','environment','installationId','subject','manifestSha256','maxDailyPoints','maxSeries']) &&
    environments.includes(spec.environment)&&productKey(spec.businessId)&&productKey(spec.installationId)&&subjectId(spec.subject));
  const {businessId,environment,installationId,subject,manifestSha256,maxDailyPoints,maxSeries}=spec;
  const {manifest,sha256,report,baseSha256}=validateProposal(proposal);
  check(proposal.environment===environment&&manifest.project_key===businessId&&baseSha256===null&&sha256===manifestSha256,
    'candidate_not_approved');
  check(report.series<=maxSeries&&report.dailyPoints<=maxDailyPoints,'quota_exceeded');
  checkReader(instance,subject,businessId,environment);
  const resources=manifest.resources.map(r=>r.key).sort();
  const sources=manifest.definitions.map(d=>({resource:d.resource,template:d.template,alias:d.source_alias,
    minimumSeconds:d.interval_seconds,requiredId:d.id}));
  check(resources.every(id=>sources.some(s=>s.resource===id)),'unused_resource');
  const root=join(instance,environment+'-products'),destination=join(root,businessId);
  if(!lstatSync(root,{throwIfNoEntry:false}))mkdirSync(root,{mode:0o700});
  privateDirectory(root);
  const pem=createPublicKey(key).export({type:'spki',format:'pem'});
  const prior=generation?priorBinding(destination,spec,pem):null;
  if(!prior){
    check(!lstatSync(destination,{throwIfNoEntry:false}),'installation_exists');
    check(readdirSync(root).filter(productKey).length<productLimit,'test_product_limit');
  }
  const work=mkdtempSync(join(root,'.stage-')),next=join(work,'next'),dir=join(next,'resources'),backup=join(work,'prior');
  const collector=randomBytes(32).toString('hex'),reader=randomBytes(32).toString('hex');
  const issuedAt=Date.now();
  const scope={businessId,environment,installationId};
  const approval={format:1,audience:'mily-os/resource-'+environment+'/v1',...scope,subject,resources,manifestSha256,
    planRevision:prior?.planRevision??randomBytes(32).toString('hex'),readerDigest:digest(reader),collectorDigest:digest(collector),
    issuedAt,expiresAt:issuedAt+86400000};
  let created=false;
  try {
    const signature=sign(null,approvalBytes(approval,environment),key).toString('base64');
    mkdirSync(dir,{recursive:true,mode:0o700});
    if(prior)copyFileSync(prior.file,join(dir,'platform.sqlite'));
    const registry=new PlatformRegistry(join(dir,'platform.sqlite'),{testApproval:approval});
    try {
      if(prior){
        for(const role of ['collector','reader'])registry.issue(installationId,role,{action:'rotate',generation});
      }else{
        const roles=registry.enroll({...scope,ttlMs:180000,maxSeries,maxDailyPoints,sources});
        const pending=registry.propose(roles.publisher,proposal);
        const plan=registry.decide(roles.reviewer,pending.manifest_sha256,'approve');
        check(plan.plan_revision===approval.planRevision,'plan_mismatch');
        for(const role of ['publisher','reviewer','analyst'])registry.revoke(installationId,role);
      }
      writeFileSync(join(dir,'activation.json'),JSON.stringify({approval,reader,signature}),{flag:'wx',mode:0o600,flush:true});
      const verified=openActivation(dir,pem,Date.now,environment);
      registry.resourceScope(reader,verified.approval);
      registry.collectorPlan(collector,scope,verified.approval);
    } finally { registry.close(); }
    writeFileSync(credentialFile,collector,{flag:'wx',mode:0o600,flush:true});
    created=true;
    if(prior)renameSync(destination,backup);
    try{renameSync(next,destination);}
    catch(error){if(prior)renameSync(backup,destination);throw error;}
  } catch(error) {
    if(created)rmSync(credentialFile);
    if(!lstatSync(backup,{throwIfNoEntry:false}))rmSync(work,{recursive:true,force:true});
    throw error;
  }
  rmSync(work,{recursive:true,force:true});
  return {...scope,generation:generation+1,planRevision:approval.planRevision,expiresAt:approval.expiresAt,reported:false};
}

export {revokeMetrics} from './direct.mjs';
