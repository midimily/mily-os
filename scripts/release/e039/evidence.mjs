// The zip is unsigned. Pin its exact reviewed bytes AND re-derive the claims
// against the two manifests and the original synthetic batch.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {digest} from '../../../p0/platform/activation.mjs';
import {validateBatch,matchBatchReceipt} from '../../../tools/monitoring-kit/batch.mjs';
import {parseJson} from '../../../tools/monitoring-kit/input.mjs';
import {validateProposal,createProposal} from '../../../tools/monitoring-kit/exchange.mjs';
import {pilotManifest,pilotScope,pilotLimit,reviewedTestManifest,checkEvidence} from '../../../tools/monitoring-kit/pilot-policy.mjs';

export const kitSha='dcb4c8a817209abb8c5675940da302cf2549c57849301b04a3ab27ad98bed073';
export const archiveSha='f5dd91b37cc7ec739c8ad006863410f38bd38749bb589fa049ea08bc4ce55224';
export const modelSha='b7ade97bd530418dbd21a8e9321e26bb62d297a3b998459e12a97f7884bb1ece';
export const offlinePlan=digest('vite-ai/e039/offline-only');
export const proposal=createProposal('production','-',join(root,'docs/integration/e039/manifest.json'));
const pilot=validateProposal(proposal);
assert.equal(pilot.sha256,pilotManifest);
const def=pilot.manifest.definitions[0];

export function compareTest(path){
  const test=validateProposal(createProposal('test','-',path));
  assert.equal(test.sha256,reviewedTestManifest);
  assert.equal(test.manifest.revision,'1.2.0');
  assert.deepEqual(test.manifest.definitions.find(x=>x.id===def.id),def);
  assert.deepEqual(test.manifest.resources.find(x=>x.key===def.resource),pilot.manifest.resources[0]);
}

export function expectedReport(batchSha256){
  return {...pilotScope,manifestSha256:pilot.sha256,revision:pilot.report.revision,
    series:pilot.report.series,definitionId:def.id,intervalSeconds:def.interval_seconds,
    ttlSeconds:3*def.interval_seconds,dailyPoints:pilot.report.dailyPoints,limit:pilotLimit,
    plannedRemaining:pilotLimit-pilot.report.dailyPoints,kitSha256:kitSha,batchSha256,
    offline:true,grant:'unknown',productionReady:false,reported:false,authenticity:'not_checked',
    testRevision:'1.2.0',definition:'matched',events:1,simulated:true,syntheticOnly:true,
    batchReceipt:'not_checked',syntheticReceiptMatch:true,
    simulatedDay:{rounds:288,unique:288,retries:1,afterKeyRotation:'duplicate',queued:0}};
}

function packet(raw,plan){
  const batch=parseJson(raw);
  validateBatch(pilot.manifest,plan,batch);
  checkEvidence(batch);
  assert.equal(batch.events.length,1);
  return batch;
}

export function checkFiles(reportBytes,batchBytes){
  const expected=expectedReport(digest(batchBytes));
  assert.deepEqual(parseJson(reportBytes),expected);
  const batch=packet(batchBytes,'0'.repeat(64));
  assert.equal(batch.sequence,1);
  assert.equal(batch.stream_id,'c'.repeat(32));
  return {batch,expected};
}

// The model deliberately cannot speak to a network peer. Compare the queue's
// actual wire attempts and receipts to the deterministic input for every round.
export function checkTrace(trace,example,start){
  assert.equal(trace.attempts.length,289);
  assert.equal(trace.receipts.length,288);
  const first=trace.attempts[0][1];
  assert.equal(trace.attempts[1][1],first);
  const stream=packet(Buffer.from(first),offlinePlan).stream_id;
  return trace.attempts.map(([generation,raw],i)=>{
    const sequence=Math.max(1,i);
    const observed=start+(sequence-1)*300000;
    assert.equal(generation,i===0?1:2);
    const batch=packet(Buffer.from(raw),offlinePlan);
    assert.equal(batch.stream_id,stream);
    assert.equal(batch.sequence,sequence);
    const event=structuredClone(example.events[0]);
    Object.assign(event.sample,{observed_at:observed,last_heartbeat_at:observed-25000});
    assert.deepEqual(batch.events,[event]);
    if(i){
      matchBatchReceipt(batch,trace.receipts[i-1]);
      assert.equal(trace.receipts[i-1].status,i===1?'duplicate':'stored');
    }
    return batch;
  });
}
