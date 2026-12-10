// Fixed local operator commands for synthetic P0 fixtures; not exposed through HTTP/RPC/Agent.
import { readFileSync } from 'node:fs';
import { IdentityStore } from './store.mjs';
process.umask(0o077);
const [operation, subject, businessId, environment, ...extra] = process.argv.slice(2);
if (extra.length || !(['enroll', 'disable', 'revoke-grant'].includes(operation))) throw new Error('Invalid operator command');
const store = new IdentityStore('identity.sqlite');
try {
  if (operation === 'enroll' && !subject) store.enroll(JSON.parse(readFileSync('identity-fixtures.json', 'utf8')));
  else if (operation === 'disable' && subject && !businessId) console.log(JSON.stringify(store.revoke(subject)));
  else if (operation === 'revoke-grant' && subject && businessId && environment) console.log(JSON.stringify(store.revoke(subject, { businessId, environment })));
  else throw new Error('Invalid operator arguments');
} finally { store.close(); }
