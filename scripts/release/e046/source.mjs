// Read the peer's aggregate receipt as data. Never import or execute the peer's scripts.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {latestReceipt} from '../e045/admission.mjs';
import {signed} from '../e045/peer.mjs';

export const version='viteai-e045c-review-v1.1';
const home=join(root,'../vite-ai-site/output/deploy',version);
const key='9f536a5b51d4577b72954322b536b90cd3fb8809c8c150325f17c4686bd7a414';
const sumsPin='eab2f84bb63bcb9eaecb2b5dc0bec73216521f6fcda25fa09b151021f7d1bf42';
const zipPin='1d68947505277639689b93e55f8dd65f027e738a9b0541c05cd4d6928d400525';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function verifyFile(path,pin){
  const s=lstatSync(path);
  assert(s.isFile()&&s.nlink===1&&s.size>0&&s.size<=131072&&realpathSync(path)===path);
  assert.equal(sha(readFileSync(path)),pin);
}

export function verifyKit(dir=home){
  verifyFile(dir+'.zip',zipPin);
  const sums=signed(dir,'SHA256SUMS','test-public.pem',key);
  assert.equal(sha(sums),sumsPin);
  const entries=sums.toString('ascii').trimEnd().split('\n');
  assert.equal(entries.length,12);
  for(const line of entries){
    const [,pin,name]=/^([0-9a-f]{64})  ([a-zA-Z0-9_.-]+)$/.exec(line);
    verifyFile(join(dir,name),pin);
  }
  return {version,zipSha256:zipPin,verifiedFiles:entries.length};
}

const uint=(n,max=4102444800000)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const pct=n=>Number.isFinite(n)&&n>=0&&n<=100;
const bool=n=>typeof n==='boolean';
const fields=(o,names)=>{
  assert(o&&Object.getPrototypeOf(o)===Object.prototype);
  assert.deepEqual(Object.keys(o).sort(),names.split(' ').sort());
};
const stages='product writers v1 db_connect columns indexes heartbeat account grants traffic pool_before pool_start pool_recent writers_end product_end'.split(' ');
const reasons=['space_low','inode_low','io_full_high','memory','cpu','unknown'];
function storage(s,status){
  fields(s,'stoppedAt availableMiB inodeFreePercent ioFullAvg10 ioPeakAvg10 reasons rechecks');
  const {reasons:r,availableMiB:space,inodeFreePercent:inode,ioFullAvg10:io,ioPeakAvg10:peak,rechecks}=s;
  assert(Array.isArray(r)&&Array.isArray(rechecks)&&rechecks.length<=2);
  assert.deepEqual(r,reasons.filter(k=>r.includes(k)));
  assert.equal(status,!r.length?null:reasons.slice(0,3).includes(r[0])?'storage':r[0]);
  assert(status?stages.includes(s.stoppedAt):s.stoppedAt===null);
  assert((space===null||uint(space,2**48))&&[inode,io,peak].every(n=>n===null||pct(n)));
  if(!r.includes('unknown')){
    assert(space!==null&&[inode,io,peak].every(pct)&&peak>=io);
    assert.equal(space<1024,r.includes('space_low'));
    // The source rounds the percentage to four decimal places after testing the raw fraction.
    if(inode!==5)assert.equal(inode<5,r.includes('inode_low'));
    assert.equal(io>=1,r.includes('io_full_high'));
  }
  for(const item of rechecks){
    fields(item,'stage before after');
    assert(stages.includes(item.stage)&&pct(item.before)&&item.before>=1);
    assert(item.after===null||pct(item.after));
    if(peak!==null)assert(peak>=item.before&&(item.after===null||peak>=item.after));
  }
  if(r.length===1&&r[0]==='io_full_high')assert.equal(rechecks.length,2);
  return {reasons:r,space,inode,io,peak,waits:rechecks.length,stop:s.stoppedAt};
}

function checkWriters(w){
  if(!w)return 'unknown';
  fields(w,'units v17Mode confirmed e039Lock shadowLock matched');
  assert(Array.isArray(w.units)&&w.units.length===4&&w.units.every(u=>['enabled','active','idle','absent','unknown'].includes(u)));
  assert(['off','shadow','test','unknown'].includes(w.v17Mode));
  assert([w.confirmed,w.e039Lock,w.shadowLock].every(bool)&&(w.matched===null||bool(w.matched)));
  const active=u=>u==='enabled'||u==='active';
  if(w.confirmed||w.e039Lock||w.shadowLock||w.v17Mode==='shadow'||w.units.slice(0,2).some(active))return 'conflict';
  if(w.matched!==true||w.v17Mode==='unknown'||w.units.includes('unknown'))return 'unconfirmed';
  if(w.v17Mode!=='test'&&w.units.slice(2).some(active))return 'review';
  return 'none_seen';
}

