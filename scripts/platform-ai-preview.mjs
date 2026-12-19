// A local interoperability exercise. No operator files, live transport or switches.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from './lib/foundation.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {CostLedger,USD} from '../p0/analysis/cost.mjs';
import {openaiAnalysis} from '../p0/analysis/openai.mjs';
import {createProposal,validateProposal} from '../tools/monitoring-kit/exchange.mjs';

if(process.argv.length!==2) throw Error('Usage: pnpm platform:ai-preview');
globalThis.fetch=()=>{throw Error('offline_only');};
const temp=mkdtempSync(join(tmpdir(),'mily-offline-'));
try {
  const pack=JSON.parse(execFileSync('python3',['-I','-B',join(root,'scripts/pack-onboard.py'),temp]));
  const file=join(temp,pack.file);
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),pack.sha256);
  execFileSync('python3',['-I','-B','-m','zipfile','-e',file,temp]);
  const dir=join(temp,'example');
  execFileSync(process.execPath,[join(temp,'mily-monitoring-onboard/scripts/starter.mjs'),'demo-queue',dir]);
  const {createTestReporter}=await import(pathToFileURL(join(dir,'reporter.mjs')));
  const proposal=createProposal('test','-',join(dir,'manifest.json'));
  const {manifest,report}=validateProposal(proposal);
  let now=proposal.samples[0].observed_at;
  const clock=()=>now;
  const registry=new PlatformRegistry(':memory:',{clock});
  const ledger=new CostLedger(':memory:',{clock});
  try {
    const scope={businessId:'demo-queue',environment:'test',installationId:'synthetic',resources:['delivery-job']};
    const keys=registry.enroll({businessId:scope.businessId,environment:'test',installationId:scope.installationId,
      maxSeries:2,maxDailyPoints:1536,ttlMs:180000,sources:[
        {resource:'delivery-job',alias:'job_summary',template:'task.v1',minimumSeconds:60},
        {resource:'delivery-job',alias:'job_windows',template:'ratio.v1',minimumSeconds:900}
      ]});
    const pending=registry.propose(keys.publisher,proposal);
    const receipt=registry.decide(keys.reviewer,pending.manifest_sha256,'approve');
    const prepare=createTestReporter(proposal,receipt);
    const observations=manifest.definitions.map((d,i)=>({id:d.id,sample:structuredClone(proposal.samples[i])}));
    const encode=sequence=>prepare('c'.repeat(32),sequence,observations);
    const accept=packet=>packet.match(registry.accept(keys.collector,JSON.parse(packet.body),now));
    const first=encode(1);
    assert.equal(accept(first),'stored');
    assert.equal(accept(first),'duplicate');
    const policy={enabled:true,model:'fixture-2026-01-01',validUntil:now+1000000,dailyCalls:1,
      dailyLimitNanoUsd:USD,inputCeiling:8192,inputRate:500,outputRate:1000};
    let calls=0;
    const rank=openaiAnalysis({registry,token:keys.analyst,clock,scope,ledger,policy,
      key:()=>'sk-'+'synthetic'.repeat(3),permitted:()=>true,transport:(url,request)=>{
        calls++;
        assert.equal(url,'https://api.openai.com/v1/responses');
        const body=JSON.parse(request.body);
        assert.equal(body.store,false);
        assert.deepEqual(body.tools,[]);
        assert.equal(body.text.format.strict,true);
        const items=JSON.parse(body.input);
        assert.deepEqual(items.map(f=>f.code).sort(),['backlog','failed_outcomes','unknown_outcomes']);
        for(const item of items) {
          assert.deepEqual(Object.keys(item).sort(),['code','ref']);
          assert.match(item.ref,/^[a-f0-9]{24}$/);
        }
        assert.doesNotMatch(request.body,/demo-queue|delivery-job|synthetic|observed_at|counts/);
        const priority=['failed_outcomes','unknown_outcomes','backlog'].map(code=>items.find(f=>f.code===code).ref);
        return Response.json({model:body.model,status:'completed',
          usage:{input_tokens:250,output_tokens:60,total_tokens:310},
          output:[{type:'message',role:'assistant',status:'completed',
            content:[{type:'output_text',text:JSON.stringify({priority})}]}]});
      }});
    assert.equal((await rank()).reason,'local_explanation');
    assert.equal(calls,0);
    now+=900000;
    Object.assign(observations[0].sample,{observed_at:now,last_heartbeat_at:now,backlog:3,oldest_pending_age_seconds:120});
    Object.assign(observations[1].sample,{observed_at:now,window_start:now-900000,window_end:now,
      counts:{sent:7,failed:2,unknown:1}});
    assert.equal(accept(encode(2)),'stored');
    const ranked=await rank();
    assert.equal(ranked.status,'ranked');
    assert.equal((await rank()).cached,true);
    assert.equal(ledger.status().settledNanoUsd,185000);
    registry.revoke(scope.installationId,'analyst');
    assert.equal((await rank()).status,'local_only');
    assert.equal(calls,1);
    console.log(JSON.stringify({mode:'offline',provider:'simulated',skillSha256:pack.sha256,
      series:report.series,dailyPoints:report.dailyPoints,ack:['stored','duplicate','stored'],
      zeroSample:'local_only',priority:ranked.priority.map(f=>f.code),cached:true,afterRevoke:'local_only',
      simulatedCalls:calls,externalRequests:0,chargedUsd:0,productionHealth:'unknown'}));
  } finally {ledger.close();registry.close();}
} finally {rmSync(temp,{recursive:true,force:true});}
