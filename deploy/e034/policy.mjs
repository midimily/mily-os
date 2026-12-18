// First interoperability release. No runtime-supplied manifests, subjects or endpoints.
import {digest} from '../../p0/platform/activation.mjs';
export const manifest='c7703d85c8b8edf27f45dfed1a19f73b3e5096c563f5fbb3187b85d6a324281e';
export const scope={businessId:'vite-ai',environment:'test',installationId:'vite-ai-test-e034'};
export const pin=digest('mily.midimily.com:8447/e034/vite-ai-test-e034/'+manifest);
export const policy={...scope,ttlMs:180000,maxSeries:8,maxDailyPoints:2000,sources:[
  {resource:'approval-notice',alias:'approval_summary',template:'task.v1',minimumSeconds:60},
  {resource:'approval-notice',alias:'notification_windows',template:'ratio.v1',minimumSeconds:900}]};
export function claim(issuedAt,reader,collector) {
  return {format:1,audience:'mily-os/resource-test/v1',...scope,subject:'operator',
    resources:['approval-notice'],manifestSha256:manifest,planRevision:pin,
    readerDigest:digest(reader),collectorDigest:collector,issuedAt,expiresAt:issuedAt+29*86400000};
}
