import {readFileSync,lstatSync,readdirSync,realpathSync} from 'node:fs';
import {resolve,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
export const PROFILE='alpha-monitor-application-v1';
export const FEATURES={ai:false,codeMode:false,workspace:false,sharing:false,registration:false,ingestion:true};
export const hash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
export const read=path=>JSON.parse(readFileSync(path,'utf8'));
export function demand(ok,message){if(!ok)throw new Error(message)}
export function regular(path){demand(lstatSync(path).isFile()&&!lstatSync(path).isSymbolicLink(),'Regular file required');return path}
export function directory(path){demand(isAbsolute(path)&&realpathSync(path)===path&&lstatSync(path).isDirectory(),'Real absolute directory required');return path}
export function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>{const p=resolve(dir,e.name);demand(!e.isSymbolicLink(),'Symlinks refused');return e.isDirectory()?files(p):[regular(p)]})}
/** Integrity is checked before any state database is opened for writing; trust still comes from local provisioning. */
export function verifyRelease(path){
 directory(path);const m=read(regular(resolve(path,'release.json')));
 demand(m.profile===PROFILE&&m.format===1&&m.targetVersion==='0.1.0-alpha.1'&&/^[a-z0-9-]{1,80}$/.test(m.buildId),'Unsupported release');
 demand(m.compatibility?.identity===5&&m.compatibility?.monitoring===1&&m.compatibility?.receiver===2&&/^[a-f0-9]{64}$/.test(m.compatibility?.storageContract),'Unsupported storage contract');
 demand(m.features&&Object.keys(m.features).length===Object.keys(FEATURES).length&&Object.entries(FEATURES).every(([k,v])=>m.features[k]===v),'Unsafe feature profile');
 const actual=files(path).map(p=>relative(path,p)).filter(p=>p!=='release.json').sort();
 demand(JSON.stringify(actual)===JSON.stringify(Object.keys(m.files).sort()),'Release file inventory mismatch');
 for(const p of actual)demand(hash(resolve(path,p))===m.files[p],'Release checksum mismatch');
 for(const p of ['cli.mjs','collector.mjs','password.mjs','server.mjs','kernel.mjs','workshop.capnp','bootstrap.capnp','app.js','index.html','style.css','bundle/server.js'])demand(Object.hasOwn(m.files,p),'Incomplete release');
 return m;
}
export function config(value){
 demand(value&&Object.keys(value).sort().join()==='kernelPort,listenHost,node,origin,port,workerd','Invalid config fields');
 const u=new URL(value.origin);demand(u.origin===value.origin&&u.protocol==='https:'&&!u.username&&!u.password,'HTTPS origin required');
 demand(['127.0.0.1','0.0.0.0'].includes(value.listenHost),'Invalid listen host');
 for(const key of ['port','kernelPort'])demand(Number.isInteger(value[key])&&value[key]>=1024&&value[key]<=65535,'Unprivileged fixed ports required');
 demand(Number(u.port||443)===value.port&&value.port!==value.kernelPort,'Port mismatch');
 for(const key of ['node','workerd'])demand(isAbsolute(value[key])&&realpathSync(value[key])===value[key]&&lstatSync(value[key]).isFile(),'Absolute runtime binary required');
 return value;
}
export function checkState(instance,m){
 const state=read(regular(resolve(instance,'state.json')));
 demand(state.profile===PROFILE&&JSON.stringify(state.compatibility)===JSON.stringify(m.compatibility),'Incompatible state; restore to a separate instance instead');
 for(const [file,want] of [['identity.sqlite',5],['monitoring.sqlite',1],['receiver.sqlite',2]]){
  const db=new DatabaseSync(regular(resolve(instance,file)),{readOnly:true});
  try{demand(db.prepare('PRAGMA user_version').get().user_version===want,'Unsupported database schema');demand(db.prepare('PRAGMA quick_check').get().quick_check==='ok','Database integrity check failed')}
  finally{db.close()}
 }
 return state;
}
/** Rollback-journal locks are released by the OS after crashes. Children retain readers until their work has stopped. */
export function lock(instance,name,exclusive){
 const db=new DatabaseSync(regular(resolve(instance,name+'.sqlite')));
 try{db.exec(exclusive?'BEGIN EXCLUSIVE':'BEGIN');db.prepare('SELECT n FROM mutex').get();return()=>{db.exec('ROLLBACK');db.close()}}
 catch(error){db.close();throw new Error('Instance busy',{cause:error})}
}
