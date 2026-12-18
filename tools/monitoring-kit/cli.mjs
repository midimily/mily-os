import {validateSample as validateHost} from '../../p0/collector/protocol.mjs';
import {validateApplication, validatePlan, exact} from '../../p0/collector/application-protocol.mjs';
import {applicationView} from '../../p0/collector/application-view.mjs';
import {readJson} from './input.mjs';
import {MANIFEST_BYTES, review, compare} from './review.mjs';
import {PROPOSAL_BYTES, createProposal, matchReceipt} from './exchange.mjs';
import {BATCH_BYTES, validateBatch, matchBatchReceipt} from './batch.mjs';

function wire(stream, file, receipt) {
  const validate = stream === 'host' ? validateHost : validateApplication;
  const sample = validate(readJson(file).value);
  if (Buffer.byteLength(JSON.stringify(sample)) > 4096) throw Error('sample_too_large');
  if (receipt) {
    const ack = readJson(receipt).value;
    if (!exact(ack,['stream_id','sequence','status']) || ack.stream_id !== sample.stream_id ||
        ack.sequence !== sample.sequence || !['stored','duplicate'].includes(ack.status)) {
      throw Error('receipt_mismatch');
    }
  }
  return {wireVersion:1, stream, receipt:receipt ? 'matched' : 'not_checked'};
}

// Exercise the platform's v1 evaluator offline with explicit clocks. Never
// manufacture a received timestamp, imply delivery, or echo a user's payload.
function previewApplication(planFile,file,receivedAt,evaluatedAt) {
  const plan=validatePlan(readJson(planFile).value);
  const body=validateApplication(readJson(file).value);
  if(![receivedAt,evaluatedAt].every(s=>/^(0|[1-9][0-9]{0,15})$/.test(s)&&Number.isSafeInteger(Number(s)))||
      Number(evaluatedAt)<Number(receivedAt)) throw Error('invalid_preview_clock');
  const v=body.values;
  if(v.service.unit!==plan.serviceUnit || v.healthProfile!==plan.healthProfile ||
    (v.task&&v.task.task_key!==plan.taskKey)) throw Error('application_scope_mismatch');
  const row={body:JSON.stringify(body),stream:body.stream_id,sequence:body.sequence,
    observed:body.observed_at,received:Number(receivedAt)};
  if(Buffer.byteLength(row.body)>4096) throw Error('sample_too_large');
  const view=applicationView({businessId:'preview',environment:'test'},{id:'preview',enabled:true},plan,row,Number(evaluatedAt));
  return {wireVersion:1,stream:'application',simulated:true,receipt:'not_checked',productionHealth:'unknown',
    applicationHealth:view.health,coverage:view.coverage,
    checks:view.checks.map(({checkId,status,reason,sourceReason})=>({checkId,status,reason,sourceReason}))};
}

function main([mode, ...args]) {
  if(mode==='preview-application'&&args.length===4) return previewApplication(...args);
  if (mode === 'change' && args.length === 3) return createProposal(...args);
  if (mode === 'match' && args.length === 2) {
    return matchReceipt(readJson(args[0], PROPOSAL_BYTES).value, readJson(args[1]).value);
  }
  if (mode === 'batch' && [3,4].includes(args.length)) {
    const [path, plan, body, receipt] = args;
    const batch = readJson(body, BATCH_BYTES).value;
    validateBatch(readJson(path, MANIFEST_BYTES).value, plan, batch);
    if (receipt !== undefined) matchBatchReceipt(batch, readJson(receipt).value);
    return {wireVersion:2, events:batch.events.length, receipt:receipt === undefined ? 'not_checked' : 'matched'};
  }
  if (mode === 'check' && args.length === 1) return review(args[0]).report;
  if (mode === 'diff' && args.length === 2) {
    const old = review(args[0]), next = review(args[1]);
    return {...next.report, diff:compare(old, next)};
  }
  if (mode === 'wire' && [2,3].includes(args.length) && ['host','application'].includes(args[0])) {
    return wire(...args);
  }
  throw Error('usage');
}

const context = {kit:'E033', offline:true, activated:false, reported:false};
try {
  const result = main(process.argv.slice(2));
  console.log(JSON.stringify(process.argv[2] === 'change' ? result : {...context, valid:true, ...result}));
} catch (error) {
  const code = /^[a-z][a-z0-9_]{0,80}$/.test(error.message) ? error.message : 'validation_failed';
  console.error(JSON.stringify({...context, valid:false, error:code, sampleIndex:error.sampleIndex}));
  if (code === 'usage') console.error('check <manifest> | diff <old-manifest> <new-manifest> | wire <host|application> <body> [receipt] | preview-application <plan> <body> <received-ms> <evaluated-ms> | change <environment> <base-manifest|-> <manifest> | match <change> <receipt> | batch <manifest> <plan-revision> <batch> [receipt]');
  process.exitCode = code === 'usage' ? 2 : 1;
}
