import { runAccessChecks } from '../access/check.mjs';
import { monitorChecks } from './check.mjs';
await runAccessChecks(monitorChecks, { kind: 'https-monitor-integration', selfServiceLogout: true });
