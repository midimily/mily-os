// Local cold-drill helper. Accept only a stopped, verified rollback copy.
import {join} from 'node:path';
import {snapshotPlatform,verifySnapshot} from '../../../p0/platform/recovery.mjs';

process.umask(0o077);
const [job,...rest]=process.argv.slice(2);
if(!job||rest.length)throw Error('expected_job_directory');
const saved=await snapshotPlatform(join(job,'previous/resources/platform.sqlite'),job);
await verifySnapshot(saved.dir,saved.pin);
console.log(JSON.stringify({file:join(saved.dir,'platform.sqlite')}));
