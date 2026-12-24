// Derived observations only. A trend failure must never turn a committed receipt into a retry.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {chmodSync,lstatSync,statfsSync} from 'node:fs';
import {dirname} from 'node:path';
import {seriesKey} from '../../tools/monitoring-kit/batch.mjs';
import {demand} from '../identity/policy.mjs';

const minute=60000,hour=60*minute,day=24*hour,MiB=1048576;
const ranges={'1h':[60,minute,minute],'24h':[96,15*minute,minute],'7d':[168,hour,hour]};
const floor=(ms,step)=>Math.floor(ms/step)*step;
const key=(scope,installation,plan,series)=>createHash('sha256')
  .update(JSON.stringify([scope.businessId,scope.environment,installation,plan,series])).digest('hex');
const host=['cpu','memory','disk','inode','uptime'],status=['service','live','ready'];
const tasks=['heartbeat','success','backlog','oldest'];
const numbers=(ids,values)=>Object.fromEntries(ids.map((id,i)=>[id,values[i]]).filter(([,n])=>Number.isFinite(n)));
const task=t=>numbers(tasks,[t.last_heartbeat_at,t.last_success_at,t.backlog,t.oldest_pending_age_seconds]);
const allowed=(t,now)=>Number.isSafeInteger(t)&&t>=0&&t<=now+5000;
const validTask=(t,now)=>t&&allowed(t.observed_at,now)&&[t.last_heartbeat_at,t.last_success_at]
  .every(n=>n===null||allowed(n,Math.min(t.observed_at,now)));

function measures(group,values,at) {
  for(const [id,value] of Object.entries(values)) {
    const s=group[id]??={min:value,max:value,count:0,at,last:value};
    s.count++;
    s.min=Math.min(s.min,value);
    s.max=Math.max(s.max,value);
    if(at>=s.at)Object.assign(s,{at,last:value});
  }
}

// The receiver only publishes accepted watermark advances or a revision of its
// latest ratio window. Subtract the original contribution on a revision.
// All integer totals are decimal strings so a valid large count cannot wrap.
function ratio(group,{end,success,total,unknown}) {
  const r=group.ratio??={success:'0',total:'0',unknown:'0',count:0};
  const prev=r.tail;
  if(prev&&prev.end>end)return;
  const replace=prev?.end===end;
  for(const [id,value] of Object.entries({success,total,unknown}))
    r[id]=String(BigInt(r[id])+BigInt(value)-BigInt(replace?prev[id]:0));
  if(!replace)r.count++;
  r.tail={end,success,total,unknown};
}
function combine(before,point) {
  if(!before)return {...point};
  before.count+=point.count;
  if(point.total!==undefined) {
    for(const k of ['total','success','unknown'])before[k]=String(BigInt(before[k])+BigInt(point[k]));
  } else {
    before.max=Math.max(before.max,point.max);
    before.min=Math.min(before.min,point.min);
    if(point.at>=before.at)Object.assign(before,{at:point.at,last:point.last});
  }
  return before;
}
function project(p,id) {
  if(!p)return null;
  if(id==='ratio') {
    const {total,success,unknown,count}=p;
    return {count,total,success,unknown,value:total==='0'?null:Number(success)/Number(total)};
  }
  const {min,max,count,last}=p;
  return {min,max,count,value:id==='success'||id==='heartbeat'?max:last};
}

export function freeBytes(path) {
  const fs=statfsSync(path);
  return fs.bavail*fs.bsize;
}

