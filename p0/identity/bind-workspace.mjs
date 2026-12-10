// Explicit local operator utility; never an HTTP/RPC/Agent endpoint. Files are local P0 inputs.
import { readFileSync, statSync } from 'node:fs';
import { IdentityStore } from './store.mjs';
import { configureWorkspace } from './workspace.mjs';
import { upstreamWorkspaceVerifier } from './upstream.mjs';
process.umask(0o077);
const [operation, specPath, credentialPath, ...extra] = process.argv.slice(2);
if (extra.length || !['bind','retire'].includes(operation) || !specPath || (operation === 'bind') !== !!credentialPath) throw new Error('Usage: bind-workspace.mjs bind <spec.json> <credential-file> | retire <workspace-id>');
const store = new IdentityStore('identity.sqlite');
try {
  if (operation === 'retire') { store.retireWorkspace(specPath); console.log(JSON.stringify({state:'retired'})); }
  else {
    if (!statSync(credentialPath).isFile() || (statSync(credentialPath).mode & 0o077)) throw new Error('Credential file must be owner-only');
    const config = JSON.parse(readFileSync('identity-config.json','utf8'));
    const result = await configureWorkspace(store,upstreamWorkspaceVerifier(config.upstreamOrigin),
      JSON.parse(readFileSync(specPath,'utf8')),readFileSync(credentialPath,'utf8').trim());
    console.log(JSON.stringify(result));
  }
} catch { console.error('workspace_configuration_failed'); process.exitCode=1; }
finally { store.close(); }
