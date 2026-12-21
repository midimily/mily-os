// Isolate signed maintainer tools from the peer's working tree. Never edit that checkout.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {constants,copyFileSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {root} from '../../lib/foundation.mjs';
import {readPeer} from '../e045/peer.mjs';
import {latestReceipt} from '../e045/admission.mjs';
import {verifyKit,version,readSource} from '../e046/source.mjs';
import {limitedTraffic} from './wechat-flow.mjs';

const home=join(root,'.local/alpha');
const sender='viteai-e039-v1.8.1';
const peer=join(root,'../vite-ai-site/output/deploy');
const pattern=/^A-\d{13}\.json$/;

function privateDir(path){
  mkdirSync(path,{mode:0o700,recursive:true});
  const s=lstatSync(path);
  assert(realpathSync(path)===path&&s.uid===process.getuid()&&s.isDirectory()&&!(s.mode&0o077));
}

function trialSource(report,raw){
  assert.equal(raw.observedMs,report.at);
  const v=raw.v1;
  return {...report,trafficObserved:limitedTraffic(raw.traffic),
    recentV1:v?{lastThree:v.lastThree,dualStored:v.dualStored,live:v.live,
      eventAt:v.observedMs-(v.ageSeconds+1)*1000}:null};
}

export function currentSource(now){
  const other=readSource(now),own=readSource(now,home);
  const report=own.at>other.at?own:other;
  if(!report.at)return report;
  const dir=report===own?home:join(peer,version);
  return trialSource(report,latestReceipt(join(dir,'observations'),pattern).value);
}

function copyKit(name,base){
  const dir=join(peer,name),dest=join(base,name);
  const review=name===version;
  if(review)verifyKit(dir);
  else {assert.equal(name,sender);readPeer(dir,true);}
  privateDir(dest);
  const copy=(a,b)=>copyFileSync(a,b,constants.COPYFILE_EXCL);
  for(const line of readFileSync(join(dir,'SHA256SUMS'),'utf8').trimEnd().split('\n')){
    const [,file]=/^[0-9a-f]{64}  ([a-zA-Z0-9][a-zA-Z0-9._-]*)$/.exec(line);
    copy(join(dir,file),join(dest,file));
  }
  for(const file of ['SHA256SUMS','SHA256SUMS.sig'])copy(join(dir,file),join(dest,file));
  if(review){
    copy(dir+'.zip',dest+'.zip');
    verifyKit(dest);
  }else readPeer(dest,true);
  return dest;
}

export function staged(stopOnly=false,stage=()=>{}){
  privateDir(home);
  const base=mkdtempSync(join(home,'.operator-'));
  const dispose=()=>rmSync(base,{recursive:true,force:true});
  try{
    const target=copyKit(sender,base),review=stopOnly?null:copyKit(version,base);
    function send(action){
      assert(['verify','status','check','stop','install','configure-db'].includes(action));
      assert(!stopOnly||['stop','status'].includes(action));
      assert(action==='verify'||(process.stdin.isTTY&&process.stdout.isTTY));
      // The actual signed field.sh checks all files again. No configurable shell or host.
      readPeer(target,true);
      const capture=['status','check','verify'].includes(action);
      const result=spawnSync('/bin/bash',['--noprofile','--norc','field.sh',action],
        {cwd:target,encoding:'utf8',stdio:['inherit',capture?'pipe':'inherit','inherit'],maxBuffer:65536});
      assert.equal(result.status,0);
      return result.stdout;
    }
    async function inspect(offline=false){
      assert(!stopOnly&&(offline||(process.stdin.isTTY&&process.stdout.isTTY)));
      verifyKit(review);
      const start=Date.now();
      const child=spawn('/bin/bash',['--noprofile','--norc','field.sh',offline?'verify':'check'],
        {cwd:review,stdio:['inherit','pipe','inherit']});
      let text='',prompt=false,waits=0;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',s=>{
        text+=s;
        if(text.length>65536)child.kill();
        if(!prompt&&text.includes('MySQL 管理密码')){
          prompt=true;
          stage('vite-ai · MySQL 只读登录');
          console.log('vite-ai · 仅在原生终端输入 MySQL 管理密码，压力复测期间请等待。');
        }
        const count=text.split('仅 I/O 等待偏高').length-1;
        if(count>waits&&count<=2){
          waits=count;
          console.log('vite-ai · I/O 等待偏高，正在复测 '+count+'/2，请勿输入。');
        }
      });
      const [code]=await once(child,'close');
      if(!offline&&code!==0)stage(prompt?'vite-ai · 登录后未返回有效报告':'vite-ai · 只读连接未完成');
      assert.equal(code,0);
      if(offline)return;
      stage('vite-ai · 校验只读回执');
      const raw=latestReceipt(join(review,'observations'),pattern);
      // Never advance the clock or weaken freshness. Let the local clock
      // catch up to a small positive offset before evaluating the report.
      const ahead=raw.value.observedMs-Date.now();
      if(ahead>0&&ahead<=1500)await wait(ahead+5);
      const now=Date.now(),report=readSource(now,review);
      assert(report.at>=start-15000&&report.at<=now&&now-report.at<180000);
      assert.equal(raw.value.observedMs,report.at);
      const output=join(home,'observations');
      privateDir(output);
      writeFileSync(join(output,raw.name),JSON.stringify(raw.value)+'\n',{flag:'wx',mode:0o600});
      return {report:trialSource(report,raw.value),units:raw.value.writers?.units.slice(0,2)};
    }
    return {send,inspect,dispose};
  }catch(e){dispose();throw e;}
}
