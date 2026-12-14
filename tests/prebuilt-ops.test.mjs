import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('VPS operator helper enforces paths, resource evidence, ownership and cleanup boundaries',()=>{
 const script=fileURLToPath(new URL('../scripts/release/prebuilt/test-vps-ops.py',import.meta.url));
 const result=spawnSync('python3',['-B',script],{encoding:'utf8',timeout:30000});
 assert.equal(result.error,undefined);
 assert.equal(result.signal,null);
 assert.equal(result.status,0,result.stderr);
 assert.match(result.stderr,/Ran 19 tests/);
 assert.match(result.stderr,/\bOK\b/);
});
