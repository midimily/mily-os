import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import {HostQueue} from '../../p0/collector/queue.mjs';
import {sampleHost} from '../../p0/collector/sample.mjs';
import {sampleService} from '../../p0/collector/application-sample.mjs';
import {validateApplication} from '../../p0/collector/application-protocol.mjs';
import {budget, cycle, serviceUnit} from '../e030/passive.mjs';
import {validate, guard, post, verifyLimits} from '../e030/agent.mjs';
import {continuous} from './continuous.mjs';

const data = '/srv/mily-collector-e029/private/current/data/';
const files = ['queue.sqlite','application-queue.sqlite'];
const emit = record => console.log(JSON.stringify({monitor:'e031', productHttp:false, ...record}));

async function main() {
  process.umask(0o077);
  const op = process.argv[2];
  if (process.argv.length !== 3 || !['check','run'].includes(op)) throw Error('operation');
  const token = validate();
  const queues = files.map(file => {
    const db = new DatabaseSync(data + file, {readOnly:true});
    try {
      return db.prepare('SELECT paused,dropped,failures,(SELECT count(*) FROM queue) queued FROM state WHERE id=1').get();
    } finally { db.close(); }
  });
  const unsafe = queues.some(q => q.paused || q.dropped || q.queued > 1);
  if (op === 'check') {
    const pressure = guard();
    const service = pressure ? 'not_checked' : (await sampleService(serviceUnit)).state;
    const admitted = !pressure && service === 'pass' && !unsafe;
    emit({event:'check', admitted, pressure, service, queues, reported:false});
    return admitted ? 0 : 78;
  }
  if (unsafe) {
    emit({event:'halt', reason:'queue_review', queues});
    return 78;
  }
  const accounting = verifyLimits('mily-e031-passive.service');
  const stop = new AbortController();
  for (const sig of ['SIGTERM','SIGINT']) process.once(sig, () => stop.abort());
  const lease = new DatabaseSync(data + 'lease.sqlite');
  let hostQueue, appQueue;
  try {
    lease.exec('BEGIN EXCLUSIVE');
    lease.prepare('SELECT count(*) FROM mutex').get();
    hostQueue = new HostQueue(data + files[0]);
    appQueue = new HostQueue(data + files[1], validateApplication);
    const outcome = await continuous({
      clock:() => performance.now(), stopped:() => stop.signal.aborted,
      wait:ms => sleep(ms, null, {signal:stop.signal}).catch(e => {
        if (e.name !== 'AbortError') throw e;
      }),
      emit:result => emit({...result, ...accounting()}),
      tick:() => {
        const reason = budget(accounting());
        if (reason) return {event:'halt', reason};
        return cycle({guard, hostQueue, appQueue, sampleHost, sampleService, now:Date.now,
          send:(kind, sample) => post(token, kind, sample, stop.signal)});
      }
    });
    return outcome === 'halt' ? 78 : 0;
  } finally {
    hostQueue?.close();
    appQueue?.close();
    lease.close();
  }
}
main().then(code => { process.exitCode = code; }).catch(error => {
  const transient = ['SQLITE_BUSY','SQLITE_LOCKED','SQLITE_FULL','SQLITE_IOERR'].includes(error.code)
    || [5,6,10,13].includes(error.errcode);
  emit({event:'halt', reason:transient ? 'storage_retry' : 'check_installation_limits_or_lease'});
  process.exitCode = transient ? 75 : 78;
});
