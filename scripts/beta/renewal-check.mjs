import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';

export async function recover({command,release,file,stop,start,operator},instance,label,prior){
  await stop();
  const cli=join(release.directory,'cli.mjs');
  const restore=(from,to)=>command(cli,'restore',file(from+'-checkpoint'),file(to),release.directory);
  if(prior)assert.throws(()=>restore(prior,'forbidden'),e=>e.status===1&&String(e.stderr).includes('Stale checkpoint'));
  command(cli,'snapshot',instance,file(label+'-checkpoint'));
  assert.equal(restore(label,label+'-copy').restored,true);
  const copy=file(label+'-copy');
  await start(copy);
  assert.throws(()=>operator('status',instance,'demo-queue','test'));
  return copy;
}

export async function checkRenewal(ctx,fixture){
  const {operator,instance,file,read,save,api,passed,stop,start,browser,checkPage}=ctx;
  const {current,update,managed,auth,b,manage,send,invitation,previousBatch,restored,view,act,previews}=fixture;
  const old=fixture.bearer;
  const active=bearer=>api('/v2/plans/active',{bearer});
  const replay=bearer=>api('/collector/v2/batches',{body:previousBatch,bearer});
  const prepare=(generation,...args)=>operator('prepare-renewal',instance,'demo-queue','test',
    String(generation),file('keys/owner.pem'),...args);
  const second=prepare(1);
  assert.equal(second.rotate,false);
  assert.equal(second.expiresAt,invitation.expiresAt+86400000);
  assert.throws(()=>prepare(1));
  const beforeRenew=await view();
  await update('renew');
  const config=JSON.parse(read('v4/config.json'));
  save('extended.json',{...config,expires_at:second.expiresAt});
  manage('enable',b);
  assert.equal(manage('renew',file('extended.json'),b).enabled,true);
  assert.deepEqual(await active(old),restored);
  assert.equal((await view()).expiresAt,second.expiresAt);
  await act('pause',{guard:beforeRenew.guard},409);
  assert.equal((await replay(old)).status,'duplicate');
  assert.equal((await view()).utcPoints.used,6);
  passed('same-key extension preserved plan, sender state, last receipt and quota without stopping the service');

  const third=prepare(2,file('next-key'));
  assert.equal(third.rotate,true);
  const beforeSwitch=await current();
  const replacement=read('next-key');
  assert.ok(!JSON.stringify(beforeSwitch).includes(replacement));
  await api('/v2/plans/active',{bearer:replacement,expected:401});
  assert.deepEqual(await active(old),restored);
  save('renewed.json',{...config,...auth('next-key'),expires_at:third.expiresAt});
  assert.equal(manage('preview',file('renewed.json')).result,'preflight');
  await checkPage('manager approves signed key rotation',async page=>{
    await page.locator('.mi-change').getByText(/待续期/).waitFor();
    await page.screenshot({path:join(previews,'renewal.png')});
    await page.getByRole('button',{name:'确认续期',exact:true}).click();
    await page.getByRole('dialog').getByRole('button',{name:'确认续期'}).click();
    await page.locator('#intake-panel').getByText(/续期已生效/).waitFor();
  },'manager');
  if(!browser)await update('renew');
  await managed('renew',{guard:beforeSwitch.guard},409);
  await api('/v2/plans/active',{bearer:old,expected:401});
  await api('/collector/v2/batches',{body:previousBatch,bearer:old,expected:401});
  const changed=manage('renew',file('renewed.json'),b);
  assert.equal(changed.enabled,true);
  assert.equal(changed.stream,previousBatch.stream_id);
  assert.equal(changed.nextSequence,5);
  assert.deepEqual(await active(replacement),restored);
  assert.equal((await replay(replacement)).status,'duplicate');
  assert.equal((await view()).utcPoints.used,6);
  const fresh=JSON.parse(read('v4/summary.json')).slice(0,1);
  fresh[0].sample.observed_at=fresh[0].sample.last_heartbeat_at=Date.now();
  writeFileSync(file('v4/summary.json'),JSON.stringify(fresh));
  const sent=send(b);
  assert.equal(sent.result,'stored');
  assert.equal(sent.lastReceipt.sequence,5);
  assert.equal((await view()).utcPoints.used,7);
  const after=await current();
  assert.equal(after.invitation.keyGeneration,2);
  assert.equal(after.audit[0].rotate,true);
  passed('key rotation rejected the retired credential and retained stream, sequence, deduplication and daily usage');
  await stop();
  await start();
  await api('/v2/plans/active',{bearer:old,expected:401});
  assert.deepEqual(await active(replacement),restored);
  assert.equal((await view()).expiresAt,third.expiresAt);
  assert.equal((await view()).utcPoints.used,7);
  assert.equal((await current()).invitation.generation,3);
  passed('restart rediscovered the signed generation and only the new credential');
  return replacement;
}
