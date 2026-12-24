// Independent clock while the main test runs CLIs and browser actions.
import {workerData,parentPort} from 'node:worker_threads';
import {request} from 'node:https';
import {setTimeout as delay} from 'node:timers/promises';
import {readFileSync} from 'node:fs';
const {port,credential,caFile,sample}=workerData;
const ca=readFileSync(caFile),token=readFileSync(credential,'utf8');
let running=true,count=0,missed=0;
parentPort.once('message',()=>running=false);
function send(sequence){
  const body=JSON.stringify({...sample,sequence,observed_at:Date.now()});
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,servername:'localhost',ca,method:'POST',agent:false,path:'/collector/v1/host',
      signal:AbortSignal.timeout(3000),headers:{host:'localhost:'+port,authorization:'Bearer '+token,
        'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
      let data='';
      res.on('data',b=>data+=b);
      res.on('end',()=>{
        try{
          const result=JSON.parse(data);
          resolve(res.statusCode===200&&result.status==='stored'&&result.sequence===sequence&&result.stream_id===sample.stream_id);
        }catch{resolve(false);}
      });
    });
    req.on('error',reject);
    req.end(body);
  });
}
const began=Date.now();
while(running){
  count++;
  if(!await send(count).catch(()=>false))missed++;
  if(count===1)parentPort.postMessage('ready');
  await delay(Math.max(0,began+500*count-Date.now()));
}
parentPort.postMessage({count,missed});
