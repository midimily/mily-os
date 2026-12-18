// Runs outside the platform. It has its own state, clock and event stream, never a
// login, publisher, AI key or access to the monitored server's database.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {request as https} from 'node:https';
import {request as http} from 'node:http';
import {chmodSync} from 'node:fs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';
import {Outbox} from './notifications.mjs';
import {FRESH_FOR} from './self-check.mjs';

export const INTERVAL=60000, GAP=90000;
const LIMIT=16384;
const results={
  page_match:'pass',pulse_fresh:'pass',deadline:'fail',https_failed:'fail',request_failed:'fail',
  response_incomplete:'fail',response_too_large:'fail',unexpected_http:'fail',page_mismatch:'fail',
  pulse_stalled:'fail',pulse_unavailable:'fail',access_denied:'unknown',pulse_invalid:'unknown',
  pulse_degraded:'unknown',observer_error:'unknown'
};
const clock=value=>Number.isSafeInteger(value)&&value>0;
export function inspectEntry(status,type,bytes) {
  if(status!==200) return 'unexpected_http';
  if(!/^text\/html(?:\s*;|$)/i.test(type)) return 'page_mismatch';
  const text=bytes.toString('utf8');
  return ['<title>产品监控 · 米立 AI</title>','id="login-form"','src="/app.js"','</html>']
    .every(marker=>text.includes(marker))?'page_match':'page_mismatch';
}
export function inspectPulse(status,type,bytes,now) {
  if([401,403].includes(status)) return 'access_denied';
  if(status!==200) return 'unexpected_http';
  if(type!=='application/json') return 'pulse_invalid';
  let p;
  try {p=parseJson(bytes);} catch {return 'pulse_invalid';}
  if(p?.format!==1 || p.subject!=='mily-platform' || !clock(p.observedAt) ||
    Math.abs(now-p.observedAt)>15000) return 'pulse_invalid';
  if(p.status==='unavailable') return 'pulse_unavailable';
  if(p.status==='degraded') return 'pulse_degraded';
  if(p.status!=='ready' || !Array.isArray(p.reasons) || p.reasons.length ||
    !/^[a-f0-9]{32}$/.test(p.bootId) || !clock(p.sequence) ||
    !clock(p.committedAt) || p.committedAt>now+5000) return 'pulse_invalid';
  return now-p.committedAt>=FRESH_FOR?'pulse_stalled':'pulse_fresh';
}

function probe(transport,options,inspect) {
  return new Promise(resolve=>{
    let req,finished=false;
    function done(value) {
      if(finished) return;
      finished=true;
      clearTimeout(timer);
      resolve(value);
      req?.destroy();
    }
    const timer=setTimeout(()=>done('deadline'),8000);
    try {
      req=transport({...options,agent:false,maxHeaderSize:8192},res=>{
        let size=0;
        const chunks=[];
        res.on('aborted',()=>done('response_incomplete'));
        res.on('error',()=>done('response_incomplete'));
        res.on('data',chunk=>{
          size+=chunk.length;
          if(size>LIMIT) return done('response_too_large');
          chunks.push(chunk);
        });
        res.on('end',()=>{
          if(!res.complete) return done('response_incomplete');
          try {done(inspect(res.statusCode,res.headers['content-type']??'',Buffer.concat(chunks),Date.now()));}
          catch {done('observer_error');}
        });
      });
      req.on('error',e=>done(['EMFILE','ENFILE','ENOMEM','ENOBUFS','EACCES','EPERM'].includes(e.code)?
        'observer_error':transport===https?'https_failed':'request_failed'));
      req.end();
    } catch {done('observer_error');}
  });
}

// Fixed entrypoint. No redirects, proxy credentials, cookies or arbitrary target.
export const probeEntry=()=>probe(https,{hostname:'mily.midimily.com',port:8447,path:'/',
  rejectUnauthorized:true,headers:{'cache-control':'no-cache','accept':'text/html'}},inspectEntry);