const anomalies='layout time method_path status duration out_of_window non_api unknown_scope unknown_minute clipped_head partial_tail line_limit config_unavailable config_layout config_target layout_variant minutes_missing clock_order format pressure unavailable unsafe rotated limit partial unattributed_5xx empty_request'.split(' ');
function row(x){
  fields(x,'n errors p95ms');
  assert(uint(x.n,40000)&&(x.errors===null||uint(x.errors,x.n))&&(x.p95ms===null||uint(x.p95ms,999999999)));
  if(!x.n)assert(x.errors===0&&x.p95ms===null);
}
function traffic(t,issues){
  if(t===null){issues.push('traffic_missing');return null;}
  fields(t,'state windows'+(Object.hasOwn(t,'overall')?' overall':'')+(Object.hasOwn(t,'anomalies')?' anomalies':''));
  assert(['ok','pressure','unavailable','unsafe','format','rotated','limit','partial'].includes(t.state));
  const {windows,overall:total=null,anomalies:counts={}}=t;
  assert(Array.isArray(windows)&&windows.length===(t.state==='ok'?9:0));
  assert(Object.getPrototypeOf(counts)===Object.prototype);
  for(const [name,n] of Object.entries(counts)){
    assert(anomalies.includes(name)&&uint(n,40000));
    if(!['non_api','out_of_window','clipped_head'].includes(name))issues.push('traffic_review');
  }
  const rows=windows.filter(w=>w!==null);
  rows.forEach(row);
  if(total!==null){
    row(total);
    assert(rows.length===9&&total.n===rows.reduce((n,r)=>n+r.n,0));
    assert.equal(total.errors,rows.some(r=>r.errors===null)?null:rows.reduce((n,r)=>n+r.errors,0));
  }
  const complete=rows.filter(r=>r.n>=20&&r.p95ms!==null&&r.errors!==null).length;
  if(complete!==9||total?.p95ms==null||total.errors===null)issues.push('traffic_insufficient');
  if(rows.some(r=>r.errors>0))issues.push('http_5xx');
  return {complete,requests:total?.n??null,errors:total?.errors??null,p95ms:total?.p95ms??null};
}

function pool(data,issues){
  fields(data,'before start recent');
  let covered=0,signals=0;
  for(const group of Object.values(data)){
    if(group===null){issues.push('pool_incomplete');continue;}
    fields(group,'timeouts acquireFailures saturated unclassified missingMinutes');
    const count=group.timeouts+group.acquireFailures+group.unclassified;
    assert(Object.values(group).every(n=>uint(n,2048))&&group.saturated<=count&&count<=2048&&group.missingMinutes<3);
    if(group.missingMinutes)issues.push('pool_incomplete');
    if(count)issues.push('pool_signals');
    covered+=3-group.missingMinutes;
    signals+=count;
  }
  return {covered,signals:covered?signals:null,wait:'unknown'};
}

export function assessSource(x,now){
  fields(x,'format tool target decision observedMs pressure storage product database writers v1 traffic pool');
  assert(x.format===2&&x.tool===version&&x.target==='A'&&x.decision==='hold');
  const {product:p,database:d,v1:v,observedMs:at}=x;
  assert(uint(at)&&at>1600000000000&&uint(now));
  const issues=[];
  if(now<at||now-at>=180000)issues.push('source_refresh');
  const disk=storage(x.storage,x.pressure);
  if(x.pressure)issues.push('pressure');
  if(p!==null){
    fields(p,'stable gate restarts coversWindow');
    assert(['configured_on','configured_off','unknown'].includes(p.gate)&&uint(p.restarts,2**32));
    assert(p.stable===null?p.coversWindow===null:bool(p.stable)&&bool(p.coversWindow));
  }
  if(!p?.stable||!p.coversWindow||p.restarts!==0)issues.push('product_window');
  fields(d,'state columns index primary heartbeat ageSeconds account single leastPrivilege');
  assert(['unavailable','unsupported','observed','pressure','timeout'].includes(d.state));
  assert(['absent','present','locked_or_expired','host_conflict','unknown'].includes(d.account));
  assert(['unknown','missing','future','recent','stale'].includes(d.heartbeat));
  assert([d.columns,d.index,d.primary,d.single,d.leastPrivilege].every(n=>n===null||bool(n)));
  if(['recent','stale'].includes(d.heartbeat)){
    assert(d.primary===true&&uint(d.ageSeconds,1e11)&&(d.ageSeconds<900)===(d.heartbeat==='recent'));
  }else assert.equal(d.ageSeconds,null);
  if(d.state!=='observed'||!d.columns||!d.index||!d.primary)issues.push('schema');
  if(p?.gate!=='configured_on'||d.heartbeat!=='recent'||d.ageSeconds*1000+now-at>=900000)issues.push('worker');
  if(d.account!=='present'||!d.single||!d.leastPrivilege)issues.push(d.account==='absent'?'account_absent':'permissions');
  assert(x.writers===null||typeof x.writers==='object');
  const writers=checkWriters(x.writers);
  if(writers!=='none_seen')issues.push('writers');
  if(v!==null){
    fields(v,'observedMs lastThree dualStored live ageSeconds');
    assert(uint(v.observedMs)&&v.observedMs>1600000000000&&v.observedMs<=at&&uint(v.ageSeconds,86400));
    assert(bool(v.lastThree)&&bool(v.dualStored)&&['pass','fail','unknown'].includes(v.live));
  }
  if(!v?.lastThree||!v.dualStored||v.live!=='pass'||now-v.observedMs+1000*v.ageSeconds>=180000)issues.push('v1_receipts');
  const sample=traffic(x.traffic,issues);
  const connectionPool=pool(x.pool,issues);
  return {at,disk,writers,account:d.account,heartbeat:d.heartbeat,heartbeatAge:d.ageSeconds,
    dbState:d.state,connectionPool,sample,issues:[...new Set(issues)]};
}

export function readSource(now,dir=home){
  const record=latestReceipt(join(dir,'observations'),/^A-\d{13}\.json$/);
  if(!record)return {at:null,issues:['source_missing']};
  assert.equal(record.name,'A-'+record.value.observedMs+'.json');
  return assessSource(record.value,now);
}
