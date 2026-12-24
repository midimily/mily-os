// Test-only receiver. SQLite never opens a filesystem path.
import {DatabaseSync} from 'node:sqlite';
import {MetricStore} from '../../p0/platform/ingest.mjs';
import {validateProposal} from '../monitoring-kit/exchange.mjs';
import {parseJson} from '../monitoring-kit/input.mjs';
import {packet,reporter,requireThat,scope,sha} from './sdk.mjs';

export function simulate({project_key,environment,proposal,expiresAt,limit=100000}){
  scope(project_key,environment);
  requireThat(Number.isSafeInteger(expiresAt)&&expiresAt>0&&Number.isSafeInteger(limit)&&limit>0,'invalid_receiver');
  const receipt={format:1,project_key,environment,state:'active',reason:null};
  let binding,prepare;
  if(proposal){
    const {manifest,sha256,baseSha256}=validateProposal(proposal);
    const planRevision=sha(JSON.stringify(['offline',project_key,environment,sha256]));
    Object.assign(receipt,{manifest_sha256:sha256,revision:manifest.revision,plan_revision:planRevision,base_sha256:baseSha256});
    prepare=reporter({project_key,environment,plan_revision:planRevision,expires_at:expiresAt},proposal,receipt);
    binding={manifest,planRevision,businessId:project_key,environment,installationId:'synthetic',ttlMs:180000};
  }
  const db=new DatabaseSync(':memory:'),store=new MetricStore(db);
  const seen=new Map();
  let revoked=false,points=0,latest;
  function live(now){
    requireThat(!revoked,'grant_revoked');
    requireThat(Number.isSafeInteger(now)&&now>=0&&now<expiresAt,'plan_expired');
  }
  return {
    prepare,receipt:binding?receipt:null,
    accept(kind,body,now){
      live(now);
      requireThat(typeof body==='string'&&Buffer.byteLength(body)<=(kind==='host'?4096:8192),'payload_too_large');
      const data=parseJson(Buffer.from(body));
      if(kind==='host'){
        packet(kind,data);
        const {stream_id,sequence}=data,key=stream_id+'/'+sequence;
        const digest=sha(JSON.stringify([data.observed_at,...['cpu','memory','disk','inode','uptime'].map(k=>data.values[k])]));
        const prior=seen.get(key);
        requireThat(!prior||prior===digest,'sample_conflict');
        if(!prior){
          requireThat(seen.size<1024,'simulation_capacity');
          seen.set(key,digest);
          const stamp=Math.min(data.observed_at,now);
          if(!latest||stamp>=latest.stamp)latest={stamp,skew:data.observed_at>now+5000,values:data.values};
        }
        return {stream_id,sequence,status:prior?'duplicate':'stored'};
      }
      requireThat(kind==='business'&&binding,'business_not_configured');
      db.exec('BEGIN');
      try{
        const ack=store.accept(binding,data,now);
        const charge=ack.status==='stored'?data.events.length:0;
        requireThat(points+charge<=limit,'write_limit');
        db.exec('COMMIT');
        points+=charge;
        return ack;
      }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
    },
    read(now){
      live(now);
      const quality=!latest?'missing':latest.skew?'clock_skew':latest.stamp+180000<=now?'expired':
        Object.values(latest.values).includes(null)?'partial':'fresh';
      return {host:{quality,records:seen.size},points,coverage:binding?store.read(binding,now).coverage:null};
    },
    revoke(){revoked=true;},
    close(){db.close();}
  };
}
