"""Read-only native B sampler. Only the named platform service, never business data."""
import json
from pathlib import Path
import sys
import time

GROUP = Path('/sys/fs/cgroup/system.slice/mily-platform-e025.service')
MIB = 1024**2


def sample(group, host):
    inode = group.stat().st_ino
    def counters(name):
        return {key:int(value) for key,value in (line.split() for line in (group/name).read_text().splitlines())}
    def number(name):
        return int((group/name).read_text())
    events = counters('memory.events')
    info = {line.split(':')[0]:int(line.split()[1])*1024 for line in host.read_text().splitlines()
            if line.startswith(('MemAvailable:', 'SwapFree:'))}
    row = dict(event='sample',at=round(time.time(),3),current=number('memory.current'),
               swap=number('memory.swap.current'),pids=number('pids.current'),
               cpuUsec=counters('cpu.stat')['usage_usec'],memoryHigh=events['high'],memoryMax=events['max'],
               oom=events['oom'],oomKill=events['oom_kill'],available=info['MemAvailable'],freeSwap=info['SwapFree'])
    if group.stat().st_ino!=inode or row['pids']<1:
        raise ValueError('unstable_group')
    return inode,row


def summarize(rows):
    if len(rows)<2:
        return {'state':'insufficient_samples'}
    elapsed=rows[-1]['at']-rows[0]['at']
    if any(b.get('restart') or not 30<=b['at']-a['at']<90 or
           any(b[k]<a[k] for k in ('cpuUsec','oom','oomKill','memoryHigh','memoryMax'))
           for a,b in zip(rows,rows[1:])):
        return {'state':'discontinuous'}
    def median(key):
        values=sorted(r[key] for r in rows)
        return values[len(values)//2]
    cpu=[(b['cpuUsec']-a['cpuUsec'])/10000/(b['at']-a['at']) for a,b in zip(rows,rows[1:])]
    window=min(15,len(rows)//2)
    diff=sum(b['current']-a['current'] for a,b in zip(rows[:window],rows[-window:]))/window
    result=dict(state='observed',durationSec=round(elapsed,2),windowSamples=window,
        currentMedianMiB=round(median('current')/MIB,2),currentWindowDeltaMiB=round(diff/MIB,2),
        sampledMaxMiB=round(max(r['current'] for r in rows)/MIB,2),swapMaxMiB=round(max(r['swap'] for r in rows)/MIB,2),
        cpuOneCoreMeanPct=round((rows[-1]['cpuUsec']-rows[0]['cpuUsec'])/10000/elapsed,3),
        cpuOneCoreMaxPct=round(max(cpu),3),maxTasks=max(r['pids'] for r in rows),
        eventDeltas={k:rows[-1][k]-rows[0][k] for k in ('memoryHigh','memoryMax','oom','oomKill')})
    if 'available' in rows[0]:
        result['minAvailableMiB']=round(min(r['available'] for r in rows)/MIB,2)
    if 'roundMs' in rows[0]:
        result['roundP95Ms']=sorted(r['roundMs'] for r in rows)[(95*len(rows)-1)//100]
    return result


def run():
    if sys.argv[1:] not in (['once'],['day']):
        sys.exit('Usage: trend.py once | day')
    anchor=time.monotonic()
    prior=None
    rows=[]
    count=1441 if sys.argv[1]=='day' else 1
    for index in range(count):
        due=anchor+index*60
        time.sleep(max(0,due-time.monotonic()))
        if time.monotonic()-due>=30:
            sys.exit('Missed interval. No catch-up samples.')
        try:
            inode,row=sample(GROUP,Path('/proc/meminfo'))
        except (OSError,KeyError,ValueError):
            print(json.dumps(dict(event='unavailable',at=time.time(),health='unknown')),flush=True)
            sys.exit(2)
        row['restart']=prior is not None and prior!=inode
        prior=inode
        print(json.dumps(row),flush=True)
        rows.append(row)
    if count>1:
        result=summarize(rows)
        print(json.dumps(dict(event='trend',trend=result,capacityValidated=False)))
        if result['state']!='observed' or rows[-1]['oom'] or rows[-1]['oomKill']:
            sys.exit(2)


if __name__=='__main__':
    run()