export class TrendStore {
  #db; #select; #upsert; #range; #queue=[]; #space;
  lost=0;
  constructor(path,space=()=>freeBytes(dirname(path))) {
    this.#space=space;
    const stat=lstatSync(path,{throwIfNoEntry:false});
    if(stat&&(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.size>24*MiB))
      throw Error('invalid_history');
    if(!stat&&space()<256*MiB)throw Error('history_space');
    const db=this.#db=new DatabaseSync(path);
    try {
      chmodSync(path,0o600);
      db.exec('PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=20;PRAGMA cache_size=-512;PRAGMA synchronous=NORMAL');
      if(!stat)db.exec('PRAGMA page_size=4096; PRAGMA auto_vacuum=INCREMENTAL');
      if(db.prepare('PRAGMA page_size').get().page_size!==4096||
        db.prepare('PRAGMA max_page_count=6144').get().max_page_count!==6144)throw Error('history_limit');
      const version=db.prepare('PRAGMA user_version').get().user_version;
      if(!stat)db.exec(`BEGIN;
        CREATE TABLE bins(k TEXT,step INTEGER,t INTEGER,body TEXT,PRIMARY KEY(k,step,t)) WITHOUT ROWID,STRICT;
        CREATE INDEX expiry ON bins(step,t);
        CREATE INDEX oldest ON bins(t);
        CREATE TABLE operating(t INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT;
        CREATE TABLE counters(id INTEGER PRIMARY KEY CHECK(id=1), expired INTEGER, evicted INTEGER, lost INTEGER) STRICT;
        INSERT INTO counters VALUES(1,0,0,0);
        PRAGMA user_version=1; COMMIT`);
      else if(version!==1)throw Error('unknown_history');
      this.#select=db.prepare('SELECT body FROM bins WHERE k=? AND step=? AND t=?');
      this.#upsert=db.prepare('INSERT OR REPLACE INTO bins VALUES(?,?,?,?)');
      this.#range=db.prepare('SELECT t,body FROM bins WHERE k=? AND step=? AND t BETWEEN ? AND ? ORDER BY t');
    } catch(e){db.close();throw e;}
  }
  #add(k,at,now,values,window) {
    if(!allowed(at,now)||(!window&&!Object.keys(values).length))return;
    if(this.#queue.length>=128){this.lost++;return;}
    this.#queue.push({k,at,values,window});
  }
  v1(installation,application,sample,now) {
    const scope={businessId:installation.business,environment:installation.environment};
    const send=(series,at,values)=>this.#add(key(scope,installation.id,'v1',series),at,now,values);
    const {observed_at:at,values:v}=sample;
    if(!allowed(at,now))return;
    if(!application)return send('host',at,numbers(host,host.map(id=>v[id])));
    send('service',at,numbers(status,status.map(id=>({pass:1,fail:0})[v[id].state])));
    if(validTask(v.task,Math.min(at,now)))send('task',Math.min(at,v.task.observed_at),task(v.task));
  }
  v2(scope,plan,updated,now) {
    for(const event of updated) {
      const s=event.sample,k=key(scope,scope.installationId,plan,seriesKey(event));
      if(!allowed(s.observed_at,now))continue;
      if(s.window_end!==undefined) {
        const total=Object.values(s.counts).reduce((a,b)=>a+b,0);
        const {unknown,failed}=s.counts;
        this.#add(k,s.window_end,now,null,{end:s.window_end,total,success:total-unknown-failed,unknown});
      } else if(validTask(s,now))this.#add(k,s.observed_at,now,task(s));
    }
  }
  flush(now=Date.now(),operating=null) {
    if(!operating&&!this.#queue.length&&!this.lost)return;
    const db=this.#db,queue=this.#queue.splice(0);
    try {
      const space=this.#space();
      if(!Number.isFinite(space)||space<128*MiB)throw Error('disk_reserve');
      const pressure=space<512*MiB||db.prepare('PRAGMA page_count').get().page_count-
        db.prepare('PRAGMA freelist_count').get().freelist_count>=5632;
      db.exec('BEGIN IMMEDIATE');
      let expired=0,evicted=0;
      for(const [step,n] of [[minute,1440],[hour,168]]) {
        const cutoff=floor(now,step)-(n-1)*step;
        expired+=db.prepare(`DELETE FROM bins WHERE (k,step,t) IN
          (SELECT k,step,t FROM bins WHERE step=? AND t<? ORDER BY t LIMIT 128)`).run(step,cutoff).changes;
      }
      if(pressure)evicted=db.prepare(`DELETE FROM bins WHERE (k,step,t) IN
        (SELECT k,step,t FROM bins ORDER BY t LIMIT 128)`).run().changes;
      const skipped=space<256*MiB?queue.length:0;
      if(!skipped)for(const {k,at,values,window} of queue) {
        for(const [step,n] of [[minute,1440],[hour,168]]) {
          const t=floor(at,step);
          if(t<floor(now,step)-(n-1)*step||at>now+5000)continue;
          const body=this.#select.get(k,step,t)?.body;
          const bucket=body?JSON.parse(body):{};
          if(window)ratio(bucket,window);
          else measures(bucket,values,at);
          this.#upsert.run(k,step,t,JSON.stringify(bucket));
        }
      }
      if(operating) {
        const stamp=floor(now,minute);
        db.prepare('DELETE FROM operating WHERE t<=?').run(stamp-7*day);
        db.prepare('INSERT OR REPLACE INTO operating VALUES(?,?)').run(stamp,JSON.stringify({...operating,at:now,free:space,pressure}));
      }
      db.prepare('UPDATE counters SET expired=expired+?,evicted=evicted+?,lost=lost+?').run(expired,evicted,this.lost+skipped);
      db.exec('COMMIT');
      this.lost=0;
      if(pressure)try{db.exec('PRAGMA incremental_vacuum(32)');}catch{/* Committed records remain valid. */}
    } catch(error) {
      if(db.isTransaction)db.exec('ROLLBACK');
      this.lost+=queue.length;
      throw error;
    }
  }
  read(scope,installation,extension,window,now,includeApplication=true) {
    if(!Object.hasOwn(ranges,window))throw Error('invalid_range');
    const [length,width,step]=ranges[window],end=floor(now,width),start=end-(length-1)*width;
    const groups=[];
    const load=(k,ids,label)=>{
      const data=ids.map(()=>Array(length).fill(null));
      for(const row of this.#range.iterate(k,step,start,floor(now,step))) {
        const point=JSON.parse(row.body),i=Math.floor((row.t-start)/width);
        ids.forEach((id,j)=>{if(point[id])data[j][i]=combine(data[j][i],point[id]);});
      }
      groups.push({label,series:ids.map((id,j)=>({id,points:data[j].map(p=>project(p,id))}))});
    };
    if(installation) {
      const k=id=>key(scope,installation,'v1',id);
      load(k('host'),host,'主机资源');
      if(includeApplication) {
        load(k('service'),status,'主服务');
        load(k('task'),tasks,'关键任务');
      }
    }
    if(extension?.planRevision)for(const s of extension.series) {
      if(s.state==='revoked')continue;
      const id=seriesKey({definition_id:s.definitionId,sample:{dimensions:s.dimensions}});
      const labels=Object.entries(s.dimensions).map(([name,value])=>name+'='+value);
      load(key(scope,extension.installationId,extension.planRevision,id),s.template==='ratio.v1'?['ratio']:tasks,
        [s.name,s.resourceKey,...labels].join(' · '));
    }
    return {window,start,width,length,groups};
  }
  close(){this.#db.close();}
}

// Read-only session and business fences surround the history read. Plan-level
// history also requires a currently active full reader at both boundaries.
export function readTrends({store,receiver,resources,history,planned=false},token,requested,window,now=Date.now()) {
  const fence=store.beginBusinessMonitoringRead(token,requested);
  const scope={businessId:fence.business.id,environment:fence.business.environment};
  const installation=receiver.activeId(scope);
  const extension=resources?.historyAccess(token,scope,now);
  demand(history,503,'history_unavailable');
  const includeApplication=!planned||receiver.installationProfile(scope)==='application';
  const snapshot=history.read(scope,installation,extension,window,now,includeApplication);
  let until=store.describeSession(token).expiresAt*1000;
  if(extension) {
    const current=resources.historyAccess(token,scope,Date.now());
    demand(current&&current.installationId===extension.installationId&&current.planRevision===extension.planRevision&&
      JSON.stringify(current.series)===JSON.stringify(extension.series),403,'access_changed');
    until=Math.min(until,current.authorizationExpiresAt,extension.authorizationExpiresAt);
  }
  demand(receiver.activeId(scope)===installation,409,'installation_changed');
  store.finishBusinessMonitoringRead(token,fence);
  demand(until>Date.now(),403,'access_expired');
  return {scope,evaluatedAt:now,authorizationExpiresAt:until,health:'unknown',...snapshot};
}
