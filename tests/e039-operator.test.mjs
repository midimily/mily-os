import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync} from 'node:crypto';
import {signedRuntime} from '../scripts/release/e039/v17.mjs';

test('E039-B read-only evidence projection using the E038 worker, no SSH',()=>{
  const r=spawnSync('python3',['-I','-B','scripts/release/e039/test_observe.py'],{encoding:'utf8',timeout:20000});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stderr,/Ran [1-9]\d* tests/);
  assert.match(r.stderr,/\nOK\s*$/);
});

test('E039-C operator exports only the authenticated public test object, no network',()=>{
  const r=spawnSync('python3',['-I','-B','scripts/release/e039/test_active.py'],{encoding:'utf8',timeout:20000});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stderr,/Ran [1-9]\d* tests/);
  assert.match(r.stderr,/\nOK\s*$/);
});

test('E039-B refuse an untrusted v1.7 signer before opening the package',t=>{
  const dir=mkdtempSync(join(tmpdir(),'e039-untrusted-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {publicKey}=generateKeyPairSync('ed25519');
  writeFileSync(join(dir,'test-public.pem'),publicKey.export({type:'spki',format:'pem'}));
  assert.throws(()=>signedRuntime(dir),{code:'ERR_ASSERTION'});
});
