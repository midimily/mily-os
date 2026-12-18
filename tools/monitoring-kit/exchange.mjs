import {createHash} from 'node:crypto';
import {exact} from '../../p0/collector/application-protocol.mjs';
import schema from './schema/manifest.v1.json' with {type:'json'};
import {parseJson} from './input.mjs';
import {compare, MANIFEST_BYTES, review, reviewManifest} from './review.mjs';

export const PROPOSAL_BYTES = 1024 * 1024;
const identifier = new RegExp(schema.$defs.identifier.pattern, 'u');
const code = s => typeof s === 'string' && identifier.test(s);
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);

function checkEnvelope(proposal) {
  if (!exact(proposal, ['format','environment','base_sha256','manifest_sha256','manifest_json','samples']) ||
      proposal.format !== 1 || !code(proposal.environment) ||
      !(proposal.base_sha256 === null || digest(proposal.base_sha256)) ||
      !digest(proposal.manifest_sha256) || !Array.isArray(proposal.samples) ||
      typeof proposal.manifest_json !== 'string' || !proposal.manifest_json.isWellFormed()) {
    throw Error('invalid_proposal');
  }
  if (proposal.base_sha256 === proposal.manifest_sha256) throw Error('no_change');
  if (Buffer.byteLength(proposal.manifest_json) > MANIFEST_BYTES ||
      Buffer.byteLength(JSON.stringify(proposal)) > PROPOSAL_BYTES) throw Error('proposal_too_large');
}

// '-' means first submission. Keep both the exact revision bytes and the
// corresponding fixtures. A client-provided diff is never part of the exchange.
export function createProposal(environment, basePath, targetPath) {
  const base = basePath === '-' ? null : review(basePath);
  const target = review(targetPath, {includeFixtures:true});
  if (base) compare(base, target);
  const proposal = {
    format:1, environment, base_sha256:base?.report.sha256 ?? null,
    manifest_sha256:target.report.sha256, manifest_json:target.manifestJson, samples:target.samples
  };
  checkEnvelope(proposal);
  return proposal;
}

// No paths are resolved from an incoming proposal. The platform separately
// compares the validated candidate against its own authorized active revision.
export function validateProposal(proposal) {
  checkEnvelope(proposal);
  const bytes = Buffer.from(proposal.manifest_json);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== proposal.manifest_sha256) throw Error('manifest_digest_mismatch');
  const manifest = parseJson(bytes);
  const {report} = reviewManifest(manifest, sha256, (_, index) => {
    if (proposal.samples.length !== manifest.definitions.length) throw Error('sample_count_mismatch');
    return proposal.samples[index];
  });
  return {environment:proposal.environment, baseSha256:proposal.base_sha256, manifest, sha256, report};
}

export function matchReceipt(proposal, receipt) {
  const {environment, baseSha256, manifest, sha256} = validateProposal(proposal);
  if (!exact(receipt, ['format','project_key','environment','base_sha256','manifest_sha256',
    'revision','state','plan_revision','reason']) || receipt.format !== 1 ||
      receipt.project_key !== manifest.project_key || receipt.environment !== environment ||
      receipt.base_sha256 !== baseSha256 || receipt.manifest_sha256 !== sha256 ||
      receipt.revision !== manifest.revision) throw Error('receipt_mismatch');
  const {state, plan_revision, reason} = receipt;
  if (!['pending','rejected','active','superseded'].includes(state) ||
      (['active','superseded'].includes(state) ? !digest(plan_revision) : plan_revision !== null) ||
      (state === 'rejected' ? !code(reason) : reason !== null)) throw Error('invalid_receipt_state');
  return {receipt:'matched', state, plan_revision, reason, authenticity:'not_checked'};
}
