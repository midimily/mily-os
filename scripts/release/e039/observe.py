"""Mac operator only. A bounded, read-only snapshot of the deployed E038 on B."""
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[3]
BUNDLE = ROOT/'artifacts/e038-platform'
FIELD_SHA = '4d80665be7b58698f4ca147f7373517fa5680eb2a81b3fbd69951225c9b9e52a'
RELEASE = 'e038-d7ab1f6d10314276799f3974'
BUILT = '2026-12-18T07:27:00.588Z'
PILOT_RELEASE = RELEASE
COST_RELEASE = 'e041-d28893078c0d57e2c3b3dc33'
DIAGNOSIS_RELEASE = 'e042-90577ec204895ece92b71553'
RECEIVER_RELEASE = 'e045-df40dd6ab274bb70ce35dc7b'
SCOPE = 'vite-ai/production'


def select_receiver_release():
    global BUNDLE, FIELD_SHA, RELEASE, BUILT
    BUNDLE = ROOT/'artifacts/e045-platform'
    FIELD_SHA = 'e1338c56823d5f41bb7ada910940a2434644b92353d07b23b88139dcb322f4d5'
    RELEASE = RECEIVER_RELEASE
    BUILT = '2026-12-21T03:18:04.722Z'


def select_diagnosis_release():
    global BUNDLE, FIELD_SHA, RELEASE, BUILT
    BUNDLE = ROOT/'artifacts/e042-platform'
    FIELD_SHA = '35dac103fa3196b6cb0faf44b38b2e3c210b73cce0fc96bf58989cc2f9dc57c9'
    RELEASE = DIAGNOSIS_RELEASE
    BUILT = '2026-12-19T12:57:06.794Z'


def select_cost_release():
    global BUNDLE, FIELD_SHA, RELEASE, BUILT
    BUNDLE = ROOT/'artifacts/e041-platform'
    FIELD_SHA = 'e62359d0ff83804eb46e6ae1058bf6b01f5101e90104a2761830bf3c819c7baf'
    RELEASE = COST_RELEASE
    BUILT = '2026-12-19T11:52:57.214Z'

HOST = '64.176.43.239'
DAY = 86400000
MIB = 1024**2
KNOWN = {'1.1.0':'c7703d85c8b8edf27f45dfed1a19f73b3e5096c563f5fbb3187b85d6a324281e',
         '1.2.0':'1aea9d3a0e1fb2623814b5e8a505cacac85e0d74c9c20937ff19d27cc46a9ef1'}


def require(ok):
    if not ok:
        raise ValueError('unexpected E038 evidence')


def count(n):
    require(type(n) is int and 0 <= n < 2**53)
    return n


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


# Fixed service and properties. Both snapshots must be from the same invocation.
STAMP = """python3 -I -B -c '
import json,subprocess,time
s = subprocess.check_output(["systemctl","show","mily-platform-e025.service",
    "-p","ActiveState,InvocationID,NRestarts,ActiveEnterTimestampMonotonic"],text=True)
d = dict(line.split("=",1) for line in s.splitlines())
print(json.dumps(dict(marker=d,now=time.time_ns()//1000000,mono=time.monotonic_ns()//1000000)))'
"""


def verified_operator():
    # Pin the local verifier before importing it. It authenticates both the
    # release and its operator scripts. Never accept a target or a remote action.
    path = BUNDLE/'field.py'
    require(path.resolve(strict=True)==path and hashlib.sha256(path.read_bytes()).hexdigest()==FIELD_SHA)
    spec = importlib.util.spec_from_file_location('e038_field', path)
    field = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(field)
    info, host = field.verified()
    require(host==HOST and info['releaseId']==RELEASE and info['builtAt']==BUILT)
    return field,info


def command():
    field,info = verified_operator()
    prefix = field.remote('status',info)
    end = 'exec /usr/bin/python3 -I -B ./upgrade.py status\n'
    require(prefix.endswith(end))
    prefix = prefix[:-len(end)]
    require(field.remote('trends',info)==prefix+end.replace(' status',' trends'))
    return (prefix + STAMP + '/usr/bin/python3 -I -B ./upgrade.py status\n'
            '/usr/bin/python3 -I -B ./upgrade.py trends\n' + STAMP)


