import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync,symlinkSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {IdentityStore} from '../p0/identity/store.mjs';
import {MonitoringStore} from '../p0/identity/monitoring-store.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {PROFILE,FEATURES,verifyRelease,hash,files,checkState,lock,config} from '../p0/alpha/release.mjs';
import {snapshot,restore,switchRelease} from '../p0/alpha/lifecycle.mjs';
// Artifact-validation fixture only; runtime behavior has separate real-workerd integration evidence.
function fixture(t){
 const dir=realpathSync(mkdtempSync(resolve(tmpdir(),'mily-alpha-policy-'))),release=resolve(dir,'release'),instance=resolve(dir,'instance');mkdirSync(release);mkdirSync(instance);mkdirSync(resolve(instance,'state'));mkdirSync(resolve(release,'bundle'));
 for(const n of ['cli.mjs','collector.mjs','password.mjs','server.mjs','kernel.mjs','workshop.capnp','bootstrap.capnp','app.js','index.html','style.css','bundle/server.js'])writeFileSync(resolve(release,n),'test-only-inventory\n');
 const compatibility={identity:5,monitoring:1,receiver:2,storageContract:'a'.repeat(64)},manifest={format:1,profile:PROFILE,targetVersion:'0.1.0-alpha.1',buildId:'test-artifact',compatibility,features:{...FEATURES},files:Object.fromEntries(files(release).map(p=>[p.slice(release.length+1),hash(p)]))};
 writeFileSync(resolve(release,'release.json'),JSON.stringify(manifest));
 const identity=new IdentityStore(resolve(instance,'identity.sqlite'));identity.enroll({subjects:['operator'],businesses:[],grants:[]});identity.close();const monitoring=new MonitoringStore(resolve(instance,'monitoring.sqlite'));monitoring.close();const receiver=new HostReceiver(resolve(instance,'receiver.sqlite'));receiver.close();
 for(const n of ['activity','manager']){const db=new DatabaseSync(resolve(instance,n+'.sqlite'));db.exec('CREATE TABLE mutex(n INTEGER); INSERT INTO mutex VALUES(1)');db.close()}
 for(const [n,data] of Object.entries({'state.json':JSON.stringify({profile:PROFILE,compatibility}),'current.json':JSON.stringify({current:release,previous:null}),'config.json':'{}','alpha-key.txt':'synthetic','revocation-key.txt':'synthetic','tls-key.pem':'synthetic','tls-cert.pem':'synthetic'}))writeFileSync(resolve(instance,n),data,{mode:0o600});
 t.after(()=>rmSync(dir,{recursive:true,force:true}));return{dir,release,instance,manifest};
}
test('alpha release rejects changed code and unexpected files before touching state',t=>{const c=fixture(t),db=hash(resolve(c.instance,'identity.sqlite'));writeFileSync(resolve(c.release,'server.mjs'),'changed');assert.throws(()=>switchRelease(c.instance,c.release,resolve(c.dir,'backup')),/checksum/);assert.equal(hash(resolve(c.instance,'identity.sqlite')),db);assert.ok(!existsSync(resolve(c.dir,'backup')))});
test('alpha release refuses symlinked artifacts and widened feature profiles',t=>{const c=fixture(t);symlinkSync(resolve(c.instance,'alpha-key.txt'),resolve(c.release,'external'));assert.throws(()=>verifyRelease(c.release),/Symlinks/);rmSync(resolve(c.release,'external'));c.manifest.features.codeMode=true;writeFileSync(resolve(c.release,'release.json'),JSON.stringify(c.manifest));assert.throws(()=>verifyRelease(c.release),/Unsafe feature/)});
test('alpha compatibility rejects a future real SQLite schema without migration or rewrite',t=>{const c=fixture(t),path=resolve(c.instance,'identity.sqlite'),db=new DatabaseSync(path);db.exec('PRAGMA user_version=99');db.close();const before=hash(path);assert.throws(()=>checkState(c.instance,c.manifest),/schema/);assert.equal(hash(path),before)});
test('alpha reader leases exclude snapshot and version switch until every service releases',t=>{const c=fixture(t),a=lock(c.instance,'activity',false),b=lock(c.instance,'activity',false);try{assert.throws(()=>snapshot(c.instance,resolve(c.dir,'backup')),/busy/);a();assert.throws(()=>switchRelease(c.instance,c.release,resolve(c.dir,'switch-backup')),/busy/)}finally{b()}assert.equal(snapshot(c.instance,resolve(c.dir,'stopped-backup')).fileCount>0,true)});
test('alpha snapshots refuse recursive destinations and never overwrite an existing directory',t=>{const c=fixture(t);assert.throws(()=>snapshot(c.instance,resolve(c.instance,'recursive')),/separate/);const dest=resolve(c.dir,'existing');mkdirSync(dest);writeFileSync(resolve(dest,'sentinel'),'keep');assert.throws(()=>snapshot(c.instance,dest),/EEXIST/);assert.equal(readFileSync(resolve(dest,'sentinel'),'utf8'),'keep')});
test('alpha restore verifies all snapshot bytes before creating a new instance',t=>{const c=fixture(t),backup=resolve(c.dir,'backup'),dest=resolve(c.dir,'restore');snapshot(c.instance,backup);writeFileSync(resolve(backup,'alpha-key.txt'),'tampered');assert.throws(()=>restore(backup,dest,c.release),/checksum/);assert.ok(!existsSync(dest))});
test('alpha incompatible rollback cannot change active release or create a backup',t=>{const c=fixture(t);c.manifest.compatibility.storageContract='b'.repeat(64);writeFileSync(resolve(c.release,'release.json'),JSON.stringify(c.manifest));const pointer=hash(resolve(c.instance,'current.json'));assert.throws(()=>switchRelease(c.instance,c.release,resolve(c.dir,'backup')),/Incompatible/);assert.equal(hash(resolve(c.instance,'current.json')),pointer);assert.ok(!existsSync(resolve(c.dir,'backup')))});
test('alpha config refuses plaintext origin, privileged ports and unknown overrides',()=>{const c={node:realpathSync(process.execPath),workerd:realpathSync(process.execPath),listenHost:'127.0.0.1',origin:'https://127.0.0.1:8443',port:8443,kernelPort:8788};assert.throws(()=>config({...c,origin:'http://127.0.0.1:8443'}),/HTTPS/);assert.throws(()=>config({...c,port:443}),/Unprivileged/);assert.throws(()=>config({...c,ai:true}),/fields/)});
