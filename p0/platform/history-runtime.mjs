import {lstatSync,readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {TrendStore} from './trends.mjs';
import {archiveEvidence} from '../alpha/diagnostics.mjs';

const production={businessId:'vite-ai',environment:'production'};
function safe(read) {try {return read();}catch{return null;}}
function memory(file) {
  return safe(()=>{
    const path=readFileSync('/proc/self/cgroup','utf8').match(/^0::(\/[^\n]*)$/m)?.[1];
    if(!path||path.includes('..'))return null;
    const raw=readFileSync(join('/sys/fs/cgroup',path,file),'utf8').trim();
    return /^\d+$/.test(raw)?Number(raw):null;
  });
}
function size(path) {
  return safe(()=>{
    const st=lstatSync(path);
    return st.isFile()&&st.nlink===1?st.size:null;
  });
}
export function operatingSample(receiver,run,release) {
  const id=safe(()=>receiver.activeId(production));
  const stores=['resources','resources-production','resources-bot'].map(d=>size(d+'/platform.sqlite')).filter(n=>n!==null);
  return {run,release,memory:memory('memory.current'),swap:memory('memory.swap.current'),webRss:process.memoryUsage.rss(),
    available:safe(()=>Number(readFileSync('/proc/meminfo','utf8').match(/^MemAvailable:\s+(\d+) kB/m)[1])*1024),
    receiver:size('receiver.sqlite'),resources:stores.length?stores.reduce((a,b)=>a+b,0):null,history:size('trends.sqlite'),
    archiveFiles:archiveEvidence(production,id)?.files??null};
}

// The minute sampler can miss a gap that ends before its next tick. Record
// the most recent closed gap per stream in the existing operating sample.
// Inputs come only from the receiver's after-commit, non-duplicate callback.
export function arrivalTracker() {
  const gaps={host:null,application:null,clockFault:false};
  const last={lastHost:null,lastApplication:null};
  return {
    stored(i,app,now){
      if(i.id!=='vite-ai-production-a'||i.business!==production.businessId||i.environment!==production.environment)return;
      const key=app?'lastApplication':'lastHost',prior=last[key];
      if(!Number.isSafeInteger(now)||now<=0||(prior!==null&&now<prior)){
        gaps.clockFault=true;
        return;
      }
      if(prior!==null&&now-prior>=180000)
        gaps[app?'application':'host']={endMs:now,durationMs:now-prior};
      last[key]=now;
    },
    snapshot(){return {...last,arrivalGaps:{...gaps}};}
  };
}

// One writer on B. Observations are offered after the primary transaction and
// flushed by time, never in a browser request. No backpressure on the sender.
export function startHistory(receiver,release,{trackPilot=true}={}) {
  const run=randomUUID(),arrivals=trackPilot?arrivalTracker():null;
  let history,tick=0,failures=0;
  function flush(sample=false) {
    try {
      history??=new TrendStore('trends.sqlite');
      history.flush(Date.now(),sample&&arrivals?{...operatingSample(receiver,run,release),...arrivals.snapshot()}:null);
      failures=0;
    } catch {
      if(++failures===1)process.emitWarning('趋势存储不可用，保留原始接收流程。',{code:'MILY_TRENDS_UNAVAILABLE'});
    }
  }
  flush(true);
  const timer=setInterval(()=>flush(++tick%10===0),6000);
  timer.unref();
  return {
    get store(){return history;},
    v1(i,app,sample,now){
      arrivals?.stored(i,app,now);
      history?.v1(i,app,sample,now);
    },
    v2(...args){history?.v2(...args);},
    close(){clearInterval(timer);if(history){flush();safe(()=>history.close());}}
  };
}
