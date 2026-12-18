import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,readFileSync,realpathSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {claim,pin,scope} from '../deploy/e034/policy.mjs';
import {permit,stage} from '../deploy/e034/provision.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {approvalBytes,digest,openActivation} from '../p0/platform/activation.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';

const proposal=createProposal('test','-','docs/integration/examples/vite-ai.manifest.json');
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const pem=publicKey.export({format:'pem',type:'spki'});
function issue(change={},now=Date.now()){
  const reader=randomBytes(32).toString('hex'),token=randomBytes(32).toString('hex');
  const approval={...claim(now,reader,digest(token)),...change};
  const signature=sign(null,approvalBytes(approval),privateKey).toString('base64');
  return {token,wire:Buffer.from(JSON.stringify({reader,approval,signature}))};
}
function folders(t){
  const root=mkdtempSync(join(realpathSync(tmpdir()),'e034-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let n=0;
  return prior=>{
    const dir=join(root,String(n++));
    mkdirSync(dir,{mode:0o700});
    if(prior)copyFileSync(join(prior,'platform.sqlite'),join(dir,'platform.sqlite'));
    return dir;
  };
}
function inspect(dir,fn){
  const db=new PlatformRegistry(join(dir,'platform.sqlite'));
  try{return fn(db);}finally{db.close();}
}

test('offline grant requires the owner, the fixed test manifest, role, scope and short installation window',()=>{
  const now=Date.now(),{wire,token}=issue({},now);
  assert(!wire.includes(token));
  assert.equal(permit(wire,pem,now).approval.planRevision,pin);
  assert.throws(()=>permit(wire,pem,now-1));
  assert.throws(()=>permit(wire,pem,now+900000));
  assert.throws(()=>permit(wire,generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})));
  for(const patch of [{businessId:'other'},{subject:'another'},{resources:['other']},{installationId:'other'},
    {planRevision:'1'.repeat(64)},{manifestSha256:'a'.repeat(64)},{expiresAt:now+1000000}]){
    assert.throws(()=>permit(issue(patch,now).wire,pem,now));
  }
  const changed=JSON.parse(wire);
  changed.approval.environment='production';
  assert.throws(()=>permit(Buffer.from(JSON.stringify(changed)),pem));
});

test('scoped provisioning imports no collector secret, writes no samples and cannot be replayed',t=>{
  const make=folders(t),dir=make(),{wire,token}=issue();
  const raw=permit(wire,pem);
  assert.equal(stage(dir,raw,pem,proposal,'authorize-test').test,'approved');
  assert.throws(()=>stage(dir,raw,pem,proposal,'authorize-test'));
  assert.throws(()=>stage(make(dir),raw,pem,proposal,'rotate-test'));
  for(const f of ['activation.json','platform.sqlite'])assert(!readFileSync(join(dir,f)).includes(token));
  const sql=new DatabaseSync(join(dir,'platform.sqlite'),{readOnly:true});
  try{
    assert.deepEqual(sql.prepare('SELECT role FROM e033_roles ORDER BY role').all().map(x=>x.role),['collector','reader']);
  }finally{sql.close();}
  inspect(dir,db=>{
    assert.equal(db.collectorPlan(token,scope,raw.approval).plan_revision,pin);
    assert(db.dashboard(raw.reader).checks.every(c=>c.quality==='missing'));
    assert.throws(()=>db.propose(token,proposal),/role_denied/);
  });
});

test('rotation, disable and regrant preserve receipts and evidence while rejecting the prior keys',async t=>{
  const make=folders(t),first=make(),initial=issue(),raw=permit(initial.wire,pem);
  stage(first,raw,pem,proposal,'authorize-test');
  const batch=JSON.parse(readFileSync('docs/integration/wire/batch.json'));
  batch.plan_revision=pin;
  inspect(first,db=>assert.equal(db.accept(initial.token,batch).status,'stored'));
  let prior=first;
  for(const disabled of [false,true]){
    if(disabled){
      const off=make(prior);
      stage(off,null,pem,proposal,'disable-test');
      assert.throws(()=>openActivation(off,pem));
      inspect(off,db=>assert.throws(()=>db.read(openActivation(prior,pem).bindings[0].reader),/unauthorized/));
      prior=off;
    }
    await delay(5);
    const next=make(prior),grant=issue(),config=permit(grant.wire,pem);
    stage(next,config,pem,proposal,'rotate-test');
    assert(openActivation(next,pem).current());
    inspect(next,db=>{
      assert.throws(()=>db.read(raw.reader),/unauthorized/);
      assert.throws(()=>db.accept(initial.token,batch),/unauthorized/);
      assert.equal(db.accept(grant.token,batch).status,'duplicate');
      assert(db.read(config.reader).checks.every(c=>c.evidenceId));
    });
    prior=next;
  }
});
