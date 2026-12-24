import {request} from 'node:https';
import {sampleHost} from '../../p0/collector/sample.mjs';
import {parseJson} from '../monitoring-kit/input.mjs';
import {packet,reporter,requireThat as check,sha} from './sdk.mjs';
import {binding,encode,source,locked,publicState} from './spool.mjs';

function localRequest({port,ca,token,path,body}){
  const headers={authorization:'Bearer '+token,host:'localhost:'+port};
  if(body)Object.assign(headers,{'content-type':'application/json','content-length':Buffer.byteLength(body)});
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,servername:'localhost',agent:false,ca,rejectUnauthorized:true,
      method:body?'POST':'GET',headers,path,signal:AbortSignal.timeout(6000)},res=>{
      const chunks=[];
      let size=0;
      res.on('error',reject);
      res.on('data',data=>{
        size+=data.length;
        if(size>4096)res.destroy(Error('oversized_response'));
        else chunks.push(data);
      });
      res.on('end',()=>{
        try{
          const status=res.statusCode;
          resolve({status,value:status===200?parseJson(Buffer.concat(chunks)):null});
        }catch(error){reject(error);}
      });
    });
    req.on('error',reject);
    req.end(body);
  });
}

export function once(folder,transport=localRequest,clock=Date.now){
  return locked(folder,false,async(state,save)=>{
    const {config:c,caDigest}=state.current,host=c.kind==='host';
    const result=name=>publicState(state,name);
    function commit(name){save(state);return result(name);}
    function pause(reason){state.enabled=false;state.pause=reason;return commit('paused');}
    function retry(){
      state.attempts=Math.min(20,state.attempts+1);
      state.retryAt=clock()+Math.min(300000,1000*2**(state.attempts-1));
      return commit('retry');
    }
    if(state.removed)return result('removed');
    if(!state.enabled)return result(state.pause?'paused':'disabled');
    if(clock()>=c.expires_at)return pause('plan_expired');
    if(clock()<state.retryAt)return result('backoff');
    const {ca,token,proposal,manifest}=binding(c);
    check(sha(ca)===caDigest,'ca_changed');
    if(!state.head){
      const snapshot=c.sourceFile?source(c.sourceFile):await sampleHost();
      const fingerprint=sha(JSON.stringify(snapshot));
      if(fingerprint===state.lastSource)return result('unchanged');
      const encoded=encode(c,manifest,state.stream,state.next,snapshot);
      state.head={body:encoded.body,fingerprint,digest:sha(encoded.body)};
      save(state);
    }
    const {body,fingerprint,digest}=state.head;
    const item=parseJson(Buffer.from(body));
    const encoded=packet(c.kind,item,manifest,c.plan_revision);
    check(encoded.body===body&&sha(body)===digest&&item.stream_id===state.stream&&
      item.sequence===state.next,'queue_corrupt');
    const send=(path,data)=>transport({port:Number(new URL(c.origin).port),ca,token,path,body:data});
    const refuse=status=>status===429||status>=500?retry():pause('http_'+status);
    if(!host){
      let active;
      try{active=await send('/v2/plans/active');}catch{return retry();}
      if(active.status!==200)return refuse(active.status);
      try{reporter(c,proposal,active.value);}catch{return pause('plan_mismatch');}
    }
    if(clock()>=c.expires_at)return pause('plan_expired');
    let response;
    try{response=await send(host?'/collector/v1/host':'/collector/v2/batches',body);}catch{return retry();}
    if(response.status!==200)return refuse(response.status);
    let status;
    try{status=encoded.match(response.value);}catch{return pause('receipt_mismatch');}
    state.ack={sequence:state.next,status,confirmedAt:clock()};
    state.next++;
    state.head=null;
    state.lastSource=fingerprint;
    state.attempts=state.retryAt=0;
    return commit(status);
  });
}
