// The scheduler owns no production URLs or credentials. Only its fixed Linux entry point supplies I/O.
export const periodMs = 60_000;
export const windows = Object.freeze([15, 60, 1440]);
export const serviceUnit = 'viteai-product.service';

// Count the entire systemd cgroup, including the startup checksum and systemctl child processes.
export function budget({elapsedMs,usageUsec,memoryBytes,inactiveFileBytes,limitEvents}) {
  if (![elapsedMs,usageUsec,memoryBytes,inactiveFileBytes,limitEvents].every(n=>Number.isFinite(n)&&n>=0))
    return 'accounting_unknown';
  if (limitEvents || memoryBytes-inactiveFileBytes >= 96*1024**2) return 'collector_memory';
  if (elapsedMs >= 120000 && usageUsec > elapsedMs*20) return 'collector_cpu';
  return null;
}

export function storageReport({diskBytes,inodeFree,ioFull}) {
  const reasons=[];
  if (!Number.isFinite(diskBytes)||diskBytes<0||!Number.isFinite(inodeFree)||inodeFree<0||inodeFree>1||
      !Number.isFinite(ioFull)||ioFull<0||ioFull>100) reasons.push('storage_unknown');
  else {
    if (diskBytes<1024**3) reasons.push('disk_free_low');
    if (inodeFree<.05) reasons.push('inode_free_low');
    if (ioFull>=1) reasons.push('io_full_high');
  }
  return {availableMiB:Number.isFinite(diskBytes)?Math.floor(diskBytes/1024**2):null,
    inodeFreePercent:Number.isFinite(inodeFree)?Math.floor(inodeFree*10000)/100:null,
    ioFullAvg10:ioFull??null,reasons};
}

export function pressure({availableKiB, totalKiB, diskBytes, inodeFree, cpus, load, cpuSome, ioFull, memFull}) {
  if (![availableKiB,totalKiB,diskBytes,inodeFree,cpus,load,cpuSome,ioFull,memFull]
    .every(n => Number.isFinite(n) && n >= 0) || !Number.isInteger(cpus) || !cpus ||
    !totalKiB || availableKiB > totalKiB || inodeFree > 1 || Math.max(cpuSome,ioFull,memFull)>100)
    return 'pressure_unknown';
  if (availableKiB < Math.max(524288, totalKiB * .15) || memFull >= 1) return 'memory';
  if (storageReport({diskBytes,inodeFree,ioFull}).reasons.length) return 'storage';
  if (load >= cpus * .85 || cpuSome >= 20) return 'cpu';
  return null;
}

// Recheck only a transient host I/O stall, without re-reading the runtime binary or the queues.
export async function preflightPressure(read, wait, report) {
  for (let index=0; ;index++) {
    const sample=read();
    const {reasons}=sample.storage;
    if (index>=2 || sample.pressure!=='storage' || reasons.length!==1 || reasons[0]!=='io_full_high')
      return sample;
    report({event:'io_wait',...sample,recheckSeconds:10});
    await wait(10000);
  }
}

export function preflightReport(sample,service,queues) {
  const reasons=[];
  if(sample.pressure) reasons.push(...(sample.pressure==='storage'?sample.storage.reasons:[sample.pressure]));
  else if(service!=='pass') reasons.push('service_not_passing');
  if(queues.some(q=>q.paused||q.dropped||q.queued>1)) reasons.push('queue_review');
  return {event:'preflight',...sample,service,queues,admitted:reasons.length===0,reasons,
    productHttp:false,reported:false};
}

export function passiveApplication(service) {
  if (service.unit !== serviceUnit) throw Error('unit_mismatch');
  const off = {state:'unknown',reason:'not_configured'};
  return {healthProfile:'product-v1', service, live:off, ready:off, task:null, taskError:'not_configured'};
}

// No catch-up bursts. A pending pair blocks new work. A partial acknowledgement is retained per stream.
export async function cycle({guard, hostQueue, appQueue, sampleHost, sampleService, send, now}) {
  const reason = guard();
  if (reason) return {event:'skipped',reason};
  const queues = [hostQueue, appQueue];
  const before = queues.map(q=>q.status());
  if (before.some(q=>q.paused || q.dropped || q.queued > 1)) return {event:'halt',reason:'queue_review'};
  const retry = before.some(q=>q.queued);
  if (!retry) {
    const host = await sampleHost();
    if (host.values.cpu === null || host.values.memory === null) return {event:'skipped',reason:'sample_unknown'};
    if (host.values.cpu >= .85 || host.values.memory >= .85) return {event:'skipped',reason:'busy_sample'};
    const app = passiveApplication(await sampleService(serviceUnit));
    hostQueue.enqueue(host.values,host.observed_at);
    appQueue.enqueue(app,now());
  }
  const ack = {};
  for (const [index,queue] of queues.entries()) {
    if (!queue.status().queued) continue;
    const sample = queue.next(now());
    if (!sample) return {event:'deferred',reason:'backoff',ack};
    const kind = index ? 'application' : 'host';
    try {
      const receipt = await send(kind,sample);
      queue.acknowledge(receipt);
      ack[kind] = receipt.status;
    } catch (e) {
      const status = Number.isInteger(e.status) ? e.status : 0;
      queue.failed(status,now());
      return {event:queue.status().paused ? 'halt' : 'failed',reason:'delivery',status,ack};
    }
  }
  return {event:retry?'replayed':'reported',ack};
}

export async function schedule({minutes, clock, wait, tick, emit, stopped}) {
  if (!windows.includes(minutes)) throw Error('window');
  const end = clock() + minutes*periodMs;
  let failures=0, skips=0, attempts=0, reported=0;
  while (!stopped() && attempts<minutes && clock()<end) {
    const start = clock();
    const result = await tick();
    emit({...result,attempt:++attempts});
    if (result.event==='halt') return 'halt';
    if (result.event==='reported') reported++;
    if (result.event==='reported'||result.event==='replayed') failures=0;
    if (result.event==='failed' && ++failures>=3) return 'delivery_stopped';
    skips = result.event==='skipped' ? skips+1 : 0;
    if (skips>=3) return 'pressure_stopped';
    // Failure delays are one then two minutes. Never shorten the period after a slow cycle.
    const next = start+periodMs*Math.max(failures>=2?2:1,Math.floor((clock()-start)/periodMs)+1);
    if (next>=end || attempts>=minutes || stopped()) break;
    await wait(next-clock());
  }
  if (stopped()) return 'stopped';
  if (!reported || failures || skips) return 'incomplete';
  return 'ended';
}
