// E039 starts with a single independent resource. The plan does not reuse
// a test credential, plan ID, or the v1 installation for the same business.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import botDefinition from '../../docs/integration/e049/manifest.json' with {type:'json'};
import {botManifest,botScope} from '../../tools/monitoring-kit/bot-source.mjs';
export const botAudience='mily-os/resource-production/e049';
export function botPolicy(){
  return {...botScope,ttlMs:180000,maxSeries:1,maxDailyPoints:320,sources:[
    {resource:'wecom-bot-notify',alias:'bot_delivery_windows',template:'ratio.v1',minimumSeconds:300,requiredId:'bot_delivery'}]};
}
export function checkBot(a){
  check(!offlinePlans.has(a.planRevision)&&a.audience===botAudience&&a.subject==='operator'&&
    Object.entries(botScope).every(([k,v])=>a[k]===v)&&a.manifestSha256===botManifest&&
    isDeepStrictEqual(a.resources,['wecom-bot-notify']));
}
import manifest from '../../docs/integration/e039/manifest.json' with {type:'json'};

import {pilotScope,pilotManifest,pilotLimit} from '../../tools/monitoring-kit/pilot-policy.mjs';
export {pilotScope,pilotManifest};
export const pilotAudience='mily-os/resource-production/e039';
export function pilotPolicy() {
  return {...pilotScope,ttlMs:180000,maxSeries:1,maxDailyPoints:pilotLimit,sources:[
    {resource:'wechat-execution',alias:'wechat_execution_summary',template:'task.v1',
      minimumSeconds:300,requiredId:'wechat_execution'}]};
}

// Both IDs are public offline examples. Even a signed approval must never
// promote the demonstration stream into a live installation.
const offlinePlans=new Set(['0'.repeat(64),createHash('sha256').update('vite-ai/e039/offline-only').digest('hex')]);
function check(ok) {if(!ok) throw Error('invalid_production_binding');}
export function checkPilot(a) {
  check(!offlinePlans.has(a.planRevision)&&a.audience===pilotAudience&&a.subject==='operator'&&
    Object.entries(pilotScope).every(([k,v])=>a[k]===v)&&
    a.manifestSha256===pilotManifest&&isDeepStrictEqual(a.resources,['wechat-execution']));
}

// The recorded manifest and policy must still be the reviewed ones, even
// if a copy of the database carries the right identifiers and wrong content.
export function checkPilotStore(db,a) {
  checkPilot(a);
  validateStore(db,a,pilotPolicy(),pilotManifest,manifest);
}
export function checkBotStore(db,a){
  checkBot(a);
  validateStore(db,a,botPolicy(),botManifest,botDefinition);
}
function validateStore(db,a,policy,sha,definition){
  const scopes=db.prepare('SELECT * FROM e033_scopes').all();
  check(scopes.length===1&&scopes[0].installation===a.installationId&&scopes[0].business===a.businessId&&
    scopes[0].environment===a.environment&&isDeepStrictEqual(JSON.parse(scopes[0].policy),policy));
  const rows=db.prepare('SELECT * FROM e033_changes').all();
  check(rows.length===1&&rows[0].state==='active'&&rows[0].installation===a.installationId&&
    rows[0].plan===a.planRevision&&rows[0].sha===sha&&rows[0].base===null&&rows[0].revision===definition.revision);
  const actual=JSON.parse(rows[0].candidate);
  check(isDeepStrictEqual(actual.manifest,definition)&&actual.report.series===1&&actual.report.dailyPoints===288&&
    createHash('sha256').update(JSON.stringify(actual.manifest,null,2)+'\n').digest('hex')===sha);
  const roles=db.prepare('SELECT role,token_hash FROM e033_roles').all();
  check(roles.length===2&&['collector','reader'].every(role=>
    roles.some(r=>r.role===role&&r.token_hash===a[role+'Digest'])));
}
