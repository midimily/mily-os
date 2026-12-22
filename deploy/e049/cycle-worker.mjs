// Single activation per UTC slot. Never store prompts, provider text or credentials.
import {createServer} from 'node:net';
import {chmodSync,lstatSync,readFileSync,writeFileSync,unlinkSync,renameSync} from 'node:fs';
import {once} from 'node:events';
import {CostLedger} from '../../p0/analysis/cost.mjs';
import {ledgerPath} from '../../p0/analysis/platform.mjs';
import {analyzeCycle} from '../../p0/analysis/cycle.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';

const dir='/run/mily-ai-cycle',socket=dir+'/collect.sock';
async function readSample(){
  const old=lstatSync(socket,{throwIfNoEntry:false});
  if(old){
    if(!old.isSocket()||old.uid!==process.getuid())throw Error();
    unlinkSync(socket);
  }
  const server=createServer();
  const deadline=AbortSignal.timeout(12000);
  try{
    server.listen(socket);
    await once(server,'listening',{signal:deadline});
    chmodSync(socket,0o660);
    const [client]=await once(server,'connection',{signal:deadline});
    client.setTimeout(2000,()=>client.destroy());
    const parts=[];
    let size=0;
    for await(const chunk of client){
      size+=chunk.length;
      if(size>2048)throw Error();
      parts.push(chunk);
    }
    return parseJson(Buffer.concat(parts));
  }finally{server.close();}
}
function secret(){
  const path=process.env.CREDENTIALS_DIRECTORY;
  if(path!=='/run/credentials/mily-ai-cycle.service')throw Error();
  return readFileSync(path+'/openai','utf8').trim();
}
process.umask(0o077);
try{
  const sample=await readSample();
  if(!sample)throw Error();
  const ledger=new CostLedger(ledgerPath('/var/lib/mily-analysis'),{existing:true});
  try{
    const result=await analyzeCycle({sample,ledger,key:secret});
    if(result.state!=='repeated'){
      const file=dir+'/.new-'+process.pid;
      writeFileSync(file,JSON.stringify(result),{flag:'wx',mode:0o600});
      chmodSync(file,0o640);
      renameSync(file,dir+'/latest.json');
    }
    console.log(JSON.stringify({analysis:result.state,at:result.at}));
  }finally{ledger.close();}
}catch{console.error('mily-os analysis unavailable');process.exitCode=1;}
