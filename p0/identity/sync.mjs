import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { IdentityStore } from './store.mjs';
import { revocationClient } from './revocation-client.mjs';
import { syncDueRevocations } from './sync-work.mjs';

process.umask(0o077);
const once = process.argv[2] === '--once';
if (process.argv.length > (once ? 3 : 2)) throw new Error('Usage: identity-sync.mjs [--once]');
const { controlOrigin } = JSON.parse(await readFile('identity-config.json', 'utf8'));
const send = revocationClient(controlOrigin, (await readFile('revocation-key.txt', 'utf8')).trim());
const store = new IdentityStore('identity.sqlite');
const abort = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => abort.abort());
try {
  do {
    const result = await syncDueRevocations(store, send, abort.signal);
    if (once || result.attempted) process.stdout.write(JSON.stringify(result) + '\n');
    if (!once) try { await delay(1000, undefined, { signal: abort.signal }); } catch { /* shutdown */ }
  } while (!once && !abort.signal.aborted);
} finally { store.close(); }
