// vite-ai local adapter. Never export tenants, dispatches, recipients or message bodies.
export const botScope=Object.freeze({businessId:'vite-ai',environment:'production',installationId:'vite-ai-production-e049'});
export const botManifest='88633ab1126a4d270aea89f27374b2e5f6d10901a1b3c1316f6fc674de996eb7';
const step=300000;
const requireSample=ok=>{if(!ok)throw Error('invalid_bot_window');};
export function checkBotWindow(batch){
  requireSample(batch.events.length===1);
  const s=batch.events[0].sample;
  requireSample(s.definition_id==='bot_delivery'&&s.window_end%step===0&&
    s.window_start===s.window_end-step&&s.observed_at>=s.window_end&&s.observed_at<s.window_end+step&&
    s.counts.sent+s.counts.failed+s.counts.unknown<=2000);
}

// Use only a complete, bounded, indexed snapshot of a closed creation window.
// Pending / sending are unresolved at cutoff. Duplicate identities are refused,
// never silently counted twice. The same persisted batch must be used for retry.
export function botBatch({scope,plan,stream,sequence,until,now,complete,rows,authorizedTenants}){
  requireSample(Object.entries(botScope).every(([k,v])=>scope?.[k]===v)&&complete===true&&
    /^[a-f0-9]{64}$/.test(plan)&&/^[a-f0-9]{32}$/.test(stream)&&Number.isSafeInteger(sequence)&&sequence>0&&
    Number.isSafeInteger(until)&&until>step&&Number.isSafeInteger(now)&&Array.isArray(rows)&&rows.length<=2000&&
    authorizedTenants instanceof Set&&authorizedTenants.size>0);
  const counts={sent:0,failed:0,unknown:0},seen=new Set();
  for(const r of rows){
    requireSample(typeof r.tenantId==='string'&&r.tenantId.length&&authorizedTenants.has(r.tenantId)&&
      typeof r.dispatchId==='string'&&r.dispatchId.length&&r.dispatchId.length<=64&&!seen.has(r.dispatchId)&&
      Number.isSafeInteger(r.createdAt)&&r.createdAt>=until-step&&r.createdAt<until&&
      typeof r.simulation==='boolean'&&['pending','sending','sent','unknown','failed'].includes(r.status));
    seen.add(r.dispatchId);
    if(r.simulation)continue;
    const d=r.dispatch;
    if(d!=null)requireSample(d.tenantId===r.tenantId&&d.id===r.dispatchId);
    if(d?.simulation===false&&d.status===r.status&&r.status==='sent')counts.sent++;
    else if(r.status==='failed'&&(d==null||(d.simulation===false&&d.status==='failed')))counts.failed++;
    else counts.unknown++;
  }
  const identity={definition_id:'bot_delivery',definition_version:'1.0.0',resource_key:'wecom-bot-notify'};
  const sample={schema_version:1,...identity,observed_at:now,window_start:until-step,window_end:until,dimensions:{},counts};
  const batch={schema_version:2,stream_id:stream,sequence,plan_revision:plan,events:[{...identity,sample}]};
  checkBotWindow(batch);
  return batch;
}
