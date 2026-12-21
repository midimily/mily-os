import assert from 'node:assert/strict';
import {lstatSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {auditDeliveries} from '../e045/peer.mjs';
import {localField,localPhases} from '../e045/admission.mjs';
import {readSource,verifyKit} from './source.mjs';
import {release,review} from './review.mjs';
import {page} from './page.mjs';

let step='参数';
try{
  process.umask(0o077);
  assert.equal(process.argv.length,2);
  step='E045-B 与 v1.8.1 原始交付物';
  const {index,inventory}=auditDeliveries();
  assert.equal(index.releaseId,release);
  step='微搭 AI v1.1 工具压缩包及本机解压文件';
  const toolkit=verifyKit();
  step='A 端本机最新回执的时间、字段及文件权限';
  const now=Date.now(),a=readSource(now);
  step='B 端本机联合回执及阶段台账';
  const report={...review(a,localField(),localPhases(),now),toolkit,sender:inventory.senderZipSha256,
    platform:inventory.receiverZipSha256};
  step='本机报告目录';
  const folder=join(root,'.local/e046');
  assert.equal(realpathSync(join(root,'.local')),join(root,'.local'));
  mkdirSync(folder,{recursive:true,mode:0o700});
  const s=lstatSync(folder);
  assert(s.isDirectory()&&realpathSync(folder)===folder&&s.uid===process.getuid()&&!(s.mode&0o077));
  const stage=mkdtempSync(join(folder,'.review-'));
  writeFileSync(join(stage,'alpha.html'),page(report),{mode:0o600,flag:'wx'});
  writeFileSync(join(stage,'summary.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600,flag:'wx'});
  for(const name of ['summary.json','alpha.html'])renameSync(join(stage,name),join(folder,name));
  rmdirSync(stage);
  console.log('E046 · 离线核对完成，生产 hold。未联网、签发、上报或调用模型。');
  console.log('A · v1.8.1 与复查包 v1.1 已核对。',a.at?'已读取新版现场回执。':'缺少 A 的 v1.1 现场回执。');
  if(a.disk?.reasons.length)console.log('A · 已触发保护，请先核对压力，勿连续重试。',a.disk.reasons.join(', '));
  console.log('B ·',release,'· 测试读回',report.receiver.test??'unknown','· 隔离复核',report.receiver.restored?'已核对':'待核对');
  console.log('本机静态报告',join(folder,'alpha.html'));
  console.log(JSON.stringify({decision:report.decision,productionHealth:report.productionHealth,
    grantIssued:false,paired:report.paired,trialGaps:report.trialGaps,steadyGaps:report.steadyGaps,manual:report.manual}));
  process.exitCode=2;
}catch{
  console.error('未生成有效的新报告。请核对'+step+'。不要沿用旧报告作准入判断。');
  process.exitCode=1;
}
