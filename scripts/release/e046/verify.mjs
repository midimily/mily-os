// Standalone verifier for the sealed Alpha distribution. Reads files only, no shell or unzip.
import assert from 'node:assert/strict';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {lstatSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=fileURLToPath(import.meta.url);
export const sha=data=>createHash('sha256').update(data).digest('hex');
export const issuer='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160';
export const files=['e045-platform.zip','E046_ALPHA.md','verify.mjs'];
export function read(path,max=4194304){
  const s=lstatSync(path);
  assert(s.isFile()&&s.nlink===1&&realpathSync(path)===path&&s.size>0&&s.size<=max);
  return readFileSync(path);
}
export function verifyPackage(dir){
  const names=[...files,'alpha.json','alpha.json.sig','test-signing-public.pem'];
  assert.deepEqual(readdirSync(dir).sort(),names.sort());
  const bytes=read(join(dir,'alpha.json'),16384);
  const key=createPublicKey(read(join(dir,'test-signing-public.pem'),512));
  assert.equal(sha(key.export({format:'der',type:'spki'})),issuer);
  assert(verify(null,bytes,key,read(join(dir,'alpha.json.sig'),64)));
  const m=JSON.parse(bytes);
  assert(m.format===1&&m.stage==='E046'&&m.decision==='hold'&&m.productionReady===false);
  assert.equal(m.release,'e045-df40dd6ab274bb70ce35dc7b');
  assert.equal(m.files['e045-platform.zip'],'2e2b13a3f2c6c6ab65a4a16211ca6ec986f54424a33166676d011efb48dab420');
  assert.deepEqual(Object.keys(m.files).sort(),[...files].sort());
  for(const name of files)assert.equal(sha(read(join(dir,name))),m.files[name]);
  return m;
}
if(process.argv[1]===here){
  assert.equal(process.argv.length,2);
  const m=verifyPackage(dirname(here));
  console.log('E046 · 已验证发布清单、操作手册和原始 B 安装包。',m.release,'· 生产 hold。');
}
