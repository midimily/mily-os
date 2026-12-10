import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ExecutionJournal } from '../p0/executor/journal.mjs';
import { recoverExecutions } from '../p0/executor/recovery.mjs';
import { parseEvents } from '../p0/executor/cgroups.mjs';
const id='a'.repeat(24);
async function fixture(run){const dir=await mkdtemp(join(tmpdir(),'mily-execution-'));const path=join(dir,'journal.sqlite'),jobs=join(dir,'jobs');await mkdir(jobs);let journal=new ExecutionJournal(path);try{await run({dir,path,jobs,get journal(){return journal},reopen(){journal.close();journal=new ExecutionJournal(path)}})}finally{journal.close();await rm(dir,{recursive:true,force:true})}}
// Model only the cgroup control interface in offline filesystem tests; real cgroup evidence is Linux integration.
function groups(ids=[]){const active=new Set(ids),removed=[];return {removed,ids:async()=>[...active],stats:async id=>active.has(id)?{memoryMaxBytes:201326592}:null,remove:async id=>{removed.push(id);active.delete(id)}}}

test('executor journal: committed reservation survives restart and duplicate IDs cannot overwrite it',()=>fixture(async f=>{
 f.journal.begin(id,1);f.reopen();assert.equal(f.journal.rows()[0].status,'running');assert.throws(()=>f.journal.begin(id,2));
 assert.equal(f.journal.rows()[0].started,1);assert.throws(()=>f.journal.begin('../other',2),/INVALID_JOB/);
}));
test('executor recovery: known interrupted files are removed, execution is not replayed, repeat is idempotent',()=>fixture(async f=>{
 f.journal.begin(id,1);await mkdir(join(f.jobs,'job-'+id));await writeFile(join(f.jobs,'job-'+id,'child.capnp'),'fixed config');f.reopen();const cg=groups([id]);
 const recovered=await recoverExecutions(f.journal,cg,f.jobs);assert.equal(recovered[0].reason,'INTERRUPTED');assert.deepEqual(await readdir(f.jobs),[]);
 assert.equal(f.journal.rows()[0].reason,'INTERRUPTED');assert.deepEqual(await recoverExecutions(f.journal,cg,f.jobs),[]);
}));
test('executor recovery: allocation crash before any directory or process still becomes interrupted',()=>fixture(async f=>{
 f.journal.begin(id,1);f.reopen();await recoverExecutions(f.journal,groups(),f.jobs);assert.equal(f.journal.rows()[0].reason,'INTERRUPTED');
}));
test('executor recovery: unowned directories and symlinks are preserved before any cleanup',()=>fixture(async f=>{
 f.journal.begin(id,1);const cg=groups([id]),outside=join(f.dir,'outside');await mkdir(outside);await writeFile(join(outside,'sentinel'),'keep');
 await symlink(outside,join(f.jobs,'job-'+id));await assert.rejects(recoverExecutions(f.journal,cg,f.jobs),/UNOWNED_EXECUTION_STATE/);
 assert.deepEqual(cg.removed,[]);assert.equal(await readFile(join(outside,'sentinel'),'utf8'),'keep');
}));
test('executor recovery: unknown cgroup is refused without killing any group',()=>fixture(async f=>{
 const cg=groups([id]);await assert.rejects(recoverExecutions(f.journal,cg,f.jobs),/UNOWNED_EXECUTION_STATE/);assert.deepEqual(cg.removed,[]);
}));
test('executor recovery: cleanup failure remains retryable and cannot become a completed job',()=>fixture(async f=>{
 f.journal.begin(id,1);const cg=groups([id]);const remove=cg.remove;cg.remove=async()=>{throw new Error('busy')};
 await assert.rejects(recoverExecutions(f.journal,cg,f.jobs),/busy/);assert.equal(f.journal.rows()[0].status,'running');
 cg.remove=remove;await recoverExecutions(f.journal,cg,f.jobs);assert.equal(f.journal.rows()[0].reason,'INTERRUPTED');
}));
test('executor journal: failed finalization retains running state; history pruning preserves reservations',()=>fixture(async f=>{
 f.journal.begin(id,1);f.journal.db.exec("CREATE TRIGGER refuse_finish BEFORE UPDATE ON executions BEGIN SELECT RAISE(ABORT,'synthetic'); END");
 assert.throws(()=>f.journal.finish(id,'COMPLETED',{}));assert.equal(f.journal.rows()[0].status,'running');f.journal.db.exec('DROP TRIGGER refuse_finish');
 for(let n=1;n<=40;n++){const key=n.toString(16).padStart(24,'0');f.journal.begin(key,n+1);f.journal.finish(key,'COMPLETED',{wallMs:1})}f.journal.prune();
 assert.equal(f.journal.rows().length,33);assert.equal(f.journal.rows().find(row=>row.id===id).status,'running');
}));
test('executor journal: unknown schema version is rejected without downgrading it',()=>fixture(async f=>{
 const other=join(f.dir,'future.sqlite');let db=new DatabaseSync(other);db.exec('PRAGMA user_version=9');db.close();
 assert.throws(()=>new ExecutionJournal(other),/UNSUPPORTED_EXECUTION_SCHEMA/);db=new DatabaseSync(other);assert.equal(db.prepare('PRAGMA user_version').get().user_version,9);db.close();
}));
test('executor metrics: malformed kernel counters are rejected instead of becoming normal zero',()=>{
 assert.deepEqual(parseEvents('max 3\noom 2\noom_kill 1\n'),{max:3,oom:2,oom_kill:1});
 for(const text of ['', 'oom_kill unknown','oom_kill -1','oom_kill 1 extra','oom_kill 1\noom_kill 2'])assert.throws(()=>parseEvents(text),/INVALID_CGROUP_VALUE/);
});
