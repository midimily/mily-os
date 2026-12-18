// Offline design review. The parties exchange declarations, never a live grant or a batch.
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {exact} from '../../p0/collector/application-protocol.mjs';
import {parseJson,readJson} from './input.mjs';
import {compare,estimate,MANIFEST_BYTES,review} from './review.mjs';

const fields={protocol:'mily.design-review.v1',project_key:'vite-ai',environment:'test',
  reference_sha256:'c7703d85c8b8edf27f45dfed1a19f73b3e5096c563f5fbb3187b85d6a324281e'};
const reference=fileURLToPath(new URL('../../docs/integration/examples/vite-ai.manifest.json',import.meta.url));
const hash=s=>createHash('sha256').update(s).digest('hex');
const limit=2*MANIFEST_BYTES+4096;
function requireThat(ok,code){if(!ok)throw Error(code);}

function offer(file) {
  const {report,manifest,manifestJson}=review(file,{includeFixtures:true});
  requireThat(manifest.project_key===fields.project_key,'wrong_project');
  const request={...fields,id:randomBytes(16).toString('hex'),created_ms:Date.now(),
    manifest_sha256:report.sha256,manifest_json:manifestJson};
  requireThat(Buffer.byteLength(JSON.stringify(request))+1<=limit,'request_too_large');
  return request;
}

function evaluate(file) {
  const {value:q,sha256}=readJson(file,limit);
  requireThat(exact(q,[...Object.keys(fields),'id','created_ms','manifest_sha256','manifest_json'])
    && Object.entries(fields).every(([k,v])=>q[k]===v),'scope_or_reference_mismatch');
  const age=Date.now()-q.created_ms;
  requireThat(typeof q.id==='string' && /^[a-f0-9]{32}$/.test(q.id) &&
    Number.isSafeInteger(q.created_ms) && age>=-5000 && age<86400000,'invalid_or_expired_request');
  requireThat(typeof q.manifest_json==='string' && q.manifest_json.isWellFormed() &&
    Buffer.byteLength(q.manifest_json)<=MANIFEST_BYTES && hash(q.manifest_json)===q.manifest_sha256,
    'manifest_digest_mismatch');
  // No file path supplied by the peer is ever opened. Recompute all differences locally.
  const next=estimate(parseJson(Buffer.from(q.manifest_json)),q.manifest_sha256);
  const base=review(reference);
  requireThat(base.report.sha256===fields.reference_sha256,'reference_mismatch');
  const diff=compare(base,next);
  const {series,dailyPoints}=next.report;
  const blockers=[];
  if(series>8)blockers.push('series_limit');
  if(dailyPoints>2000)blockers.push('daily_points_limit');
  if(q.manifest_sha256!==fields.reference_sha256)blockers.push('fixed_manifest_only');
  return {...fields,id:q.id,request_sha256:sha256,manifest_sha256:q.manifest_sha256,
    diff,series,dailyPoints,blockers,decision:blockers.length?'review_required':'matches_reference',
    offline:true,authenticity:'not_checked',grant:'unknown',activated:false,reported:false,
    next:blockers.length?'revise_or_request_platform_review':'verify_test_authorization_with_operator'};
}

function main([action,...args]) {
  if(action==='offer' && args.length===1)return offer(args[0]);
  if(action==='review' && args.length===1)return evaluate(args[0]);
  if(action==='confirm' && args.length===3) {
    const expected=evaluate(args[0]);
    const received=readJson(args[1],limit).value;
    requireThat(isDeepStrictEqual(received,expected),'reply_mismatch');
    requireThat(review(args[2]).report.sha256===expected.manifest_sha256,'local_manifest_changed');
    return {...expected,correlation:'matched'};
  }
  throw Error('usage');
}
try { console.log(JSON.stringify(main(process.argv.slice(2)))); }
catch(error) {
  const code=/^[a-z][a-z0-9_]{0,80}$/.test(error.message)?error.message:'validation_failed';
  console.error(JSON.stringify({offline:true,activated:false,reported:false,error:code}));
  process.exitCode=code==='usage'?2:1;
}
