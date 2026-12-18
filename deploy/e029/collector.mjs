// Runs exclusively as the collector account. No argument or output contains a token.
import {readFileSync,writeFileSync,existsSync,lstatSync,unlinkSync,realpathSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {connect} from 'node:tls';
import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {sampleApplication} from './p0/collector/application-sample.mjs';
const home = dirname(fileURLToPath(import.meta.url));
const base = '/srv/mily-collector-e029/private';
const current = base+'/current';
const config = JSON.parse(readFileSync(resolve(home,'collector.json')));
const installed = current+'/config/collector.json';
const credential = current+'/config/installation-token.txt';
function require(ok,message) {if (!ok) throw Error(message);}
function privateFile(file) {
  const st = lstatSync(file);
  require(realpathSync(file)===file && st.isFile() && st.nlink===1 && st.uid===process.getuid() &&
          (st.mode&0o777)===0o600, 'Insecure collector input');
  return readFileSync(file,'utf8');
}
function validate() {
  require(isDeepStrictEqual(JSON.parse(privateFile(installed)),{...config,credentialFile:credential,
    stateDirectory:current+'/data'}),'Installed configuration differs');
  const token = privateFile(credential);
  require(/^mi_[A-Za-z0-9_-]{43}$/.test(token),'Invalid installed token');
  return token;
}
async function receive() {
  let token='';
  for await (const chunk of process.stdin) {
    token+=chunk;
    require(token.length<=46,'Invalid handoff length');
  }
  require(/^mi_[A-Za-z0-9_-]{43}$/.test(token), 'Invalid handoff');
  if (!existsSync(installed)) {
    writeFileSync(config.credentialFile,token,{flag:'wx',mode:0o600});
    try {
      execFileSync(current+'/milyctl',['init-collector',resolve(home,'collector.json')],{stdio:'ignore',timeout:60000});
    } finally { unlinkSync(config.credentialFile); }
  }
  require(validate()===token,'Credential mismatch. Keep the old state and follow rotation instructions');
  return {initialized:true,reported:false};
}
function tls() {
  return new Promise(resolve=>{
    const hostname='mily.midimily.com';
    const s=connect({host:hostname,servername:hostname,port:8447,family:4,rejectUnauthorized:true});
    const timer=setTimeout(()=>finish(false),8000);
    function finish(value) {clearTimeout(timer);s.destroy();resolve(value);}
    s.once('secureConnect',()=>finish(s.authorized));
    s.once('error',()=>finish(false));
    s.once('close',()=>finish(false));
  });
}
async function probe() {
  const {values} = await sampleApplication(config.application);
  const ok = await tls();
  console.log(JSON.stringify({service:values.service.state,live:values.live.state,ready:values.ready.state,
    tls:ok?'verified':'failed',task:'not_configured',reported:false}));
  require(ok && [values.service,values.live,values.ready].every(r=>r.state==='pass'),'Collector permission or probe failed');
}
try {
  process.umask(0o077);
  require(process.getuid()!==0 && realpathSync(base)===base && lstatSync(base).uid===process.getuid() &&
          !(lstatSync(base).mode & 0o077),'Dedicated account required');
  const [action,...extra]=process.argv.slice(2);
  require(!extra.length && ['receive','probe','verify','receipt'].includes(action),'Invalid A operation');
  if (action==='receive') console.log(JSON.stringify(await receive()));
  else if (action==='probe') await probe();
  else if (action==='verify') validate();
  else {
    const event=JSON.parse(readFileSync(0,'utf8'));
    require(event.event==='collector_cycle','Missing collector cycle');
    const accepted=event.acknowledged===true && event.reportsAcknowledged>0 &&
      event.application?.acknowledged>0 && [event,event.application].every(q=>
        q.queued===0 && q.paused===0 && q.dropped===0 && q.failures===0);
    console.log(JSON.stringify({hostAcknowledged:event.reportsAcknowledged,validMetrics:event.validMetrics,
      applicationAcknowledged:event.application?.acknowledged,queuesClear:accepted,
      hostStatus:event.status??null,productionHealth:'unknown'}));
    require(accepted && event.validMetrics===5,'Incomplete receipt or missing metrics. Inspect status before retrying');
  }
} catch(e) {
  console.error('E029 A stopped: '+(e.code||'Check configuration, probes and queues'));
  process.exitCode=1;
}
