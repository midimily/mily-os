import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { platform, arch, release } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { newWebSocketRpcSession } from 'capnweb';
import { hashPassword } from 'p0-password';
import { Processes } from '../identity/processes.mjs';
import { IdentityStore } from '../identity/store.mjs';
import { revocationClient } from '../identity/revocation-client.mjs';

export async function runAccessChecks(browserChecks, options = {}) {
  process.umask(0o077);
  const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
  const binary = process.env.P0_WORKERD;
  assert.ok(binary);
  const report = { kind: options.kind ?? (browserChecks ? 'closed-access-browser' : 'closed-access-integration'), baseline: manifest.baseline,
    patchHashes: manifest.patchHashes, sourceHashes: manifest.sourceHashes,
    environment: { platform: platform(), arch: arch(), release: release(), node: process.version },
    workerd: execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), startedAt: new Date().toISOString(), tests: [], passed: false };
  const children = new Processes(), stubs = [], secrets = [];
  const secret = value => { secrets.push(value); return value; };
  const keep = stub => { stubs.push(stub); return stub; };
  const dispose = () => { for (const stub of stubs.splice(0)) { try { stub[Symbol.dispose](); } catch {} } };
  const test = async (name, fn) => {
    const start = Date.now();
    try { await fn(); assert.equal(children.interrupted, false); report.tests.push({ name, status: 'passed', durationMs: Date.now() - start }); }
    catch (error) { report.tests.push({ name, status: 'failed' }); throw error; }
  };
  const refused = async (fn, pattern = /MILY_PRIVATE_DEPLOYMENT/) => {
    let timer;
    try { await assert.rejects(Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('TEST_TIMEOUT')), 5000); })]), pattern); }
    finally { clearTimeout(timer); }
  };
  let upstream, monitor, api, alice, bob, carol, workspace, workspaceId, gadgetId, link, archive, oldBlueprint, monitorToken;
  const password = secret(randomBytes(24).toString('base64url'));
  const key = secret(randomBytes(32).toString('hex'));
  let executor,executorTemplates;
  const executorKey = options.executor ? secret(randomBytes(32).toString('hex')) : undefined;
  async function startExecutor() {
    executor=await children.start('executor','/usr/local/bin/mily-executor-launch',['lease']);
    for(const [name,template] of Object.entries(executorTemplates))await writeFile(name,template.replaceAll('EXECUTOR_PORT',new URL(executor.origin).port));
  }
  const passwords = { alice: await hashPassword('alice', password), bob: randomBytes(32), carol: randomBytes(32) };
  const open = () => keep(newWebSocketRpcSession(upstream.origin.replace('http:', 'ws:') + '/api'));
  async function start(config) {
    upstream = await children.start('workerd', binary, ['serve', '--experimental', '--socket-addr=http=127.0.0.1:0',
      '--socket-addr=contracts=127.0.0.1:0', '--socket-addr=control=127.0.0.1:0', ...(options.codemode ? ['--socket-addr=model=127.0.0.1:0'] : []), '--control-fd=3', config], true);
  }
  async function login() {
    api = open();
    alice = keep(await api.authenticate(secret(await api.login('alice', passwords.alice))));
    bob = keep(await open().authenticate(secret(await open().login('bob', passwords.bob))));
    carol = keep(await open().authenticate(secret(await open().login('carol', passwords.carol))));
    workspace = keep(await alice.openWorkspace(workspaceId));
  }
  const local = fn => { const store = new IdentityStore('identity.sqlite'); try { return fn(store); } finally { store.close(); } };
  async function monitorRequest(path, token, method = 'GET') {
    const response = await fetch(monitor.origin + '/monitor/v1/' + path, { method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200, `monitor ${path}`); return response.json();
  }
  try {
    if(options.executor) {
      await mkdir('executor/jobs',{recursive:true});
      await writeFile('executor-config.json',JSON.stringify({key:executorKey}),{mode:0o600});
      await writeFile('executor-key.txt',executorKey,{mode:0o600});
      executorTemplates=Object.fromEntries(await Promise.all(['workshop.capnp','fixture.capnp'].map(async name=>[name,await readFile(name,'utf8')])));
      await startExecutor();
    }
    await test('fixture-proves-existing-users-grants-links-and-published-blueprint', async () => {
      await writeFile('revocation-key.txt', key, { mode: 0o600 });
      await start('fixture.capnp'); api = open();
      for (const name of ['alice', 'bob', 'carol']) assert.ok(secret(await api.createAccount(name, `P0 ${name}`, passwords[name])));
      alice = keep(await api.authenticate(secret(await api.login('alice', passwords.alice))));
      await alice.completeOnboarding();
      let featured;
      for (let n = 0; n < 100; n++) { featured = await alice.listFeaturedBlueprints(); if (featured.length === manifest.expectedBlueprints.length) break; await delay(100); }
      assert.deepEqual(featured.map(entry => entry.id).sort(), manifest.expectedBlueprints);
      archive = new Uint8Array(await new Response(await api.downloadBlueprint(featured[0].id)).arrayBuffer());
      oldBlueprint = await alice.importBlueprint(new Blob([archive]).stream());
      assert.ok(await api.getBlueprint(oldBlueprint));
      workspace = keep(await alice.newWorkspaceFromBlueprint(featured[0].id, {}));
      const metadata = await workspace.getMetadata(); workspaceId = metadata.id; gadgetId = metadata.defaultGadgetId; assert.ok(Number.isInteger(gadgetId));
      await workspace.setTitle('P0 private workspace');
      link = await workspace.createShareLink('workspace'); secret(link.key);
      bob = keep(await open().authenticate(secret(await open().login('bob', passwords.bob))));
      const shared = keep(await bob.openWorkspace(workspaceId, link.key));
      assert.equal((await shared.getMetadata()).title, 'P0 private workspace');
      assert.ok(await workspace.addCollaborator('carol', 'workspace'));
      dispose(); await children.stop(upstream);
    });
    await test('closed-default-config-and-direct-registration-refusal', async () => {
      await start('workshop.capnp'); await login();
      const config = await api.getServerConfig();
      for (const field of ['signupsEnabled', 'snapshotSharingEnabled', 'userSearchEnabled']) assert.equal(config[field], false);
      await refused(() => api.createAccount('uninvited', 'P0 refused', randomBytes(32)), /signups.*disabled/i);
      assert.equal(await api.login('uninvited', passwords.bob), null);
    });
    await test('admin-settings-cannot-reopen-deployment-ceiling', async () => {
      const admin = keep(await alice.getAdminApi()); assert.ok(admin);
      await admin.setSignupsEnabled(true); await admin.setSnapshotSharingEnabled(true); await admin.setUserSearchEnabled(true);
      const config = await open().getServerConfig();
      for (const field of ['signupsEnabled', 'snapshotSharingEnabled', 'userSearchEnabled']) assert.equal(config[field], false);
      await refused(() => api.createAccount('uninvited', 'P0 refused', randomBytes(32)), /signups.*disabled/i);
    });
    await test('previously-redeemed-direct-and-old-link-access-refused', async () => {
      for (const user of [bob, carol]) for (const shareKey of [undefined, link.key]) await refused(async () => keep(await user.openWorkspace(workspaceId, shareKey)));
      assert.equal((await workspace.getMetadata()).title, 'P0 private workspace');
    });
    await test('new-share-links-rotation-grants-and-default-link-refused', async () => {
      await refused(() => workspace.createShareLink('workspace'));
      await refused(() => workspace.newShareLinkKey(link.linkId));
      await refused(() => workspace.changeDefaultShareLink(link.linkId, 'workspace', []));
      await refused(() => workspace.addCollaborator('bob', 'workspace'));
      assert.ok((await workspace.listShareLinks()).some(entry => entry.linkId === link.linkId));
    });
    await test('anonymous-blueprint-metadata-download-and-http-preview-closed', async () => {
      const anonymous = open();
      for (const id of [oldBlueprint, ...manifest.expectedBlueprints, 'missing']) {
        await refused(() => anonymous.getBlueprint(id)); await refused(() => anonymous.downloadBlueprint(id));
        const response = await fetch(upstream.origin + '/blueprint-screenshot/' + id);
        assert.equal(response.status, 404); assert.equal(response.headers.get('cache-control'), 'no-store');
      }
      assert.equal((await fetch(upstream.origin + '/api', { method: 'POST', body: '[]' })).status, 405);
    });
    await test('bundled-templates-still-work-nonbundled-and-import-refused', async () => {
      assert.deepEqual((await alice.listFeaturedBlueprints()).map(entry => entry.id).sort(), manifest.expectedBlueprints);
      for (const id of manifest.expectedBlueprints) assert.ok((await keep(await alice.newWorkspaceFromBlueprint(id, {})).getMetadata()).id);
      await refused(() => alice.newWorkspaceFromBlueprint(oldBlueprint, {}), /Blueprint not found/);
      await refused(() => alice.importBlueprint(new Blob([archive]).stream()));
    });
    await test('snapshot-and-blueprint-publish-mutations-refused', async () => {
      await refused(() => workspace.getGadgetSnapshot(gadgetId), /snapshot.*disabled|SNAPSHOT_SHARING_DISABLED/i);
      const gadget = keep(await workspace.getGadget(gadgetId));
      await refused(() => gadget.createBlueprint('P0 refused'));
      await refused(() => workspace.updateBlueprint(oldBlueprint, { title: 'P0 refused' }));
      await refused(() => workspace.retryBlueprintPublish(oldBlueprint));
    });
    await test('closed-kernel-still-verifies-independent-monitor-identity', async () => {
      const keys = generateKeyPairSync('ed25519');
      await writeFile('identity-private.pem', keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
      await writeFile('identity-public.pem', keys.publicKey.export({ type: 'spki', format: 'pem' }));
      await writeFile('identity-config.json', JSON.stringify({ upstreamOrigin: upstream.origin, ...(options.selfServiceLogout ? { selfServiceLogout: true, controlOrigin: upstream.origins.control } : {}) }));
      const subjects = options.selfServiceLogout ? ['alice', 'bob'] : ['alice'];
      local(store => store.enroll({ subjects, businesses: [{ id: 'synthetic', environment: 'test', name: 'P0 synthetic business' }],
        grants: subjects.map(subject => ({ subject, businessId: 'synthetic', environment: 'test' })) }));
      monitor = await children.start('monitor', process.execPath, ['identity-server.mjs']);
      const upstreamToken = secret(await api.login('alice', passwords.alice));
      const ticket = secret((await monitorRequest('auth/ticket', upstreamToken, 'POST')).ticket);
      monitorToken = secret((await monitorRequest('auth/session', ticket, 'POST')).token);
      assert.equal((await monitorRequest('businesses', monitorToken)).businesses.length, 1);
    });
    await test('sigkill-keeps-monitor-readable-and-restart-keeps-policy-closed', async () => {
      dispose(); await children.stop(upstream, 'SIGKILL');
      assert.equal((await monitorRequest('businesses', monitorToken)).businesses.length, 1);
      await start('workshop.capnp'); await login();
      assert.equal((await api.getServerConfig()).signupsEnabled, false);
      await refused(() => bob.openWorkspace(workspaceId, link.key));
      await refused(() => api.createAccount('uninvited', 'P0 refused', randomBytes(32)), /signups.*disabled/i);
      assert.equal((await workspace.getMetadata()).title, 'P0 private workspace');
    });
    if (browserChecks) await browserChecks({ test, report, get origin() { return upstream.origin; }, get modelOrigin() { return upstream.origins.model; }, password, secret, open, refused, keep, workspaceId,
      get monitorOrigin() { return monitor.origin; }, monitorToken,
      get executorOrigin() { return executor?.origin; },executorKey,
      stopExecutor: async () => children.stop(executor),
      crashExecutor: async () => children.stop(executor,'SIGKILL'),
      pauseExecutor: () => process.kill(executor.child.pid,'SIGSTOP'),
      resumeExecutor: () => process.kill(executor.child.pid,'SIGCONT'),
      restartExecutor: async () => { await children.stop(executor); await startExecutor(); },
      otherCredential: async () => secret(await open().login('bob', passwords.bob)),
      stopMonitor: async () => children.stop(monitor, 'SIGKILL'),
      stopWorkshop: async () => { dispose(); await children.stop(upstream, 'SIGKILL'); },
      refreshMonitor: async () => {
        await children.stop(monitor);
        await writeFile('identity-config.json', JSON.stringify({ upstreamOrigin: upstream.origin, ...(options.selfServiceLogout ? { selfServiceLogout: true, controlOrigin: upstream.origins.control } : {}) }));
        monitor = await children.start('monitor', process.execPath, ['identity-server.mjs']);
      },
      restart: async () => { dispose(); await children.stop(upstream, 'SIGKILL'); await start('workshop.capnp'); },
      disable: async () => {
        local(store => store.revoke('alice'));
        const [job] = local(store => store.pendingRevocations());
        if (!job) return;
        const receipt = await revocationClient(upstream.origins.control, key)(job);
        local(store => store.confirmRevocation(job, receipt));
      } });
    report.passed = true;
  } catch (error) { report.error = String(error.message); process.exitCode = 1; }
  finally {
    dispose(); await children.close(); report.endedAt = new Date().toISOString();
    const sanitize = value => secrets.filter(value => typeof value === 'string' && value.length > 8).reduce((text, value) => text.replaceAll(value, '[redacted]'), value);
    await writeFile('services.log', sanitize(children.children.map(child => `${child.name}\n${child.log}`).join('\n')));
    const result = sanitize(JSON.stringify(report, null, 2));
    await writeFile('result.json', result + '\n'); console.log(result);
  }
}
