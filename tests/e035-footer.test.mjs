import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {releaseMetadata,stampPage} from '../scripts/release/web-version.mjs';

const template=readFileSync(new URL('../p0/alpha/index.html',import.meta.url),'utf8');
const inputs={version:'0.1.0-alpha.1-test.e035',template:'sample'};
const when='2026-12-31T16:00:00.123Z';
const meta=releaseMetadata(inputs,when);
test('all views share a release footer using the signed build clock, including year rollover',()=>{
  const page=stampPage(template,meta);
  assert.match(page,/<\/main>\s*<footer/);
  assert(page.includes('2027-01-01 00:00:00 UTC+8'));
  for(const value of Object.values(meta))assert.equal(page.split(value).length,2);
  assert.deepEqual(releaseMetadata(inputs,when),meta);
  assert.notEqual(releaseMetadata({...inputs,template:'other'},when).releaseId,meta.releaseId);
  assert.notEqual(releaseMetadata(inputs,'2026-12-31T16:00:01.123Z').releaseId,meta.releaseId);
});
test('reject missing or double labels, mismatched release, HTML injection and invalid timestamp',()=>{
  assert.throws(()=>stampPage('',meta));
  assert.throws(()=>stampPage(stampPage(template,meta),meta));
  for(const patch of [{version:inputs.version+'<script>'},{releaseId:meta.releaseId.replace('e035','e036')},
    {releaseId:'<img>'},{builtAt:'2026-02-31T00:00:00.000Z'}])
    assert.throws(()=>stampPage(template,{...meta,...patch}));
});
