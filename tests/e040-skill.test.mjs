import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {root} from '../scripts/lib/foundation.mjs';

const exec=(dir,bin,...args)=>execFileSync(bin,args,{cwd:dir,encoding:'utf8',stdio:'pipe'});
const hash=data=>createHash('sha256').update(data).digest('hex');
function unpack(t) {
  const dir=mkdtempSync(join(tmpdir(),'skill-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const python=(...args)=>exec(dir,'python3','-I','-B',...args);
  const pack=()=>JSON.parse(python(join(root,'scripts/pack-onboard.py'),dir));
  const meta=pack();
  assert.deepEqual(meta,pack());
  assert.equal(meta.signed,false);
  assert.equal(hash(readFileSync(join(dir,meta.file))),meta.sha256);
  python('-m','zipfile','-e',meta.file,'.');
  const skill=join(dir,'mily-monitoring-onboard');
  const run=(...args)=>exec(dir,process.execPath,...args);
  const generate=(project,dest)=>run(join(skill,'scripts/starter.mjs'),project,dest);
  return {dir,skill,generate,run};
}

test('E040 allow-listed Skill generates a self-contained offline project, never writes over existing paths',t=>{
  const {dir,skill,generate,run}=unpack(t);
  const entries=readFileSync(join(skill,'SHA256SUMS'),'utf8').trim().split('\n');
  for(const line of entries) {
    const [digest,name]=line.split('  ');
    const data=readFileSync(join(skill,name));
    assert.equal(hash(data),digest);
    assert.doesNotMatch(data.toString(),/vite-ai|api\.openai\.com|node:(?:http|https|net|child_process|sqlite)|fetch\(/);
  }
  assert.equal(readdirSync(skill,{recursive:true,withFileTypes:true}).filter(f=>f.isFile()).length,entries.length+1);
  assert.throws(()=>generate('../bad','bad'));
  assert.equal(existsSync(join(dir,'bad')),false);
  generate('another-project','app');
  assert.throws(()=>generate('other','app'));
  assert.throws(()=>generate('other','.'));
  rmSync(skill,{recursive:true}); // The generated module must work without the Skill or platform.
  run('--test','app/reporter.test.mjs');
  const report=JSON.parse(run('app/verify.mjs'));
  assert.equal(report.reported,false);
  assert.equal(report.dailyPoints,1536);
  assert.equal(report.definitions[0].unknownFields,3);
  assert.equal(report.definitions[1].sampleRatio,null);
  assert.equal(report.definitions[1].sampleQuality,'no_samples');
});

test('E040 generated project checks versioning, incompatible changes, retirement, restoration and mismatched scope',t=>{
  const {dir,generate,run}=unpack(t);
  for(const folder of ['before','after','restored']) generate('demo-queue',folder);
  generate('another-project','foreign');
  const file=join(dir,'after/manifest.json'),next=JSON.parse(readFileSync(file));
  const save=()=>writeFileSync(file,JSON.stringify(next));
  next.revision='1.1.0';
  next.definitions[0].count_unit='message';
  save();
  const compare=()=>JSON.parse(run('after/verify.mjs','before/manifest.json')).changes;
  assert.throws(compare,/major_version_required/);
  next.definitions[0].version='2.0.0';
  save();
  assert.deepEqual(compare().changed,['delivery_job']);
  next.definitions.shift();
  save();
  assert.deepEqual(compare().removed,['delivery_job']);
  const restore=join(dir,'restored/manifest.json');
  writeFileSync(restore,JSON.stringify({...JSON.parse(readFileSync(restore)),revision:'1.2.0'}));
  assert.deepEqual(JSON.parse(run('restored/verify.mjs','after/manifest.json')).changes.added,['delivery_job']);
  assert.throws(()=>run('after/verify.mjs','foreign/manifest.json'),/different_project/);
  writeFileSync(join(dir,'after/ratio.sample.json'),'{"counts":{},"counts":{}}');
  assert.throws(compare,/duplicate_key/);
});
