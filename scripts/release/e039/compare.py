"""Compare the operator's existing, redacted local reports. No SSH or sender imports."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
from observe import ROOT, RELEASE, SCOPE, DAY, count, require, sample_window, unique

B_DIR = ROOT/'.local/e039/observations'
A_SOURCE = 'viteai-observe-v1.7.2'
A_DIR = ROOT.parent/'vite-ai-site/output/deploy'/A_SOURCE/'observations'
B_PATTERN = r'\d{8}T\d{6}Z\.json'
A_PATTERN = r'A-\d{8}-\d{6}-\d{6}Z\.json'
IO_PATTERN = r'io-\d{13}\.json'
MINUTE = 60000
CHANNELS = ('host','application')
HK = timezone(timedelta(hours=8))


def records(folder, pattern, limit):
    if not folder.exists() and not folder.is_symlink():
        return []
    require(folder.resolve(strict=True)==folder and folder.is_dir() and
            folder.stat().st_uid==os.getuid() and not folder.stat().st_mode & 0o077)
    paths = sorted((p for p in folder.iterdir() if re.fullmatch(pattern,p.name)),reverse=True)
    result = []
    for path in paths[:limit]:
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(fd)
            require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_nlink==1
                    and not st.st_mode & 0o077 and 0<st.st_size<=16384)
            raw=f.read(16385)
            require(len(raw)==st.st_size)
        report=json.loads(raw,object_pairs_hook=unique,parse_constant=lambda _:require(False))
        if pattern!=IO_PATTERN:
            require(type(report['format']) is int and report['format']==1)
        if pattern==B_PATTERN:
            stamp=count(report['observedAt'])
            require(datetime.fromtimestamp(stamp/1000,timezone.utc).strftime('%Y%m%dT%H%M%SZ.json')==path.name)
        elif pattern==IO_PATTERN:
            require(count(report['startMs'])==int(path.stem[3:]))
        else:
            stamp=count(report['service']['observedMs'])
            written=datetime.strptime(path.name,'A-%Y%m%d-%H%M%S-%fZ.json').replace(tzinfo=timezone.utc)
            require(abs(int(written.timestamp()*1000)-stamp)<MINUTE)
        result.append((report,hashlib.sha256(raw).hexdigest()))
    return result


def stamp_bounds(report):
    # Uptime is rounded down. These bounds can disprove a common process,
    # never establish identity across two unsigned snapshots.
    upper=count(report['observedAt'])-count(report['serviceMinutes'])*MINUTE
    return upper-MINUTE,upper


def platform(report):
    require(report['scope']==SCOPE and report['release']==RELEASE and
            set(report['streams'])==set(CHANNELS) and report['productionV2'] is False)
    stamp_bounds(report)
    op=report['operating']
    require(op['state'] in ('recent','stale','unavailable'))
    streams=report['streams']
    result=dict(atMs=report['observedAt'],uptimeMinutes=report['serviceMinutes'],
                restarts=count(report['restarts']),rows={},ageSeconds={},freshAtSnapshot={})
    for kind in CHANNELS:
        row=streams[kind]
        n=count(row['rows'])
        require(n>0 and count(row['rowsToThreshold'])==max(0,3600-n))
        result['rows'][kind]=n
        age=count(row['ageSeconds'])
        result['ageSeconds'][kind]=age
        result['freshAtSnapshot'][kind]=age<180 and 'no_recent_'+kind not in report['gaps']
    if 'window60m' in op:
        hour=sample_window(dict(op['window60m'],minutes=60))
        require(hour==op['window60m'])
        boundary=op.get('currentMinute','uncertain')
        require(boundary in ('pending','sampled','uncertain','unfilled'))
        result['hour']=dict(samples=hour['samples'],missingMinutes=hour['missingMinutes'],
                            hostUnconfirmed=hour['unconfirmedHostSamples'],
                            applicationUnconfirmed=hour['unconfirmedApplicationSamples'],currentMinute=boundary)
    return result


def growth(previous, current):
    a,b=platform(previous),platform(current)
    elapsed=b['atMs']-a['atMs']
    require(elapsed>0)
    # Never convert a change in retained rows into a count of sent packets.
    if (a['restarts']!=b['restarts'] or
            abs(stamp_bounds(previous)[1]-stamp_bounds(current)[1])>=MINUTE):
        return dict(state='process_boundary')
    delta={k:b['rows'][k]-a['rows'][k] for k in CHANNELS}
    rotation=current['rotations']
    require(rotation['log'] in ('unknown','not_observed','observed'))
    if (rotation['log']=='unknown' or any(count(v['at'])>=a['atMs'] for v in rotation['currentRun'].values())
            or min(delta.values())<0):
        return dict(state='retention_or_reset')
    return dict(state='net_rows_only',elapsedMs=elapsed,netRows=delta)


def tail_state(h):
    d=h['detail']
    at=count(d['asOfMs'])
    rows=d['tail']
    require(type(rows) is list and len(rows)==min(3,count(h['events'])))
    for row in rows:
        require(0<=at-count(row['atMs'])<=DAY)
        require(row['event'] in ('reported','skipped','deferred','failed','replayed','halt','stopped','unknown'))
        require(row['live'] in ('pass','fail','unknown') and
                all(row[k] in ('stored','duplicate','missing') for k in CHANNELS))
    if len(rows)<3:
        state='insufficient'
    elif at-rows[-1]['atMs']>=180000:
        state='expired'
    elif any(r['event']!='reported' for r in rows):
        state='interrupted'
    elif any(r[k]!='stored' for r in rows for k in CHANNELS):
        state='ack'
    elif any(r['live']!='pass' for r in rows):
        state='live'
    elif any(not 0<y['atMs']-x['atMs']<180000 for x,y in zip(rows,rows[1:])):
        state='interval'
    else:
        state='ok'
    require(d['continuity']==state and h['lastThree'] is (state=='ok'))
    return state


def sender(report,b):
    # Fixed A tool and directory only. A reports do not carry signed scope or
    # a B receipt identifier. Never feed this projection into a business API.
    require(report['source']==A_SOURCE and report['target']=='A' and
            set(report)=={'format','source','target','service','business','storage','queues','history','v17','priorMatch','gaps'})
    h=report['history']
    d=h['detail']
    at=count(report['service']['observedMs'])
    require(at==d['asOfMs'] and type(report['gaps']) is list and all(
        x in ('service','pressure','queues','receipts','ready','task','proof','v17') for x in report['gaps']))
    require(count(d['hourStored'])<=count(d['hourEvents'])<=count(h['events'])<=1800)
    require(count(d['hourStorageSkips'])+d['hourStored']+count(d['hourErrors'])<=d['hourEvents'])
    require(count(h['goodLive'])<=count(h['dualStored'])<=h['events'])
    flags=report['business']
    require(all(flags[x] in ('on','off') for x in ('ready','task','proof')))
    service=report['service']
    require(all(type(service[k]) is bool for k in ('enabled','writerLock','running')))
    require(report['v17']['package'] in ('absent','verified','unknown','other'))
    queues=report['queues']
    require(queues is None or set(queues)==set(CHANNELS))
    counts=[count(q[k]) for q in (queues or {}).values() for k in ('failures','paused','dropped','queued')]
    summary=dict(atMs=at,offsetFromBMs=at-b['observedAt'],lastThree=tail_state(h),gaps=report['gaps'],
                 running=service['running'],writerLock=service['writerLock'],v17Package=report['v17']['package'],
                 queueCountersZero=not any(counts) if queues else None,
                 invalid=count(h['invalid']),ready=flags['ready'],task=flags['task'],proof=flags['proof'],
                 hourEvents=d['hourEvents'],hourDualStored=d['hourStored'],
                 hourStorageSkips=d['hourStorageSkips'],hourErrors=d['hourErrors'],gaps180=count(d['gaps180']))
    require(summary['gaps180']<=max(0,h['goodLive']-1))
    if h['goodLive']>=2:
        start,end=count(d['gapStartMs']),count(d['gapEndMs'])
        require(at-DAY<=start<=end<=at and count(h['maxGapSeconds'])==(end-start+999)//1000
                and (end-start>=180000)==(d['gaps180']>0))
        lower,upper=stamp_bounds(b)
        # Allow the local report clock tolerance at either end. Do not
        # attribute a gap after the B snapshot to the observed process.
        where='unresolved'
        if end<lower-2*MINUTE:
            where='before_b_start'
        elif start>upper+2*MINUTE and end<=b['observedAt']-2*MINUTE:
            where='within_b_window'
        summary['longestLivePairGap']=dict(startMs=start,endMs=end,durationMs=end-start,relativeToB=where)
    prior=h['prior']
    require(report['priorMatch'] in ('matched','insufficient','none') and
            (prior is not None)==(report['priorMatch']=='matched'))
    if prior is not None:
        earlier=count(prior['detail']['asOfMs'])
        require(0<at-earlier<DAY and count(prior['invalid'])==0)
        # A reconstructs prior from the same visible journal rows. Do not
        # subtract a different invocation or a historical 24-hour total.
        changes={k:count(h[k])-count(prior[k]) for k in ('events','dualStored','storageSkips','errors','replayed')}
        require(min(changes.values())>=0 and
                sum(n for key,n in changes.items() if key!='events')<=changes['events'])
        summary['prior']=dict(atMs=earlier,lastThree=tail_state(prior),sincePrior=changes,
            tailStorageSkipMs=[r['atMs'] for r in prior['detail']['tail']
                               if r['event']=='skipped' and r['reason']=='storage'])
    return summary


def io_window(record, now):
    # A separate five-minute snapshot. Do not expose service byte counters
    # or infer a reason for a skip outside the sampled interval.
    require(set(record)==set(('startMs endMs seconds samples missing ioHigh events dualStored ioPeak '
                              'availableMinMiB inodeFreeMinPercent storageSkips serviceReadWriteBytes').split()))
    result={k:count(record[k]) for k in ('startMs','endMs','seconds','samples','missing','ioHigh','events','dualStored')}
    begin,end=result['startMs'],result['endMs']
    require(abs(end-begin-300000)<2500 and end<=now+MINUTE and result['seconds']==300 and
            result['samples']==151 and result['missing']+result['ioHigh']<=151 and
            result['dualStored']<=result['events']<=64)
    peak=record['ioPeak']
    require((peak is None)==(result['missing']==151))
    if peak is not None:
        require(type(peak) in (int,float) and 0<=peak<=100 and (peak>=1)==(result['ioHigh']>0))
    skips=record['storageSkips']
    require(type(skips) is list and len(skips)<=result['events']-result['dualStored'])
    labels=('clear','unknown','io','space','inode','cpu','memory','mixed')
    matched=cleared=0
    for skip in skips:
        at=count(skip['atMs'])
        require(begin<=at<=end and skip['near'] in labels and skip['after10s'] in labels)
        if skip['near']=='io':
            require(type(skip['io']) in (float,int) and 1<=skip['io']<=100)
            matched+=1
            if skip['after10s']=='clear':
                require(at+10000<=end and type(skip['ioAfter']) in (float,int) and 0<=skip['ioAfter']<1)
                cleared+=1
    return dict(**result,ioPeak=peak,storageSkips=len(skips),pairedIoOnly=matched,
                pairedClearAfter10s=cleared,causality='not_established')


def compare(now, b_dir=B_DIR, a_dir=A_DIR):
    records_b=records(b_dir,B_PATTERN,2)
    require(records_b)
    latest,sha=records_b[0]
    report=dict(format=1,diagnostic='E039-D',offline=True,scope=SCOPE,release=RELEASE,
                b=platform(latest),bSha256=sha,a=None,productionHealth='unknown',
                capacityValidated=False,activationApproved=False)
    require(now-latest['observedAt']>=-MINUTE)
    if len(records_b)>1:
        report['bChange']=growth(records_b[1][0],latest)
        report['previousBSha256']=records_b[1][1]
    records_a=records(a_dir,A_PATTERN,1)
    if records_a:
        a,sha=records_a[0]
        report['a']=sender(a,latest)
        require(now-report['a']['atMs']>=-MINUTE)
        report['aSha256']=sha
        report['a']['overlapWithBHour']=('possible' if 'hour' in report['b']
            and abs(report['a']['offsetFromBMs'])<59*MINUTE else 'not_established')
    io=records(a_dir,IO_PATTERN,1)
    if io:
        report['aIo']=io_window(io[0][0],now)
        report['aIoSha256']=io[0][1]
    return report


def show(result):
    def moment(at):
        return datetime.fromtimestamp(at/1000,HK).strftime('%m-%d %H:%M:%S')
    b=result['b']
    print(f"本地历史快照 · 香港时间 · B {moment(b['atMs'])} · 未连接 VPS",file=sys.stderr)
    change=result.get('bChange',{})
    if 'netRows' in change:
        rows=change['netRows']
        print(f"B 两次记录相隔 {change['elapsedMs']/1000:.1f} 秒，主机/应用留存分别变化 "
              f"{rows['host']:+d}/{rows['application']:+d} 条。",file=sys.stderr)
    a=result['a']
    if not a:
        print('未找到 A 的 v1.7.2 报告，只列 B 端证据。',file=sys.stderr)
    else:
        print(f"A {moment(a['atMs'])} · 最后三轮 {a['lastThree']} · 最近一小时 {a['hourEvents']} 个事件，"
              f"双路新入库 {a['hourDualStored']} 轮，存储保护跳采 {a['hourStorageSkips']} 轮。",file=sys.stderr)
        if 'prior' in a:
            delta=a['prior']['sincePrior']
            print(f"从上次 A 记录至本次，新增 {delta['events']} 个事件，其中 {delta['dualStored']} 轮双路新入库，"
                  f"{delta['storageSkips']} 轮存储保护跳采。",file=sys.stderr)
        gap=a.get('longestLivePairGap')
        if gap and a['gaps180']:
            where={'before_b_start':'早于本次 B 启动','within_b_window':'在本次 B 运行窗口内',
                   'unresolved':'与 B 的时间关系未确认'}[gap['relativeToB']]
            print(f"A 可见双路且 live 通过的最长间隔为 {gap['durationMs']/1000:.3f} 秒，{where}。",file=sys.stderr)
        print('两端采样时刻与计数口径不同，无法逐包核销。',file=sys.stderr)
    if 'aIo' in result:
        io=result['aIo']
        print(f"另一次 A 端观察 {moment(io['startMs'])} 至 {moment(io['endMs'])} · "
              f"I/O 达到 1% 的样本 {io['ioHigh']}/{io['samples']-io['missing']} · "
              f"存储保护跳采 {io['storageSkips']} 轮。仅限该窗口。",file=sys.stderr)
    print(json.dumps(result,separators=(',',':')))


if __name__=='__main__':
    try:
        require(len(sys.argv)==1)
        show(compare(time.time_ns()//1000000))
    except Exception:
        sys.exit('无法核对本地脱敏报告，请检查文件来源、版本、权限及时间。未连接 VPS。')
