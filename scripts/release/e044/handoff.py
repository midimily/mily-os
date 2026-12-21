"""Offline E042/test handoff. Project only public contract fields and scoped evidence."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
sys.path.insert(0,str(HERE.parent/'e039'))
import archives
import approval
import continuous as joint
import observe as obs
import peer_kit
from observe import count, require

ALPHA=joint.WORK/'output/deploy/viteai-alpha-e042-v1'
PILOT=1848


def candidate(info,args):
    peer_kit.verify_kit(ALPHA,peer_kit.ALPHA_ZIP)
    require(hashlib.sha256((ALPHA/'viteai-approval-review-v1.3.zip').read_bytes()).hexdigest()==peer_kit.REVIEW_ZIP)
    proof=json.loads((ALPHA/'E042.json').read_bytes(),object_pairs_hook=obs.unique)
    require(proof['release']==info['releaseId']==obs.DIAGNOSIS_RELEASE and proof['archiveSHA256']==info['sha256']
            and proof['synthetic'] is True and proof['accelerated'] is True and proof['network'] is False
            and proof['productionVerified'] is False and info['environment']=='test')
    plan=json.loads(subprocess.check_output(['node',HERE/'candidate.mjs',ALPHA/'manifest.json',info['plan'],*args]))
    test=proof['test']
    require(plan['base']==info['manifest']==obs.KNOWN['1.1.0']
            and plan['target']==proof['manifestSHA256']==obs.KNOWN['1.2.0']
            and test['counts']==plan['counts'] and test['trendCountsMatched'] is True
            and test['utcPoints']==dict(limit=2000,used=plan['dailyPoints'],remaining=plan['remainingPoints']))
    return plan


def isolated_comparison(data):
    """Recount only the E039-G lab runs. These records have no production sequence."""
    require(data['scope']=='E039-G isolated-only' and data['productionDecision']=='hold'
            and len(data['runs'])==2 and data['review']==['wall_clock_review'])
    requests=errors=gets=timeouts=failed=queued=0
    comparison=[]
    for reverse,run in zip((False,True),data['runs']):
        minutes=run['minutes']
        require(run['scope']=='isolated-only' and run['productionDecision']=='hold'
                and run['reverse'] is reverse and len(minutes)==6)
        for index,m in enumerate(minutes):
            require(m['no']==index+1 and m['seconds']==60 and m['on'] is (reverse if index<3 else not reverse))
            requests+=count(m['requests'])
            errors+=count(m['errors'])
            pool=m['product']
            gets+=count(pool['gets'])
            timeouts+=count(pool['timeouts'])
            failed+=count(pool['failed'])
            queued+=count(pool['enqueued'])
        off,on=(minutes[3:],minutes[:3]) if reverse else (minutes[:3],minutes[3:])
        slow=0
        deltas=[]
        error_rise=False
        for q,a,b in zip((0,3,10),off,on):
            n,m=a['requests'],b['requests']
            require(a['queue']==b['queue']==q and min(n,m)>=20 and 4*abs(n-m)<=n)
            delta=b['p95ms']-a['p95ms']
            deltas.append(round(delta,3))
            slow+=delta>5 and delta*100>5*a['p95ms']
            error_rise |= 1000*(b['errors']*n-a['errors']*m)>=n*m
        comparison.append(dict(reverse=reverse,p95DeltaMs=deltas,slowPairs=slow,
                               threeSlowPairs=slow==3,errorRateAlert=error_rise))
    totals=dict(requests=requests,http5xx=errors,acquisitions=gets,timeouts=timeouts,failedAcquisitions=failed)
    require(all(data[key]==value for key,value in totals.items()))
    return dict(scope='isolated-only',**totals,enqueued=queued,runs=comparison,clockReview=True,
                productionEvidence=False)


def snapshot(report,now,pilot_ms):
    # The B status is an observation at one instant, never an authenticated plan.
    issues=joint.e041_issues(report,now,pilot_ms,obs.DIAGNOSIS_RELEASE)
    test=report['test']
    state=test['state']
    version=test.get('revision')
    require(state in ('absent','configured','disabled','expired') and type(test['route']) is bool
            and test['authenticatedPlan']=='not_checked' and (state=='expired' or test['route']==(state=='configured'))
            and (version is None if state=='absent' else version in (*obs.KNOWN,'unrecognized')))
    at=report['observedAt']
    minutes=count(report['serviceMinutes'])
    start=report.get('serviceStartedAtMs')
    operating=report['operating']
    day=operating.get('day','unavailable')
    require(day in ('observed','insufficient','incomplete','unavailable'))
    result=dict(observedAt=at,release=report['release'],serviceMinutes=minutes,restarts=count(report['restarts']),
                serviceStartedAtMs=start,day=day,issues=issues,archiveFiles=count(report['rotations']['archiveFiles']),
                streams={},test=dict(state=state,revision=version,route=test['route'],authenticatedPlan='not_checked'))
    if start is None:
        result['startRangeMs']=[at-(minutes+1)*60000+1,at-minutes*60000]
    if 'maxGapMs' in operating:
        result['maxSampleGapMs']=count(operating['maxGapMs'])
    if 'window24h' in operating:
        result['processChanges24h']=count(operating['window24h']['processChanges'])
    if state=='absent':
        result['test']['next']='await_owner_initial_grant'
    elif state=='configured' and version in obs.KNOWN and count(test['expiresAt'])>now:
        result['test']['next']='probe_active_before' if version=='1.1.0' else 'probe_active_after'
    else:
        result['test']['next']='review_existing_grant'
    for name in ('host','application'):
        stream=report['streams'][name]
        rotation=report['rotations']['currentRun'].get(name)
        result['streams'][name]=dict(rows=count(stream['rows']),rowsToThreshold=count(stream['rowsToThreshold']),
            lastRotationMs=count(rotation['at']) if rotation else None,
            archivedRows=720 if rotation and name+'_rotation' not in issues else None)
    return result


def local_evidence(peer,pilot):
    now=joint.now_ms()
    latest=max((joint.LOCAL/'observations').glob('*.json'))
    report=peer.read(latest)
    require(latest.name==datetime.fromtimestamp(report['observedAt']/1000,timezone.utc).strftime('%Y%m%dT%H%M%SZ.json'))
    b=snapshot(report,now,pilot['receiptMs'])
    a,paired=joint.read_pair(peer,PILOT)
    if not a:
        return b,None
    # Retain both timestamps. Never fill the pair with the latest standalone B read.
    blocked=joint.e041_issues(paired,now,pilot['receiptMs'],obs.DIAGNOSIS_RELEASE)
    decision=joint.assess_a(peer,pilot,a,paired,blocked,now)
    fields=('observer','aObservedMs','bObservedMs','pilotSequence','currentApplicationSequence','bApplicationSequence',
            'state','active','traffic','impact','recent','issues','comparisonGaps','performanceProven',
            'receiptWindow','minutes')
    summary={k:decision[k] for k in fields}
    # A later review can expire. Preserve the timing assessment at acquisition
    # separately, without ever substituting it for current eligibility.
    summary['joinAtObservation']=joint.join_issues(paired.get('approvalSeries'),a,
                                                  max(paired['observedAt'],decision['aObservedMs']),PILOT)
    summary['pool']={k:decision['pool'][k] for k in ('read','pressure','incomplete','review','wait')}
    return b,summary


def archive_snapshot():
    paths=sorted((obs.ROOT/'.local/e044/archives').glob('*.json'))
    if not paths:
        return None
    saved=json.loads(peer_kit.private_file(paths[-1]),object_pairs_hook=obs.unique)
    check=archives.evidence(saved)
    require(paths[-1].stem==str(check['observedAt']) and check['observedAt'] <= joint.now_ms()+5000)
    return check


def main(args):
    require(len(args)<=1)
    obs.select_diagnosis_release()
    joint.select_v13()
    _,info=obs.verified_operator()
    if args==['--rehearse']:
        candidate(info,[])
        subprocess.run(['node',HERE/'rehearse.mjs',ALPHA/'manifest.json'],check=True)
        return
    peer=joint.verified_peer()
    pilot,receipt,queue=peer.receipt(joint.WORK,joint.LOCAL,PILOT)
    require(approval.compare(pilot,receipt)==queue=='ok')
    plan=candidate(info,args)
    # candidate() authenticates the outer ZIP and its exact nested archive first.
    with ZipFile(ALPHA/'viteai-e039g-performance-report.zip') as archive:
        path='monitoring/assessment/E039G.json'
        require(0<archive.getinfo(path).file_size<65536)
        lab=isolated_comparison(json.loads(archive.read(path),object_pairs_hook=obs.unique))
    b,pair=local_evidence(peer,pilot)
    result=dict(format='mily.e044.review.v1',offline=True,reviewKit=joint.VERSION,alphaZip=peer_kit.ALPHA_ZIP,
                reviewZip=peer_kit.REVIEW_ZIP,contract=plan,bObservation=b,jointReview=pair,isolatedPerformance=lab,
                archiveCheck=archive_snapshot(),
                requiredReceipts=['1.1.0 active-before','1.2.0 active-after'],activated=False,reported=False,
                productionV2=False,productionHealth='unknown',performanceProven=False)
    raw=(json.dumps(result,ensure_ascii=False,indent=2)+'\n').encode()
    digest=hashlib.sha256(raw).hexdigest()
    folder=obs.ROOT/'artifacts/e044-handoff'
    require(folder.resolve()==folder)
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(folder.stat().st_uid==os.getuid() and not folder.stat().st_mode & 0o077)
    path=folder/f'mily-os-vite-ai-e042-{digest[:12]}.json'
    try:
        with path.open('xb') as file:
            file.write(raw)
    except FileExistsError:
        require(peer_kit.private_file(path)==raw)
    print(json.dumps(dict(file=str(path),sha256=digest,contract=plan,bIssues=b['issues'],test=b['test'],
                          archiveCheck=result['archiveCheck'],jointReview=pair,offline=True,activated=False,reported=False,productionV2=False)))


if __name__=='__main__':
    os.umask(0o077)
    try:
        main(sys.argv[1:])
    except Exception as exc:
        sys.exit('未生成交接记录。请检查签名包、E042 观察记录、同轮索引或申请文件。'+type(exc).__name__)
