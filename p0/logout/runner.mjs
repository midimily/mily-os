import { runAccessChecks } from '../access/check.mjs';
import { logoutChecks } from './check.mjs';
await runAccessChecks(logoutChecks, {kind:'server-logout-integration'});
