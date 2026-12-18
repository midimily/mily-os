import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {root} from '../scripts/lib/foundation.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {LabBudget} from '../p0/analysis/lab-budget.mjs';
import {createRankingSession} from '../p0/analysis/e033-ranking.mjs';

const policy = {
  maxInput:100,maxOutput:10,inputUnits:1,outputUnits:5,dailyCalls:2,dailyUnits:200,monthlyUnits:300
};
const example = name => join(root,'docs/integration/examples/vite-ai.'+name+'.json');
const batch = JSON.parse(readFileSync(join(root,'docs/integration/wire/batch.json')));
const complete = ({findings}) => ({
  status:'complete',usage:{input:30,output:4},answer:{priority:findings.map(f=>f.ref).reverse()}
});

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'e033-ranking-')), file = join(dir,'units.sqlite');
  const registry = new PlatformRegistry(':memory:'), budget = new LabBudget(file,policy);
  const raw = new DatabaseSync(file);
  t.after(() => {
    for (const db of [registry,budget,raw]) db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const keys = registry.enroll({
    businessId:'vite-ai',environment:'test',installationId:'private-lab',ttlMs:180000,
    maxSeries:8,maxDailyPoints:2000,
    sources:[
      {resource:'approval-notice',template:'task.v1',alias:'approval_summary',minimumSeconds:60},
      {resource:'approval-notice',template:'ratio.v1',alias:'notification_windows',minimumSeconds:900}
    ]
  });
  function activate(change) {
    const pending = registry.propose(keys.publisher,change);
    return registry.decide(keys.reviewer,pending.manifest_sha256,'approve').plan_revision;
  }
  const plan = activate(createProposal('test','-',example('manifest')));
  let now = batch.events[0].sample.observed_at, sequence = 0, allowed = true;
  function sample({backlog=7, counts, taskOnly=false, success=false} = {}) {
    const data = structuredClone(batch);
    data.sequence = ++sequence;
    data.plan_revision = plan;
    const [task,ratio] = data.events.map(e => e.sample);
    task.observed_at = now;
    task.backlog = backlog;
    if (success) task.last_success_at = now;
    if (counts) ratio.counts = counts;
    if (taskOnly) data.events.pop();
    registry.accept(keys.collector,data,now);
  }
  const session = options => createRankingSession({
    registry,token:keys.analyst,enabled:true,clock:()=>now,permitted:()=>allowed,simulate:complete,budget,...options
  });
  return {session,keys,registry,budget,plan,sample,
    ledger:()=>raw.prepare('SELECT * FROM charges ORDER BY rowid').all(),
    view:()=>registry.explain(keys.analyst,now),
    update(){now+=500;sample({taskOnly:true});},
    expire(){now+=3600000;},
    revoke(){registry.revoke('private-lab','analyst');},
    deny(){allowed=false;},
    upgrade(){activate(createProposal('test',example('manifest'),example('changed')));}
  };
}

test('E033 ranking: default off, analyst and explicit permission required, gaps never trigger simulation', async t => {
  const c = setup(t);
  let calls = 0;
  const run = options => c.session({simulate:payload=>{calls++;return complete(payload);},...options})();
  assert.equal((await run()).reason,'local_explanation');
  c.sample({backlog:0,counts:{sent:0,failed:0,unknown:0}});
  assert.equal((await run()).reason,'local_explanation');
  c.update();
  for (const config of [{enabled:undefined},{enabled:'yes'},{permitted:undefined},{permitted:()=>false},
    {token:c.keys.reader},{token:c.keys.collector},{timeoutMs:0},{timeoutMs:5001},
    {budget:{reserve(){}}},{budget:undefined}]) {
    assert.equal((await run(config)).status,'local_only');
  }
  c.expire();
  assert.equal((await run()).reason,'local_explanation');
  assert.equal(calls,0);
  assert.equal(c.ledger().length,0);
});

test('E033 ranking: only opaque refs and allowed codes leave the projection, cached results are reconstructed', async t => {
  const c = setup(t);
  c.sample();
  const calls = [], before = c.view();
  const rank = c.session({simulate(payload) { calls.push(payload); return complete(payload); }});
  const first = await rank();
  const local = before.findings.filter(f=>f.code!=='incomplete_task').reverse()
    .map(({check,code,evidenceId})=>({check,code,evidenceId}));
  assert.deepEqual(first,{status:'simulated',cached:false,units:50,priority:local});
  assert.deepEqual(calls[0],{intent:'prioritize_findings',
    findings:['backlog','unknown_outcomes','failed_outcomes'].map((code,i)=>({ref:calls[0].findings[i].ref,code}))});
  const refs = calls[0].findings.map(f => f.ref);
  assert.equal(new Set(refs).size,3);
  for (const ref of refs) assert.match(ref,/^[a-f0-9]{24}$/);
  const sent = JSON.stringify([calls,c.ledger()]);
  assert.doesNotMatch(sent,/vite-ai|private-lab|approval-notice|notice_send|1797469200000|counts/);
  for (const id of [c.keys.analyst,c.plan,...local.map(f=>f.evidenceId)]) assert.equal(sent.includes(id),false);

  first.priority[0].code = 'untrusted';
  assert.deepEqual(await rank(),{status:'simulated',cached:true,units:0,priority:local});
  assert.equal((await c.session()()).reason,'budget_refused');
  const separate = new LabBudget(':memory:',policy);
  t.after(()=>separate.close());
  const replay = c.session({budget:separate,simulate:()=>complete(calls[0])});
  assert.equal((await replay()).reason,'invalid_reply');
  assert.equal(calls.length,1);
  assert.equal(c.ledger().length,1);
  c.update();
  assert.equal((await rank()).cached,false);
  assert.equal(calls.length,2);
  assert.ok(calls[1].findings.every(f=>!refs.includes(f.ref)));
  c.update();
  assert.equal((await rank()).reason,'budget_refused');
  assert.deepEqual(c.ledger().map(row=>row.amount),[50,50]);
});

test('E033 ranking: only fresh or partial actionable findings qualify, never expired or unbounded candidates', async t => {
  const c = setup(t);
  c.sample({success:true,counts:{sent:10,failed:1,unknown:0}});
  const view = c.view();
  assert.deepEqual(view.findings.map(f=>f.quality),['fresh','fresh']);
  const run = findings => c.session({registry:{explain:()=>({...view,findings})}})();
  const valid = view.findings[0];
  for (const override of [
    {quality:'unknown'}, {quality:'missing'}, {quality:'expired'}, {quality:'clock_skew'}, {quality:'no_samples'},
    {expiresAt:view.evaluatedAt}, {observedAt:view.evaluatedAt+6000}, {evidenceId:'untrusted'}, {code:'raw_data'}
  ]) assert.equal((await run([{...valid,...override}])).status,'local_only');
  assert.equal((await run(Array(33).fill(valid))).status,'local_only');
  assert.equal(c.ledger().length,0);
  assert.equal((await c.session()()).status,'simulated');
});

test('E033 ranking: permission withdrawn during reservation prevents dispatch and releases the hold', async t => {
  for (const change of ['deny','revoke','expire','update','upgrade']) {
    const c = setup(t);
    c.sample();
    let calls = 0;
    const budget = {
      reserve(...args) { c.budget.reserve(...args); c[change](); },
      settle:(...args)=>c.budget.settle(...args)
    };
    const rank = c.session({budget,simulate:()=>{calls++;}});
    assert.deepEqual(await rank(),{status:'local_only',reason:'changed_before_call'});
    assert.equal(calls,0);
    assert.equal(c.ledger()[0].pending,0);
    assert.equal(c.ledger()[0].amount,0);
  }
});

test('E033 ranking: post-call changes suppress results, verified usage is still charged', async t => {
  for (const change of ['deny','revoke','expire','update','upgrade']) {
    const c = setup(t);
    c.sample();
    const rank = c.session({simulate(payload) { c[change](); return complete(payload); }});
    assert.deepEqual(await rank(),{status:'local_only',reason:'changed_after_call'});
    assert.equal(c.ledger()[0].pending,0);
    assert.equal(c.ledger()[0].amount,50);
  }
});

test('E033 ranking: revocation, disablement and expiry block an existing cached answer', async t => {
  for (const change of ['deny','revoke','expire']) {
    const c = setup(t);
    c.sample();
    const rank = c.session();
    assert.equal((await rank()).status,'simulated');
    c[change]();
    const result = await rank();
    assert.equal(result.status,'local_only');
    assert.equal(Object.hasOwn(result,'priority'),false);
    assert.equal(c.ledger().length,1);
  }
});

test('E033 ranking: simulated output cannot add text or actions, invent refs or repeat them', async t => {
  for (const alter of [
    r=>r.status='refused', r=>r.action='restart', r=>r.answer.action='reply', r=>r.answer.priority=[],
    r=>r.answer.priority=['invented'], r=>r.answer.priority[1]=r.answer.priority[0],
    r=>r.answer.priority.push('extra')
  ]) {
    const c = setup(t);
    c.sample();
    const rank = c.session({simulate(payload) { const reply=complete(payload); alter(reply); return reply; }});
    assert.deepEqual(await rank(),{status:'local_only',reason:'invalid_reply'});
    assert.equal(c.ledger()[0].amount,50);
    assert.equal((await rank()).reason,'budget_refused');
  }
});

test('E033 ranking: unknown usage and timeout hold the maximum, abort does not enable retries', async t => {
  for (const [reason,simulate] of [
    ['simulation_failed',()=>{throw Error('do not echo');}],
    ['unverified_usage',payload=>({...complete(payload),usage:null})],
    ['unverified_usage',payload=>({...complete(payload),usage:{input:101,output:0}})],
    ['timeout',(_,signal)=>new Promise(resolve=>signal.addEventListener('abort',resolve))]
  ]) {
    const c = setup(t);
    c.sample();
    let signal;
    const rank = c.session({timeoutMs:15,simulate(payload,s) { signal=s; return simulate(payload,s); }});
    assert.deepEqual(await rank(),{status:'local_only',reason});
    assert.equal(signal.aborted,reason==='timeout');
    c.update();
    assert.equal((await rank()).reason,'budget_refused');
    assert.equal(c.ledger().length,1);
    assert.equal(c.ledger()[0].pending,1);
    assert.equal(c.ledger()[0].amount,150);
  }
});

test('E033 ranking: concurrent calls cannot bill twice or cache an unfinished answer', async t => {
  const c = setup(t), hold = Promise.withResolvers();
  c.sample();
  const rank = c.session({simulate:async payload=>{await hold.promise;return complete(payload);}});
  const first = rank();
  assert.equal((await rank()).reason,'budget_refused');
  hold.resolve();
  assert.equal((await first).units,50);
  assert.equal((await rank()).units,0);
  assert.equal(c.ledger().length,1);
});