def test_scope(item, now):
    data = item['resources']
    state = data['test']
    require(state in ('absent','configured','disabled','expired') and
            item['authenticatedPlan']=='not_checked' and type(item['testRoute']) is bool)
    require(state=='expired' or item['testRoute']==(state=='configured'))
    result = dict(state=state,route=item['testRoute'],authenticatedPlan='not_checked')
    if state=='absent':
        return dict(**result,next='decide_initial_test_grant')
    version = data['revision']
    known = version in KNOWN and KNOWN[version]==data['manifestSha256']
    result.update(revision=version if known else 'unrecognized',series=count(data['series']))
    if not known:
        return dict(**result,next='review_unrecognized_manifest')
    if state=='disabled':
        return dict(**result,next='review_disabled_grant')
    expires = count(data['expiresAt'])
    result.update(expiresAt=expires)
    if state=='expired' or now>=expires:
        return dict(**result,next='review_expired_grant')
    require(count(data['issuedAt'])<=now<expires)
    return dict(**result,next='probe_baseline_before_draft' if version=='1.1.0' else 'probe_four_series_before_test')


def sample_window(window):
    fields = ['samples','missingMinutes','longestGapMinutes','pressureSamples','processChanges',
              'recentHostSamples','recentApplicationSamples']
    stats = {k:count(window[k]) for k in fields}
    n = stats['samples']
    require(n+stats['missingMinutes']==window['minutes']
            and stats['longestGapMinutes']<=stats['missingMinutes']
            and all(stats[k]<=n for k in fields[3:]))
    for stream in ('Host','Application'):
        stats['unconfirmed'+stream+'Samples'] = n-stats['recent'+stream+'Samples']
    return stats


def minute_boundary(first, now, last):
    # E038 counts the minute in progress. Its internal window endpoint falls
    # between the two remote stamps. Don't guess if the command straddles :00.
    if last//60000==now//60000:
        return 'sampled'
    if first//60000!=now//60000:
        return 'uncertain'
    return 'pending' if now-last<60000 else 'unfilled'


