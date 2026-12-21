// Use the Mac's own local SFTP server as a subprocess. No SSH, network or production files.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sftpBatch} from './wechat-owner.mjs';

process.umask(0o077);
const tmp=mkdtempSync(join(realpathSync(tmpdir()),'mily-handoff-'));
try{
  const target=join(tmp,'empty');
  mkdirSync(target);
  const transfer=()=>{
    const input=sftpBatch().replace('cd /etc/viteai-e039','cd empty');
    assert(input.startsWith('cd empty\n')&&!input.includes('/etc/'));
    return spawnSync('/usr/bin/sftp',['-D','/usr/libexec/sftp-server','-b','-','local'],
      {cwd:tmp,input,timeout:5000,encoding:'utf8'}).status;
  };
  const files=['grant.json','collector-token'];
  for(const f of files)writeFileSync(join(tmp,f),'fixture-'+f);
  assert.equal(transfer(),0);
  for(const f of files)writeFileSync(join(tmp,f),'must not overwrite');
  const code=transfer();
  assert(code!==null&&code!==0);
  for(const f of files){
    const dest=join(target,f);
    assert.equal(readFileSync(dest,'utf8'),'fixture-'+f);
    assert.equal(statSync(dest).nlink,1);
    assert.equal(statSync(dest).mode&0o777,0o600);
  }
  console.log('本机 SFTP 交接通过 · 两份合成文件 · 0600 · 已有文件拒绝覆盖 · 未连接主机');
}finally{rmSync(tmp,{recursive:true,force:true});}
