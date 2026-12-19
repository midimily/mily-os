// E039 candidate. A successful queue poll or accepted submission does not
// prove publication. Adding final-result evidence needs a reviewed change.
export const pilotScope=Object.freeze({businessId:'vite-ai',environment:'production',installationId:'vite-ai-production-e039'});
export const pilotManifest='38559f7201f59fcd869ada8ca2f63d9fea5458dd483d36f7b3c178cffebcd66e';
export const reviewedTestManifest='1aea9d3a0e1fb2623814b5e8a505cacac85e0d74c9c20937ff19d27cc46a9ef1';
export const pilotLimit=320;
export function checkEvidence(batch) {
  if(batch.events.some(e=>e.sample.last_success_at!==null))throw Error('unapproved_success');
}