// Only the isolated interoperability suite calls this. Never send any lab key off-host.
export function probeLocal(port,reader) {
  if(!Number.isInteger(port)||port<1024||port>65535||typeof reader!=='string'||!/^[a-f0-9]{64}$/.test(reader))
    throw Error('invalid_local_probe');
  return probe(http,{hostname:'127.0.0.1',port,path:'/v2/self-check',
    headers:{authorization:'Bearer '+reader}},inspectPulse);
}

export class Observer {
  #db;
  #target;
  #outbox;
  constructor(file,target,{notifications=false}={}) {
    if(!['entry','loopback'].includes(target)) throw Error('invalid_target');
    this.#target=target;
    const db=this.#db=new DatabaseSync(file);
    try {
      if(file!==':memory:') chmodSync(file,0o600);
      if(notifications===true) this.#outbox=new Outbox(db,target);
      db.exec(`PRAGMA synchronous=FULL; PRAGMA busy_timeout=500;
        CREATE TABLE IF NOT EXISTS watches(
          target TEXT PRIMARY KEY, last INTEGER NOT NULL, result TEXT NOT NULL,
          streak INTEGER NOT NULL, since INTEGER NOT NULL, incident TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS transitions(
          id INTEGER PRIMARY KEY, target TEXT NOT NULL, incident TEXT NOT NULL,
          kind TEXT NOT NULL, seen INTEGER NOT NULL, confirmed INTEGER NOT NULL, reason TEXT NOT NULL
        ) STRICT;`);
    } catch(e){db.close();throw e;}
  }
  close(){this.#db.close();}
  #read(){return this.#db.prepare('SELECT * FROM watches WHERE target=?').get(this.#target);}
  status(now=Date.now()){
    if(!clock(now)) throw Error('invalid_time');
    const row=this.#read();
    const observer=!row?'not_started':now<row.last?'clock_skew':now-row.last>=GAP?'stale':'current';
    const kind=row && results[row.result];
    return {target:this.#target,observer,lastAt:row?.last??null,reason:row?.result??null,
      reachability:observer!=='current'||kind==='unknown'?'unknown':kind==='fail'?
        (row.incident?'unreachable':'suspect'):(row.incident?'recovering':'reachable'),
      incident:row?.incident??null,notification:this.#outbox?.status()??'not_sent',businessHealth:'unknown'};
  }
  flush(send,now=Date.now()){
    if(!this.#outbox) throw Error('notifications_disabled');
    return this.#outbox.flush(send,now);
  }
  history(){
    return this.#db.prepare('SELECT * FROM transitions WHERE target=? ORDER BY id DESC LIMIT 64').all(this.#target);
  }
  record(reason,now=Date.now()){
    if(!clock(now)||!Object.hasOwn(results,reason) ||
        (this.#target==='entry' && reason.startsWith('pulse_')) ||
        (this.#target==='loopback' && reason==='page_match')) throw Error('invalid_observation');
    const db=this.#db, target=this.#target;
    db.exec('BEGIN IMMEDIATE');
    try {
      const old=this.#read(),delta=old?now-old.last:Infinity;
      if(delta<INTERVAL/2) throw Error(delta<0?'clock_regression':'too_soon');
      const kind=results[reason], consecutive=delta<GAP && results[old?.result]===kind;
      const streak=consecutive?Math.min(2,old.streak+1):1;
      const since=consecutive?old.since:now;
      let incident=old?.incident??null,event=null;
      if(streak===2 && ((!incident && kind==='fail') || (incident && kind==='pass'))){
        const id=incident??randomUUID();
        const action=incident?'recovered':'opened';
        db.prepare('INSERT INTO transitions(target,incident,kind,seen,confirmed,reason) VALUES(?,?,?,?,?,?)')
          .run(target,id,action,since,now,reason);
        event={id,action,since,confirmedAt:now};
        this.#outbox?.enqueue(event,reason);
        incident=incident?null:id;
        db.prepare(`DELETE FROM transitions WHERE target=? AND id NOT IN
          (SELECT id FROM transitions WHERE target=? ORDER BY id DESC LIMIT 64)`).run(target,target);
      }
      db.prepare('INSERT OR REPLACE INTO watches VALUES(?,?,?,?,?,?)').run(target,now,reason,streak,since,incident);
      const result={...this.status(now),event};
      db.exec('COMMIT');
      return result;
    } catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
  }
}
