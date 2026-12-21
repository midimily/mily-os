"""Mac maintainer. Two bounded reads of B only. No changes or credentials."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'e044'))
import archives
from archives import observe as obs, require, count


def command():
    # One SSH authentication. Read the trend database and archives only once.
    full = obs.command()
    tail = '/usr/bin/python3 -I -B ./upgrade.py trends\n'+obs.STAMP
    require(full.endswith(tail))
    return full[:-len(tail)] + obs.STAMP + '/usr/bin/sleep 70\n' + archives.command()


def assess(raw, now):
    require(obs.RELEASE==obs.RECEIVER_RELEASE and 0<len(raw)<=135168)
    lines = [x for x in raw.splitlines() if x.strip()]
    require(len(lines)==18)
    def at(i):
        return json.loads(lines[i],object_pairs_hook=obs.unique)
    start, end = at(7),at(-1)
    elapsed = count(end['mono'])-count(start['mono'])
    require(at(0)['marker']==start['marker']==at(8)['marker']==end['marker'] and
            70000<=elapsed<180000 and abs(end['now']-start['now']-elapsed)<1000)
    last, paired = archives.assess_pair(b'\n'.join(lines[8:]),now)
    # Both received times use B's clock. The Mac only bounds the clock skew in obs.assess.
    now = last['observedAt']
    require(last['serviceStartedAtMs']<=count(at(0)['now'])<=start['now'] and
            at(2)['activeRelease']==obs.RELEASE and at(2)['builtAt']==obs.BUILT and at(2)['pageDigestVerified'] is True and
            at(1)['https']==200 and at(3)['production']['scope']==obs.SCOPE)
    identity=at(1)
    if 'service' in identity:
        require(identity['releaseId']==obs.RELEASE and identity['identityReady'] is True and
                identity['service']['InvocationID']==start['marker']['InvocationID'])
    else:
        require(identity['identityEvent']=='not_observed' and identity['identityProbe']=='expected_refusal'
                and identity['listenerOwnersVerified'] is True)
    before = at(6)['retention']
    require(before['scope']==obs.SCOPE and before['guards'] is True)
    require(obs.test_scope(at(5),start['now'])==last['test'] and
            at(5)['resources'].get('planRevision')==at(13)['resources'].get('planRevision'))
    obs.production_scope(at(4),start['now'])
    one,two = at(4)['pilot'],at(12)['pilot']
    for key in ('production','revision','issuedAt','committedAt','generation','expiresAt','planRevision'):
        require(one.get(key)==two.get(key))
    advanced = {}
    issues = []
    for kind in ('host','application'):
        field = 'last'+kind.capitalize()+'ReceivedMs'
        a,b = (count(at(i)['retention'][field]) for i in (6,14))
        require(0<a<=start['now'])
        advanced[kind] = a<b and b>=last['serviceStartedAtMs'] and 0<=now-b<180000
        if not advanced[kind]:
            issues.append(kind+'_not_advancing')
    test = last['test']
    if not (test['state']=='configured' and test.get('revision')=='1.2.0' and test['route']
            and test.get('series')==4 and test.get('expiresAt',0)>now):
        issues.append('review_test')
    if last['restarts']:
        issues.append('review_restarts')
    if min(count(before['availableMiB']),last['availableMiB'])<1024:
        issues.append('low_archive_space')
    op = last['operating']
    hour = op.get('window60m',{})
    if (op['state']!='recent' or not hour.get('samples') or hour.get('pressureSamples')!=0 or
            op.get('pressureEvictions')!=0 or op.get('lostHistoryGroups')!=0 or
            any(k in last['gaps'] for k in ('operating_stale','missing_memory','missing_free','missing_available'))):
        issues.append('review_resources')
    if (paired['journal']['discarded'] or any(not c['files'] or not c['matchesFloor']
            for c in paired['channels'].values()) or 'archive_files_missing' in last['gaps']):
        issues.append('review_archives')
    pilot = last['pilot']
    state = pilot['state']
    evidence = 'disabled'
    if state=='configured':
        received = pilot['lastReceivedMs']
        if received is None:
            evidence='no_batch'
        elif not (count(two['committedAt'])<=received<=now and now-received<900000):
            evidence='prior_or_stale'
        elif received//obs.DAY==now//obs.DAY and pilot['used']==0:
            evidence='quota_mismatch'
        else:
            evidence='recent_receipt'
        if evidence!='recent_receipt':
            issues.append('review_first_point')
    elif state!='absent':
        evidence=state
        issues.append('review_authorization')
    summary=dict(release=last['release'],scope=last['scope'],observedAt=last['observedAt'],
        intervalSeconds=elapsed//1000,v1Advanced=advanced,windowIssues=issues,
        testRevision=test.get('revision'),productionPlan=state,productionReceipt=evidence,
        expiresAt=pilot.get('expiresAt'),generation=pilot.get('generation'),
        used=pilot.get('used'),remaining=pilot.get('remaining'),lastReceivedMs=pilot.get('lastReceivedMs'),
        day=op.get('day','unavailable'),longRunGaps=last['gaps'],productionHealth='unknown',
        decision='hold',grantIssued=False,sessionLogin='not_checked',sourcePerformance='not_checked')
    return summary,last,paired


def main(args):
    require(args in (['check'],['verify']))
    obs.select_receiver_release()
    script=command()
    subprocess.run(['/bin/bash','--noprofile','--norc','-n'],input=script,text=True,
                   env={'PATH':'/usr/bin:/bin'},check=True,timeout=5)
    if args==['verify']:
        print('E045-B 只读核对脚本语法和签名包已核对。未连接 VPS。')
        return 0
    print('只读检查 B，间隔 70 秒核对两次入库。无需连接 A。',flush=True)
    raw=obs.fetch(script)
    summary,last,paired=assess(raw,time.time_ns()//1000000)
    stored,_=archives.save_pair(last,paired)
    print('观察记录',stored.relative_to(obs.ROOT))
    print(json.dumps(summary,ensure_ascii=False))
    if summary['windowIssues']:
        print('短时核对有待查项，请保留现场。不要重装、重复授权或提高采集频率。')
        return 2
    print('B 端 v1 双路有新增入库。测试授权状态已读，实际登录、授权读回、业务来源和全天运行独立核对。')
    if summary['productionReceipt']=='recent_receipt':
        print('发现近期入库，请对照 A 回执与网页采样时间。旧样本补传也可能产生新入库。')
    else:
        print('生产 v2 仍关闭。此结果仅用于升级核对，未批准生产采集。')
    return 0


if __name__=='__main__':
    os.umask(0o077)
    try:
        sys.exit(main(sys.argv[1:]))
    except subprocess.TimeoutExpired:
        sys.exit('只读核对超时。SSH 登录、输入密码和两次检查间的 70 秒均计入总时限。仅重试 window check，无需重新发布。')
    except Exception as exc:
        sys.exit('E045-B 短时核对未完成。请检查版本、时钟和进程状态。'+type(exc).__name__)
