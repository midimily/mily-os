import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {resolve,relative} from 'node:path';
import {root} from '../lib/foundation.mjs';
import {systemdArgs,parseSystemd} from '../../p0/collector/application-sample.mjs';
const directory=mkdtempSync(resolve(root,'.local/p0/application-systemd-'));
const result={kind:'application-systemd-readonly',startedAt:new Date().toISOString(),environment:'Dedicated Colima Linux VM; systemctl executed via local VM SSH',tests:[],passed:false,limitations:['Not a Debian VPS or vite-ai service','Collector Node process is not running inside VM; exact fixed argv and parser exercised against real systemd','No stop, restart, enable, service creation or production operation']};
try{
 for(const [unit,expected] of [['docker.service','pass'],['mily-application-nonexistent.service','unknown']]){
  const args=['ssh','--profile','mily-os-p0','--','/usr/bin/systemctl',...systemdArgs(unit)];
  const stdout=execFileSync('colima',args,{encoding:'utf8',timeout:10000,maxBuffer:16384});writeFileSync(resolve(directory,unit+'.txt'),stdout);
  const parsed=parseSystemd(stdout,unit);assert.equal(parsed.state,expected);result.tests.push({name:unit,command:['colima',...args],parsed,status:'passed'});
 }
 result.passed=true;
}catch(e){result.error=e.message;process.exitCode=1}
finally{result.endedAt=new Date().toISOString();writeFileSync(resolve(directory,'result.json'),JSON.stringify(result,null,2)+'\n');writeFileSync(resolve(root,'.local/p0/application-systemd-check.json'),JSON.stringify({directory:relative(root,directory)})+'\n');console.log(JSON.stringify({directory,passed:result.passed,tests:result.tests.length}))}
