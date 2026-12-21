"""Maintainer on the original Mac. One B observation plus one authenticated test GET."""
from contextlib import redirect_stdout
from datetime import datetime, timezone
from io import StringIO
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'e044'))
sys.path.insert(0,str(HERE.parent/'e043'))
import archives
import cold
import exchange
from accept import save
from archives import observe as obs, require, count

# Reviewed E044 test change only. Do not select a different credential on a mismatch.
PLAN='ba52c66a3c2688762d0ee9f574215661a3bbb9c97d2eae4910a8f66353ab4e6e'


def command(field,info):
    require(obs.RELEASE==obs.RECEIVER_RELEASE and info['releaseId']==obs.RELEASE)
    return (archives.command()+
            '/usr/bin/systemctl show mily-e031-rotate.timer --property=ActiveState --value\n'+
            cold.list_command(field,info)+'\n')


def collect(raw,now):
    require(0<len(raw)<=73728)
    lines=[line for line in raw.splitlines() if line.strip()]
    require(len(lines)==12)
    b,paired=archives.assess_pair(b'\n'.join(lines[:10]),now)
    timer=lines[10].decode('ascii')
    require(timer in ('active','inactive','failed','activating','deactivating'))
    snapshots=json.loads(lines[11],object_pairs_hook=obs.unique)
    require(type(snapshots) is list and len(snapshots)<=5)
    dates=[]
    for item in snapshots:
        require(set(item)=={'backupAtMs','transaction'} and re.fullmatch(cold.TX,item['transaction']))
        stamp=count(item['backupAtMs'])
        require(0<stamp<=now+60000)
        dates.append(datetime.fromtimestamp(stamp/1000,timezone.utc).isoformat(timespec='seconds'))
    grant=json.loads(lines[5],object_pairs_hook=obs.unique)['resources']
    return b,paired,grant,timer,dates


def check_test(field,info,grant,b,now):
    test=b['test']
    if not (b['release']==info['releaseId']==obs.RECEIVER_RELEASE and b['scope']==obs.SCOPE
            and b['pilot']['state']=='absent' and b['productionV2'] is False
            and test['state']=='configured' and test['route'] is True and test['series']==4
            and grant.get('planRevision')==PLAN and grant.get('revision')==test['revision']=='1.2.0'
            and grant['manifestSha256']==obs.KNOWN['1.2.0'] and now<test['expiresAt']==grant['expiresAt']):
        return 'not_checked'
    try:
        receipt=exchange.match_receipt(field.owner_home(),grant,PLAN,now)
    except (Exception,SystemExit):
        return 'receipt_unconfirmed'
    try:
        # Never persist or print the private locator, active plan or raw operator result.
        with StringIO() as output, redirect_stdout(output):
            field.probe(info,receipt)
            active=exchange.active.project(output.getvalue(),receipt,'1.2.0')
            require(active['plan_revision']==PLAN)
        return 'verified'
    except (Exception,SystemExit):
        return 'probe_unconfirmed'


def summary(b,paired,timer,dates,test):
    channels={}
    issues=[]
    for name in ('host','application'):
        channel=paired['channels'][name]
        event=paired['currentRun'].get(name,{})
        seen=(paired['signedToolLog']=='observed' and event.get('archived') is True
              and event['retired']==720 and channel['matchesFloor'] and channel['files']>0
              and b['serviceStartedAtMs']<=channel['latestFileMs']<=b['observedAt'])
        channels[name]=dict(**b['streams'][name],currentRunRotation=seen,files=channel['files'],
                            verifiedRows=channel['verifiedRows'],matchesFloor=channel['matchesFloor'])
        if not seen:
            issues.append(name+'_rotation')
        if 'no_recent_'+name in b['gaps']:
            issues.append(name+'_not_recent')
    if timer!='active' or paired['journal']['discarded']:
        issues.append('check_retention')
    if test!='verified':
        issues.append('check_test')
    if not dates:
        issues.append('no_backup_candidate')
    if b['pilot']['state']!='absent':
        issues.append('review_existing_production')
    return dict(release=b['release'],scope=b['scope'],observedAt=b['observedAt'],minutes=b['serviceMinutes'],
                retentionTimer=timer,streams=channels,backupCandidatesUtc=dates,restoreVerified=False,
                testScope='vite-ai/test',testRevision=b['test'].get('revision'),testReadback=test,
                reported=False,productionPlan=b['pilot']['state'],issues=issues,
                longRunGaps=b['gaps'],sourcePerformance='not_checked',grantIssued=False,decision='hold')


def main(args):
    require(args in (['verify'],['check']))
    obs.select_receiver_release()
    field,info=obs.verified_operator()
    script=command(field,info)
    subprocess.run(['/bin/bash','--noprofile','--norc','-n'],input=script,text=True,
                   env={'PATH':'/usr/bin:/bin'},check=True,timeout=5)
    if args==['verify']:
        print('离线验证原 E045-B 签名包及只读命令语法通过。未访问 VPS、读取测试令牌或签发。')
        return 0
    require(sys.stdin.isatty())
    print('只读核对 B 归档、定时器和备份目录，再用本机匹配的 test 身份读取计划一次。无需登录 A。',flush=True)
    raw=obs.fetch(script)
    now=time.time_ns()//1000000
    b,paired,grant,timer,dates=collect(raw,now)
    stored,_=archives.save_pair(b,paired)
    print('B 同轮记录',stored.relative_to(obs.ROOT),flush=True)
    test=check_test(field,info,grant,b,now)
    result=summary(b,paired,timer,dates,test)
    path=save(result,obs.ROOT/'.local/e045/joint')
    print('脱敏核对记录',path.relative_to(obs.ROOT))
    print(json.dumps(result,ensure_ascii=False))
    print('候选副本时间为 UTC。未封存或恢复，未改生产。仅核对本轮，常驻准入仍需单独评审。')
    return 2 if result['issues'] else 0


if __name__=='__main__':
    os.umask(0o077)
    try:
        sys.exit(main(sys.argv[1:]))
    except subprocess.TimeoutExpired:
        sys.exit('只读核对超时。SSH 等待输入也计时，请直接重试 joint check，无需重新发布。')
    except Exception as exc:
        sys.exit('未取得完整核对结果。请保留原授权和备份，核对版本与连接。'+type(exc).__name__)
