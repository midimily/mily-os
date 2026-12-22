// Local by default. Only the maintainer's explicit refresh or backup argument can contact mily-os.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {lstatSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {auditDeliveries} from '../e045/peer.mjs';
import {localField,localPhases,latestReceipt} from '../e045/admission.mjs';
import {displayProgress,readStopNote,shownTrial,stopNote} from './wechat-flow.mjs';
import {verifyKit} from '../e046/source.mjs';
import {currentSource} from './wechat-kit.mjs';
import {accountRelease,cycleRelease,dashboardRelease,candidate,history,round,localTime,steadyEvidence} from './round.mjs';
import {render,next,dayLabel,planLabel} from './page.mjs';

let stage='参数';
try{
  process.umask(0o077);
  const [action='view',...more]=process.argv.slice(2);
  assert(['view','refresh','backup','stopped'].includes(action)&&!more.length);
  let input='';
  if(action==='stopped'){
    stage='人工停发状态';
    assert(!process.stdin.isTTY);
    for await(const chunk of process.stdin){input+=chunk;assert(input.length<=8192);}
  }
  stage='原始签名和双端交付文件';
  auditDeliveries();
  verifyKit();
  if(action==='refresh'||action==='backup'){
    assert(process.stdin.isTTY&&process.stdout.isTTY);
    stage='mily-os 现场核对';
    const result=spawnSync('python3',['-I','-B',join(root,'scripts/release/alpha/field.py'),action],
      {stdio:'inherit',cwd:root});
    assert([0,2].includes(result.status));
    process.exitCode=result.status;
  }
  stage='本机回执的签发版本、格式、时间和权限';
  const now=Date.now();
  let current=localField(),dirUsed;
  for(const release of [candidate,accountRelease,cycleRelease,dashboardRelease]){
    const folder=join(root,'.local',release.slice(0,4)),field=localField(folder);
    if(!field.b)continue;
    assert.equal(field.b.release,release);
    if(field.b.observedAt>(current.b?.observedAt??0)){current=field;dirUsed=folder;}
  }
  const data=round(currentSource(now),current,localPhases(),history(dirUsed),now);
  stage='本机进度页';
  const dir=join(root,'.local/alpha');
  assert.equal(realpathSync(join(root,'.local')),join(root,'.local'));
  mkdirSync(dir,{recursive:true,mode:0o700});
  const s=lstatSync(dir);
  assert(realpathSync(dir)===dir&&s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077));
  data.shown=shownTrial(data,latestReceipt(dir,/^wechat-\d{13}\.json$/)?.value);
  const running=lstatSync(join(dir,'.wechat-running'),{throwIfNoEntry:false})?.isDirectory();
  if(running)
    data.display=displayProgress(data,latestReceipt(dir,/^wechat-stage\.json$/)?.value);
  if(action==='stopped'){
    stage='生产试运行窗口与人工停发回执';
    assert(!running);
    const note=stopNote(data,input);
    writeFileSync(join(dir,'operator-stop-'+note.expires+'.json'),JSON.stringify(note)+'\n',{mode:0o600,flag:'wx'});
  }
  data.manual=readStopNote(data,latestReceipt(dir,/^operator-stop-\d{13}\.json$/)?.value);
  data.steady=steadyEvidence(current.b,latestReceipt(dir,/^steady-\d{13}\.json$/)?.value,now);
  const temp=mkdtempSync(join(dir,'.desk-'));
  writeFileSync(join(temp,'progress.html'),render(data),{mode:0o600,flag:'wx'});
  writeFileSync(join(temp,'progress.json'),JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
  for(const name of ['progress.json','progress.html'])renameSync(join(temp,name),join(dir,name));
  rmdirSync(temp);
  const [title,,command]=next(data);
  console.log('公众号执行队列 · '+planLabel(data)+' · vite-ai 候选 v1.8.1 · mily-os '+data.release);
  console.log('本轮启动',localTime(data.since),'UTC+8 ·',data.pairedAtRead?'性能复查相隔 '+data.difference+' 秒':'性能复查缺少同一时段的记录');
  if(data.steady)console.log('第',data.receipt.generation,'代授权 · 序号',data.steady.sequence,
    '· 入库',localTime(data.steady.receivedAt),'· 当时定时器已启用，待发 0 · 到期',localTime(data.receipt.expires),'UTC+8');
  if(data.source?.issues.includes('pressure'))console.log('vite-ai  在',localTime(data.source.at),'复查时触发保护。未执行的项目保留未知。');
  if(data.proof)console.log('mily-os  同一进程双路自然归档已核实，保留 '+data.proof.files+' 份。');
  if(data.restore)console.log('mily-os  隔离恢复已核对，数据库',data.restore.databases,'个，归档',data.restore.archives,'份。未切换。');
  console.log('mily-os  全天观察 ·',dayLabel(data.day));
  console.log('下一步 · '+title,command);
  console.log('本机报告',join(dir,'progress.html'));
  console.log('报告已更新。退出 2 表示仍需人工验收，工具不签发授权。');
  // Like the existing readiness command, never return an authorization signal.
  process.exitCode=2;
}catch{
  console.error('未更新发布进度，请检查'+stage+'。不要用旧页面决定上线。');
  process.exitCode=1;
}
