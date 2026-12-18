// Only operator-provisioned HTTPS relays implementing the incident ACK contract.
// No business data, custom messages, arbitrary URLs from monitored projects, or agent tools.
import {request} from 'node:https';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';

export function relay(config,transmit=request) {
  return makeRelay('entry',config,transmit);
}

// The platform must explicitly provision an operator route for budget events.
// The independent entry watcher never receives the spending ledger or its alerts.
export function budgetRelay(config,transmit=request) {
  return makeRelay('openai_budget',config,transmit);
}

function makeRelay(target,config,transmit) {
  const routes=new Map();
  for(const name of ['primary','backup']) {
    const c=config?.[name];
    if(typeof c?.origin!=='string'||!/^https:\/\/[a-z0-9.-]+$/.test(c.origin)||
      new URL(c.origin).origin!==c.origin||typeof c.token!=='string'||!/^[a-zA-Z0-9_-]{32,256}$/.test(c.token))
      throw Error('invalid_relay');
    routes.set(name,{origin:c.origin,token:c.token});
  }
  if(config.primary.origin===config.backup.origin||config.primary.token===config.backup.token)
    throw Error('distinct_relays_required');
  return (channel,event)=>new Promise(resolve=>{
    const route=routes.get(channel);
    if(!route||event.target!==target) return resolve(false);
    const body=JSON.stringify(event);
    let req,finished=false;
    function finish(ok) {
      if(finished) return;
      finished=true;
      clearTimeout(timer);
      resolve(ok);
      req?.destroy();
    }
    const timer=setTimeout(()=>finish(false),5000);
    try {
      req=transmit(route.origin+'/v1/platform-events',{method:'POST',agent:false,rejectUnauthorized:true,
        maxHeaderSize:4096,headers:{authorization:'Bearer '+route.token,'idempotency-key':event.id,
          'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
        res.on('error',()=>finish(false));
        res.on('aborted',()=>finish(false));
        if(res.statusCode!==200||!/^application\/json(?:;|$)/i.test(res.headers['content-type']??'')) return finish(false);
        let size=0;
        const chunks=[];
        res.on('data',b=>{if((size+=b.length)>1024) finish(false);else chunks.push(b);});
        res.on('end',()=>{
          try {
            const ack=parseJson(Buffer.concat(chunks));
            finish(res.complete&&ack?.accepted===true&&ack.id===event.id);
          } catch {finish(false);}
        });
      });
      req.on('error',()=>finish(false));
      req.end(body);
    } catch {finish(false);}
  });
}

export function deliveryStatus(db,target,incident=null) {
  const row=db.prepare(`SELECT kind,state,channel,attempts,confirmed FROM deliveries
    WHERE target=? AND (? IS NULL OR incident=?) ORDER BY seq DESC LIMIT 1`).get(target,incident,incident);
  return row?{...row}:null;
}

// The same SQLite transaction persists an incident transition and its delivery intent.
export class Outbox {
  #db;
  #target;
  constructor(db,target) {
    this.#db=db;
    this.#target=target;
    db.exec(`CREATE TABLE IF NOT EXISTS deliveries(
      seq INTEGER PRIMARY KEY, target TEXT NOT NULL, incident TEXT NOT NULL,
      kind TEXT NOT NULL, reason TEXT NOT NULL, confirmed INTEGER NOT NULL,
      due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'pending', channel TEXT, lease TEXT,
      UNIQUE(target,incident,kind)
    ) STRICT;`);
  }
  enqueue(event,reason) {
    const db=this.#db;
    db.prepare(`INSERT INTO deliveries(target,incident,kind,reason,confirmed,due)
      VALUES(?,?,?,?,?,?)`).run(this.#target,event.id,event.action,reason,event.confirmedAt,event.confirmedAt);
    db.prepare(`DELETE FROM deliveries WHERE target=? AND state IN ('accepted','unconfirmed') AND seq NOT IN
      (SELECT seq FROM deliveries WHERE target=? ORDER BY seq DESC LIMIT 128)`).run(this.#target,this.#target);
  }
  status(incident=null){return deliveryStatus(this.#db,this.#target,incident);}
  async flush(send,now,incident=null) {
    if(!Number.isSafeInteger(now)||now<=0||typeof send!=='function') throw Error('invalid_dispatch');
    const db=this.#db, target=this.#target;
    // A crash can occur after sending and before recording the ACK. Replay the
    // same idempotency key after lease expiry. Never advance recovery out of order.
    const lease=crypto.randomUUID();
    const row=db.prepare(`UPDATE deliveries SET lease=?,due=?,attempts=attempts+1
      WHERE seq=(SELECT min(seq) FROM deliveries WHERE target=? AND state='pending' AND (? IS NULL OR incident=?))
      AND due<=? RETURNING *`).get(lease,now+30000,target,incident,incident,now);
    if(!row) return null;
    const event=Object.freeze({format:1,target,id:row.incident+'.'+row.kind,incident:row.incident,
      action:row.kind,reason:row.reason,confirmedAt:row.confirmed});
    const opening=db.prepare("SELECT channel FROM deliveries WHERE target=? AND incident=? AND kind='opened'").get(target,row.incident);
    const order=opening?.channel==='backup'?['backup','primary']:['primary','backup'];
    let channel=null;
    for(const name of order) {
      try {if(await send(name,event)===true){channel=name;break;}} catch { /* no ACK */ }
    }
    const state=channel?'accepted':row.attempts>=3?'unconfirmed':'pending';
    const done=db.prepare(`UPDATE deliveries SET state=?,channel=?,due=?,lease=NULL
      WHERE seq=? AND lease=?`).run(state,channel,now+60000*row.attempts,row.seq,lease);
    if(!done.changes) throw Error('lost_delivery_lease');
    return {state,channel,attempts:row.attempts,action:row.kind};
  }
}
