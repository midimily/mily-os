import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { platform, arch, release } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { newWebSocketRpcSession } from 'capnweb';
let origin, contracts;

const directory = process.cwd();
const binary = process.env.P0_WORKERD;
if (!binary) throw new Error('P0_WORKERD required');
const manifest = JSON.parse(await readFile('manifest.json','utf8'));
const report = {kind:'upstream-workshop-integration',baseline:manifest.baseline,environment:{platform:platform(),arch:arch(),release:release(),node:process.version},workerd:execFileSync(binary,['--version'],{encoding:'utf8'}).trim(),startedAt:new Date().toISOString(),tests:[],passed:false};
let child, interrupted;
let log = '';
const kill = signal => { if (child?.pid) { try { process.kill(-child.pid,signal); } catch {} } };
const onTerm = () => { interrupted = true; kill('SIGKILL'); };
process.on('SIGTERM',onTerm); process.on('SIGINT',onTerm);
const stop = async signal => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child,'close'); kill(signal);
  const timer = setTimeout(()=>kill('SIGKILL'),3000);
  try { await closed; } finally { clearTimeout(timer); }
};
const start = async () => {
  if (interrupted) throw new Error('Interrupted');
  const offset = log.length;
  origin=undefined; contracts=undefined;
  child = spawn(binary,['serve','--experimental','--socket-addr=http=127.0.0.1:0','--socket-addr=contracts=127.0.0.1:0','--control-fd=3','workshop.capnp'],{cwd:directory,detached:true,stdio:['ignore','pipe','pipe','pipe']});
  let control='';
  child.stdio[3].on('data',chunk=>{
    control+=chunk;
    while(control.includes('\n')) {
      const index=control.indexOf('\n');
      const line=control.slice(0,index);control=control.slice(index+1);
      try {
        const value=JSON.parse(line);
        if(value.event==='listen' && Number.isInteger(value.port) && value.port>0 && value.port<=65535) {
          if(value.socket==='http') origin=`http://127.0.0.1:${value.port}`;
          if(value.socket==='contracts') contracts=`http://127.0.0.1:${value.port}`;
        }
      } catch { log+='Invalid workerd control message\n'; }
    }
  });
  child.on('error',error=>{ log += error.message; });
  child.stdout.on('data',chunk=>{log+=chunk;}); child.stderr.on('data',chunk=>{log+=chunk;});
  for (let n=0;n<100;n++) {
    if (interrupted) throw new Error('Interrupted');
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(log.slice(offset));
    if(origin && contracts) try { const response = await fetch(origin,{signal:AbortSignal.timeout(1000)}); if(response.ok) return; } catch {}
    await delay(100);
  }
  throw new Error(`Startup timeout: ${log.slice(offset)}`);
};
const test = async (name, fn) => {
  const started = Date.now();
  try { await fn(); if (interrupted) throw new Error('Interrupted'); report.tests.push({name,status:'passed',durationMs:Date.now()-started}); }
  catch(error) { report.tests.push({name,status:'failed',error:error.message}); throw error; }
};
const open = () => newWebSocketRpcSession(origin.replace('http:','ws:')+'/api');
const dispose = stub => stub?.[Symbol.dispose]();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const password = new Uint8Array(randomBytes(32));
const avatar = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
let api, authed, workspace, bob;
let workspaceId;
const archives = {};
try {
  await test('standalone-upstream-and-assets',async()=>{
    await start();
    const html = await (await fetch(origin)).text();
    const script = html.match(/<script[^>]+src="([^"]+)"/);
    assert.ok(script,'Built frontend script');
    const asset = await fetch(new URL(script[1],origin));
    assert.equal(asset.status,200);
    assert.ok((await asset.arrayBuffer()).byteLength>100);
  });
  await test('persistent-storage-contracts',async()=>{
    const response = await fetch(contracts+'/check',{method:'POST'});
    assert.equal(response.status,200,await response.clone().text());
    report.storage = await response.json();
    assert.equal(report.storage.passed.length,6);
  });
  await test('real-signup-login-avatar-and-invalid-credentials',async()=>{
    api = open();
    assert.equal((await api.getServerConfig()).passwordAuthEnabled,true);
    const token = await api.createAccount('p0owner','P0 synthetic owner',password);
    assert.ok(token);
    assert.equal(await api.login('p0owner',new Uint8Array(32)),null);
    await assert.rejects(async()=>{ const invalid = await api.authenticate('invalid-token'); dispose(invalid); });
    authed = await api.authenticate(await api.login('p0owner',password));
    assert.equal(await authed.getAdminApi(),null);
    await authed.setAvatar(avatar);
    assert.deepEqual([...await authed.getAvatar('p0owner')],[...avatar]);
    await assert.rejects(async()=>authed.setAvatar(new Uint8Array(100*1024+1)));
  });
  await test('all-bundled-blueprints-download-and-instantiate',async()=>{
    let featured=[];
    for(let n=0;n<100;n++) {
      featured=await authed.listFeaturedBlueprints();
      if(featured.length===manifest.expectedBlueprints.length) break;
      await delay(100);
    }
    assert.deepEqual(featured.map(b=>b.id).sort(),manifest.expectedBlueprints);
    for (const entry of featured) {
      assert.equal((await api.getBlueprint(entry.id)).metadata.commitId,entry.metadata.commitId);
      const bytes = new Uint8Array(await new Response(await api.downloadBlueprint(entry.id)).arrayBuffer());
      assert.ok(bytes.length>100);
      archives[entry.id] = {sha256:hash(bytes),bytes:bytes.length,commitId:entry.metadata.commitId};
      const ws = await authed.newWorkspaceFromBlueprint(entry.id,{});
      try { assert.ok((await ws.getMetadata()).id); } finally { dispose(ws); }
    }
    for(const reserved of ['.adminConfig','.featured']) { assert.equal(await api.getBlueprint(reserved),null); await assert.rejects(async()=>api.downloadBlueprint(reserved)); }
    report.blueprints=archives;
  });
  await test('workspace-write-and-cross-user-refusal',async()=>{
    workspace=await authed.newWorkspace();
    workspaceId=(await workspace.getMetadata()).id;
    await workspace.setTitle('P0 persisted workspace');
    bob=await api.authenticate(await api.createAccount('p0other','P0 other user',new Uint8Array(randomBytes(32))));
    await assert.rejects(async()=>{const denied=await bob.openWorkspace(workspaceId); dispose(denied);});
    dispose(bob);bob=undefined;
  });
  await test('sigkill-restart-login-workspace-and-objects',async()=>{
    dispose(workspace);workspace=undefined; dispose(authed);authed=undefined; dispose(api);api=undefined;
    await stop('SIGKILL'); await start();
    api=open(); authed=await api.authenticate(await api.login('p0owner',password));
    workspace=await authed.openWorkspace(workspaceId);
    assert.equal((await workspace.getMetadata()).title,'P0 persisted workspace');
    const persisted=await (await fetch(contracts+'/read')).json();
    assert.deepEqual(persisted,{kv:'kv-committed',r2:'r2-committed'});
    assert.deepEqual([...await authed.getAvatar('p0owner')],[...avatar]);
    for(const [id,archive] of Object.entries(archives)) {
      const data=new Uint8Array(await new Response(await api.downloadBlueprint(id)).arrayBuffer());
      assert.equal(hash(data),archive.sha256);
    }
  });
  dispose(workspace);workspace=undefined; dispose(authed);authed=undefined;dispose(api);api=undefined;
  await stop('SIGTERM');
  await test('missing-storage-binding-refuses-startup',async()=>{
    const original=await readFile('workshop.capnp','utf8');
    const needle='(name = "STORE", durableObjectNamespace = (className = "Store", serviceName = "storage")), (name = "SCOPE", text = "contract-a")';
    assert.ok(original.includes(needle));
    try {
      await writeFile('workshop.capnp',original.replace(needle,'(name = "SCOPE", text = "contract-a")'));
      await assert.rejects(start,/Missing scoped P0 storage binding/);
    } finally { await stop('SIGTERM'); await writeFile('workshop.capnp',original); }
  });
  report.passed=true;
} catch(error) { report.error=error.message;process.exitCode=1; }
finally {
  for (const stub of [workspace,bob,authed,api]) { try{dispose(stub);}catch{} }
  await stop('SIGTERM');
  report.endedAt=new Date().toISOString();
  await writeFile('workerd.log',log);
  await writeFile('result.json',JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
  process.off('SIGTERM',onTerm);process.off('SIGINT',onTerm);
}
