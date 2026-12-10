import { demand, identifier, logoutRequestId } from './policy.mjs';
import { credentialIdentity } from './credential.mjs';

export function workspaceId(value) {
  demand(typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value), 400, 'invalid_workspace');
  return value;
}
export function bindingSpec(value) {
  const keys = ['requestId', 'workspaceId', 'subject', 'businessId', 'environment'];
  demand(value && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), 400, 'invalid_binding');
  logoutRequestId(value.requestId); workspaceId(value.workspaceId);
  for (const key of ['subject', 'businessId', 'environment']) identifier(value[key]);
  return value;
}
/** Local operator provisioning of an existing Workspace. No public/Agent binding mutation. */
export async function configureWorkspace(store, verify, spec, credential) {
  bindingSpec(spec);
  demand(credentialIdentity(credential).subject === spec.subject, 401, 'identity_binding_mismatch');
  const job = store.beginWorkspaceBinding(spec);
  if (job.state === 'ready') return { state: 'ready' };
  try {
    const proof = await verify(credential, spec.workspaceId);
    store.finishWorkspaceBinding(job, proof, credential);
    return { state: 'ready' };
  } catch (error) {
    // Fixed failure code only; upstream responses, titles and credentials never enter the job.
    store.failWorkspaceBinding(job);
    throw error;
  }
}
/** Reauthorize after the RPC await; neither a stale binding nor a stale monitor session releases data. */
export async function readWorkspace(store, verify, token, id, credential) {
  const fence = store.beginWorkspaceRead(token, id, credential);
  const proof = await verify(credential, id);
  return store.finishWorkspaceRead(token, id, credential, fence, proof);
}