def trends(op, now, since, gaps, first):
    state = op['state']
    require(state in ('unavailable','stale','recent') and op['capacityValidated'] is False)
    if state=='unavailable':
        gaps.append('operating_unavailable')
        return dict(state=state)
    require(op['scope']==SCOPE)
    age = now-count(op['lastSampleMs'])
    require(age>=0)
    if state!='recent' or age>120000 or op['lastSampleMs']<since:
        gaps.append('operating_stale')
    day = op['day']
    require(day['state'] in ('observed','incomplete','insufficient'))
    duration = count(day['elapsedMs'])
    result = dict(state=state,ageSeconds=age//1000,day=day['state'],minutes=duration//60000)
    # Signed E038 reports contain only minute samples. Never infer precise
    # inter-arrival times from those aggregates.
    arrivals=day.get('arrivalGaps',dict(resolution='minute_samples',host=None,application=None))
    mode=arrivals['resolution']
    require(mode in ('minute_samples','committed_arrivals','partial'))
    result['arrivalGaps']=dict(resolution=mode,host=None,application=None)
    if mode=='partial':
        gaps.append('arrival_history_partial')
    for channel in ('host','application'):
        event=arrivals[channel]
        if event is not None:
            end,span=count(event['endMs']),count(event['durationMs'])
            require(mode!='minute_samples' and 180000<=span<end<=op['lastSampleMs'])
            result['arrivalGaps'][channel]=dict(endMs=end,durationMs=span)
            gaps.append('arrival_gap_'+channel)
    if day['state']=='insufficient':
        gaps.append('day_short')
        result.update(minimumFurtherMinutes=max(0,DAY-min(duration,now-since)+59999)//60000)
    else:
        reasons = day['reasons']
        require(isinstance(reasons,list) and all(r in ('sampling_gap','process_changed','pressure_or_missing_metrics',
                'lastHost_gap','lastApplication_gap','arrival_history_partial') for r in reasons))
        result.update(maxGapMs=count(day['maxGapMs']),reasons=reasons)
        if (day['state']!='observed' or reasons or duration<DAY or now-since<DAY or
                day['maxGapMs']>90000 or count(day['samples'])<960):
            gaps.append('day_incomplete')
    windows = op['windows']
    require([w['minutes'] for w in windows]==[60,1440,10080])
    window = windows[1]
    hour,stats = sample_window(windows[0]),sample_window(window)
    n = stats['samples']
    # The latest hour is contained in the day. Never infer the time of an
    # individual gap, or treat missing minutes before startup as outages.
    for field in hour:
        require(hour[field]<=stats[field])
    boundary = minute_boundary(first,now,op['lastSampleMs'])
    if boundary in ('pending','unfilled'):
        require(hour['missingMinutes']>=1)
    result.update(window60m=hour,currentMinute=boundary)
    if (not n or stats['pressureSamples'] or stats['processChanges'] or
            min(stats['recentHostSamples'],stats['recentApplicationSamples'])!=n):
        gaps.append('day_window_anomaly')
    sizes = {}
    for key in ('memory','swap','available','free','webRss','receiver','history'):
        s = window['bytes'][key]
        if s is None:
            sizes[key] = None
            gaps.append('missing_'+key)
            continue
        require(0<count(s['samples'])<=n)
        if s['samples']!=n:
            gaps.append('partial_'+key)
        a,b,lo,hi = [count(s[k]) for k in ('first','last','min','max')]
        require(lo<=min(a,b)<=max(a,b)<=hi)
        sizes[key] = dict(min=round(lo/MIB,2),max=round(hi/MIB,2),last=round(b/MIB,2),
                          delta=round((b-a)/MIB,2) if s['samples']>1 else None)
    result.update(window24h=stats,MiB=sizes,pressureEvictions=count(op['pressureEvictions']),
                  lostHistoryGroups=count(op['lostHistoryGroups']))
    if result['lostHistoryGroups'] or result['pressureEvictions']:
        gaps.append('review_history_counters')
    return result


def journal(data, now, since, gaps):
    evidence = data['rotations']
    state = evidence['state']
    require(state in ('observed','not_observed','unknown'))
    latest = {}
    if state!='unknown':
        require((state=='observed')==(count(evidence['eventsSeen'])>0) and
                len(evidence['last'])==min(8,evidence['eventsSeen']))
        if count(evidence['withoutArchive']):
            gaps.append('review_unarchived_rotation')
        for e in evidence['last']:
            stamp, channel = count(e['at']),e['channel']
            require(stamp<=now and channel in ('host','application') and
                    e['retired']==720 and type(e['archived']) is bool)
            if stamp>=since and stamp>=latest.get(channel,{}).get('at',0):
                latest[channel]=dict(at=stamp,archived=e['archived'],retired=720)
    for channel in ('host','application'):
        if channel not in latest:
            gaps.append('rotation_missing_'+channel)
        elif not latest[channel]['archived']:
            gaps.append('rotation_discarded_'+channel)
    restore = data['restoreChecks']
    check = restore['state']
    require(check in ('observed','not_observed','unknown'))
    if check=='observed':
        event = restore['last'][-1]
        require(count(event['at'])<=now and event['result'] in ('isolated_failed','isolated_verified'))
        check = event['result']
    return dict(log=state,currentRun=latest,lastIsolatedRestoreLog=check,
                withoutArchive=None if state=='unknown' else evidence['withoutArchive'])


def production_scope(item, now):
    require(item['authenticatedProductionPlan']=='not_checked')
    data=item['pilot']
    state=data['production']
    require(state in ('absent','configured','expired','revoked'))
    result=dict(state=state,authenticatedPlan='not_checked')
    if state in ('configured','expired'):
        require(data['revision']=='1.0.0' and count(data['used'])+count(data['remaining'])==320
                and 0<count(data['issuedAt'])<=count(data['committedAt'])<=now
                and data['issuedAt']<count(data['expiresAt'])<=data['issuedAt']+30*DAY
                and (state=='configured')==(data['expiresAt']>now)
                and count(data['generation'])>0)
        received=data['lastReceivedMs']
        require(received is None or 0<count(received)<=now)
        result.update({k:data[k] for k in ('revision','issuedAt','committedAt','expiresAt','generation','used','remaining','lastReceivedMs')})
    return result


def assess(raw, local_ms):
    require(0<len(raw)<=65536)
    lines = [json.loads(line,object_pairs_hook=unique) for line in raw.splitlines() if line.strip()]
    dual=RELEASE==RECEIVER_RELEASE
    require(len(lines)==8+int(dual))
    if dual:
        pilot=production_scope(lines.pop(4),count(lines[-1]['now']))
    first,identity,page,product,access,retention,data,last = lines
    now = count(last['now'])
    elapsed = now-count(first['now'])
    marker = last['marker']
    require(abs(local_ms-now)<60000 and 0<=elapsed<=120000 and marker==first['marker'] and
            marker['ActiveState']==data['serviceState']=='active' and data['capacityValidated'] is False and
            re.fullmatch('[a-f0-9]{32}',marker['InvocationID']) and
            abs(elapsed-(count(last['mono'])-count(first['mono'])))<1000)
    since = now-last['mono']+count(int(marker['ActiveEnterTimestampMonotonic']))//1000
    built = int(datetime.fromisoformat(BUILT.replace('Z','+00:00')).timestamp()*1000)
    require(built<=since<=first['now'] and page['activeRelease']==RELEASE and
            page['builtAt']==BUILT and page['pageDigestVerified'] is True and identity['https']==200)
    if 'service' in identity:
        require(identity['releaseId']==RELEASE and identity['identityReady'] is True and
                identity['service']['InvocationID']==marker['InvocationID'])
        identity_mode = 'launch_event'
    else:
        require(identity['identityEvent']=='not_observed' and identity['identityProbe']=='expected_refusal'
                and identity['listenerOwnersVerified'] is True)
        identity_mode = 'local_probe'
    prod, store = product['production'],retention['retention']
    require(prod['scope']==store['scope']==SCOPE and store['guards'] is True)
    gaps = []
    restarts = count(int(marker['NRestarts']))
    if restarts:
        gaps.append('review_restarts')
    streams = {}
    for key in ('host','application'):
        rows = count(store[key+'Rows'])
        stamp = count(store['last'+key.capitalize()+'ReceivedMs'])
        require(rows>0 and 0<stamp<=now)
        age = now-stamp
        if age>=180000 or stamp<since:
            gaps.append('no_recent_'+key)
        streams[key]=dict(rows=rows,ageSeconds=age//1000,rowsToThreshold=max(0,3600-rows))
    disk = count(store['availableMiB'])
    if disk<1024:
        gaps.append('low_archive_space')
    operating = trends(data['operating'],now,since,gaps,first['now'])
    rotation = journal(data,now,since,gaps)
    rotation['archiveFiles'] = count(store['archiveFiles'])
    if not rotation['archiveFiles'] and any(r['archived'] for r in rotation['currentRun'].values()):
        gaps.append('archive_files_missing')
    if RELEASE in (DIAGNOSIS_RELEASE,RECEIVER_RELEASE) and now-since<DAY:
        # A retained 24 h graph can span a deployment. Only this invocation counts.
        operating['minimumFurtherMinutes']=max(operating.get('minimumFurtherMinutes',0),
                                                (DAY-(now-since)+59999)//60000)
    return dict(format=1,release=RELEASE,scope=SCOPE,observedAt=now,serviceMinutes=(now-since)//60000,
                **({'serviceStartedAtMs':since} if RELEASE in (DIAGNOSIS_RELEASE,RECEIVER_RELEASE) else {}),
                identity=identity_mode,restarts=restarts,streams=streams,availableMiB=disk,
                operating=operating,rotations=rotation,test=test_scope(access,now),gaps=gaps,
                evidence='review_needed' if gaps else 'observed',capacityValidated=False,
                productionHealth='unknown',login='not_checked',
                productionV2=None if dual and pilot['state']=='configured' else False,
                **({'pilot':pilot} if dual else {}))


def start_note(report):
    if 'serviceStartedAtMs' not in report:
        return ''
    started=report['serviceStartedAtMs']
    stamp=lambda t: datetime.fromtimestamp(t/1000,timezone.utc).isoformat(timespec='seconds')
    return f'B 按单调时钟推算启动于 {stamp(started)}，最早于 {stamp(started+DAY)} 满 24 小时。'


def describe(report):
    op = report['operating']
    running = report['serviceMinutes']
    print(f"B · {RELEASE} · 当前进程 {running//60} 小时 {running%60} 分钟 · 重启计数 {report['restarts']}",file=sys.stderr)
    if start_note(report):
        print(start_note(report),file=sys.stderr)
    for kind,name in [('host','主机'),('application','应用')]:
        stream = report['streams'][kind]
        entry = report['rotations']['currentRun'].get(kind)
        if entry:
            note = '本次运行有轮换及归档记录' if entry['archived'] else '最近轮换未归档'
        else:
            note = f"本次运行未见轮换记录，距触发门槛还差 {stream['rowsToThreshold']} 条"
        print(f"{name} · {stream['rows']} 条 · 最近入库距取证 {stream['ageSeconds']} 秒 · {note}",file=sys.stderr)
    if op.get('currentMinute')=='pending':
        print("当前分钟尚未采样，已计入无样本分钟。",file=sys.stderr)
    elif op.get('currentMinute')=='uncertain':
        print("取证跨越分钟边界，无法确定当前分钟是否已计入。",file=sys.stderr)
    for label,key in [('最近 60 分钟','window60m'),('最近 24 小时','window24h')]:
        if key in op:
            stats = op[key]
            print(f"{label} · 采样 {stats['samples']} 次 · 主机/应用未确认新鲜度 "
                  f"{stats['unconfirmedHostSamples']}/{stats['unconfirmedApplicationSamples']} 次 · "
                  f"无样本 {stats['missingMinutes']} 分钟",file=sys.stderr)
    if op.get('arrivalGaps',{}).get('resolution')=='minute_samples':
        print("当前版本仅按分钟检查新鲜度，无法排除采样之间的短暂超时。",file=sys.stderr)
    if 'minimumFurtherMinutes' in op:
        print(f"24 小时记录尚短，至少还需 {op['minimumFurtherMinutes']} 分钟。",file=sys.stderr)
    elif (op.get('day')!='observed' or any(k.startswith('arrival_') for k in report['gaps'])
          or any(k in report['gaps'] for k in ('day_incomplete','day_window_anomaly','operating_stale'))):
        print("24 小时连续性待复核，请检查 operating 和 gaps。",file=sys.stderr)
    else:
        print("最近 24 小时符合本次启动连续性规则。请另核对轮换、负载和业务状态。",file=sys.stderr)
    print("测试环境 · "+{
        'decide_initial_test_grant':'尚未登记。首次授权需另行决定。',
        'review_disabled_grant':'已停用，先复核停用原因。',
        'review_expired_grant':'已过期，先复核续期。',
        'review_unrecognized_manifest':'清单与约定不一致，暂停后续操作。',
        'probe_baseline_before_draft':'先核验 1.1.0 回执，再准备变更申请。',
        'probe_four_series_before_test':'先核验 1.2.0 回执，再决定测试发送。'
    }[report['test']['next']],file=sys.stderr)


def main(args):
    if args[:1]==['--e045']:
        select_receiver_release()
        args=args[1:]
    elif args[:1] in (['--e041'],['--e042']):
        if args[0]=='--e042':
            select_diagnosis_release()
        else:
            select_cost_release()
        args=args[1:]
    require(args in (['verify'],['collect']))
    code = command()
    if args==['verify']:
        subprocess.run(['/bin/bash','-n'],input=code.encode(),check=True)
        print('E039-B offline verified', RELEASE)
        return
    raw = fetch(code)
    report = assess(raw,time.time_ns()//1000000)
    name,payload = save(report)
    describe(report)
    print(payload)
    print('脱敏记录', name.relative_to(ROOT),file=sys.stderr)


def fetch(code):
    cmd = ['ssh','-T','-F','/dev/null','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
           '-o','ForwardX11=no','-o','NumberOfPasswordPrompts=1',
           '-o','ForwardAgent=no','-o','HostName='+HOST,'-o','ProxyCommand=none','-o','ControlPath=none',
           '-o','ConnectTimeout=12','-o','ServerAliveInterval=15','root@'+HOST,
           '/bin/bash -c '+shlex.quote(code)]
    return subprocess.check_output(cmd,input=b'',timeout=240)


def save(report):
    # Retain only the projected report. No raw SSH result, identifiers or credentials.
    out = ROOT/('.local/e045/observations' if RELEASE==RECEIVER_RELEASE else '.local/e039/observations')
    out.mkdir(parents=True,exist_ok=True,mode=0o700)
    require(out.resolve()==out and out.stat().st_uid==os.getuid() and not out.stat().st_mode & 0o077)
    name = datetime.fromtimestamp(report['observedAt']/1000,timezone.utc).strftime('%Y%m%dT%H%M%SZ.json')
    payload = json.dumps(report,ensure_ascii=False,separators=(',',':'))
    with (out/name).open('x') as file:
        file.write(payload+'\n')
    return out/name,payload


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main(sys.argv[1:])
    except Exception as error:
        sys.exit('E039-B 未取得有效证据，核对目标版本验签、服务、主机时间及 SSH 状态。'+type(error).__name__)
