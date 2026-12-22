"""Maintainer terminal only. Combine the existing fixed mily-os read with optional isolated verification."""
from contextlib import redirect_stdout
from datetime import datetime, timezone
from io import StringIO
from pathlib import Path
import json
import os
import sys
import time

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'e045'))
sys.path.insert(0,str(HERE.parent/'e046'))
import joint
import recovery
from joint import obs, require, cold

ORIGINAL=obs.RECEIVER_RELEASE
DASHBOARD='e050-c6ef1ebff0667346cead9d03'
SCHEDULE='e049-8991974bfd505950d7657794'
ACCOUNT='e048-fe5c42ec7f1aa9ae3a5bf0b8'
CANDIDATE='e047-08cae2ee82922ed28e1018b5'


def select(release):
    # Bind the old parser to exactly one signed edition in this short-lived process.
    require(release in (ORIGINAL,CANDIDATE,ACCOUNT,SCHEDULE,DASHBOARD) and obs is cold.obs)
    obs.RECEIVER_RELEASE=release
    if release==ORIGINAL:
        obs.select_receiver_release()
    elif release==DASHBOARD:
        obs.RELEASE=release
        obs.BUNDLE=obs.ROOT/'artifacts/e050-platform'
        obs.BUILT='2026-12-22T09:02:52.832Z'
        obs.FIELD_SHA='6cdcad083013f005cda2f513df4c575338fb2f64be960bc3e7a6d9e359f7f93b'
    elif release==SCHEDULE:
        obs.RELEASE=release
        obs.BUNDLE=obs.ROOT/'artifacts/e049-platform'
        obs.BUILT='2026-12-22T02:55:00.183Z'
        obs.FIELD_SHA='7d84ed60d2e58d1e961035e93c01ed4f70e1cf5f6063569f28c5d2e3cd8d366e'
    elif release==ACCOUNT:
        obs.RELEASE=release
        obs.BUNDLE=obs.ROOT/'artifacts/e048-platform'
        obs.BUILT='2026-12-22T01:45:21.493Z'
        obs.FIELD_SHA='c2b22d5ba7ac90b429598924375efe465c2ad6d3fd1c113a435203c433ce3066'
    else:
        obs.RELEASE=release
        obs.BUNDLE=obs.ROOT/'artifacts/e047-platform'
        obs.BUILT='2026-12-21T08:26:11.900Z'
        obs.FIELD_SHA='094f37a36d47570f65b0fdfda55d5032e38d5c021adc04f663158b70825a0d82'
    return obs.verified_operator()


def read_request():
    original=joint.command(*select(ORIGINAL))
    if not os.path.lexists(obs.ROOT/'artifacts/e047-platform'):
        return original
    candidate=joint.command(*select(CANDIDATE))
    # Route once. The selected signed helper still verifies the actual service,
    # page, identity, mount and invocation on both sides of the observation.
    def route(release,code,fallback):
        return ("set -eu\nif /usr/bin/grep -Fxq 'BindReadOnlyPaths=/opt/mily-os/"+release+
                "/app:/opt/mily-os/e025/app' /etc/systemd/system/mily-platform-e025.service.d/30-mily-overview.conf\n"
                "then\n"+code+"\nelse\n"+fallback+"\nfi\n")
    template=route(CANDIDATE,candidate,original)
    if os.path.lexists(obs.ROOT/'artifacts/e048-platform'):
        template=route(ACCOUNT,joint.command(*select(ACCOUNT)),template)
    if os.path.lexists(obs.ROOT/'artifacts/e049-platform'):
        template=route(SCHEDULE,joint.command(*select(SCHEDULE)),template)
    if os.path.lexists(obs.ROOT/'artifacts/e050-platform'):
        template=route(DASHBOARD,joint.command(*select(DASHBOARD)),template)
    return template


def normalize(raw):
    require(0<len(raw)<=73728)
    lines=[line for line in raw.splitlines() if line.strip()]
    require(len(lines) in (12,13))
    edition=json.loads(lines[2],object_pairs_hook=obs.unique)['activeRelease']
    if edition==DASHBOARD:
        # Only E050 has this additional row. Do not give the baseline parser
        # robot data as evidence of a WeChat queue receipt.
        require(len(lines)==13)
        extra=json.loads(lines.pop(4),object_pairs_hook=obs.unique)
        require(set(extra)=={'robot'} and set(extra['robot'])==
                {'state','generation','issuedAt','expiresAt','lastReceivedMs'})
        robot=extra['robot']
        require(robot['state'] in ('absent','revoked','expired','configured') and
                all(v is None or type(v) is int and v>=0 for k,v in robot.items() if k!='state'))
        raw=b'\n'.join(lines)
    require(len(lines)==12)
    return raw,edition


def read():
    raw,edition=normalize(obs.fetch(read_request()))
    operator,info=select(edition)
    return raw,operator,info


def save_pair(b,archive,folder):
    if b['release']==ORIGINAL:
        joint.archives.save_pair(b,archive)
        return
    stamp=b['observedAt']
    require(b['release']==archive['release'] and b['release'] in (CANDIDATE,ACCOUNT,SCHEDULE,DASHBOARD) and stamp==archive['observedAt']
            and b['serviceStartedAtMs']==archive['serviceStartedAtMs'])
    iso=datetime.fromtimestamp(stamp/1000,timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    for label,name,data in [('archives',str(stamp),archive),('observations',iso,b)]:
        cold.private_dir(folder/label)
        with (folder/label/(name+'.json')).open('x') as out:
            json.dump(data,out,separators=(',',':'))


def verify_copy(selected,folder,after_window=False):
    tx,stamp,sealed=selected
    cold.PINS=folder
    if not sealed:
        print('正在封存，请勿重复创建。',flush=True)
        with redirect_stdout(StringIO()):
            cold.main(['seal',tx])
    witness=cold.recall(folder,tx)
    require(witness['backupAtMs']==stamp)
    print('正在复核隔离副本、归档和费用账本。',flush=True)
    with redirect_stdout(StringIO()) as capture:
        cold.main(['verify',tx])
    result=cold.decode(capture.getvalue().splitlines()[-1].encode())
    require(result['witness']==witness and result['isolated'] is True and result['cutover'] is False
            and result['ledger']=='matched_at_check')
    expected=cold.DATABASES+['resources/platform.sqlite']
    if after_window:
        expected.append('resources-production/platform.sqlite')
    return 0 if (witness['databases']==expected
                 and witness['archives']>=2 and witness['pending'] is False) else 2


def confirm(rows,start,folder,ask=input):
    # Time proximity is a suggestion, never proof of the upgrade transaction.
    matches=[r for r in rows if 0<=start-r[2]<=60000]
    if len(matches)!=1:
        print('启动前一分钟内没有唯一候选，未选择副本。请对照原切换记录。')
        return None
    tx,label,stamp=matches[0]
    sealed=os.path.lexists(folder/(tx+'.json'))
    print('mily-os 本轮启动',datetime.fromtimestamp(start/1000,recovery.ZONE).isoformat(timespec='milliseconds'))
    print('候选副本  ',label,'· 早于启动',start-stamp,'毫秒')
    print('仅按时间定位。须与首次升级的备份记录相符。不确定请回车，其他副本保持不变。')
    if sealed:
        require(cold.recall(folder,tx)['backupAtMs']==stamp)
        challenge='VERIFY'
        print('已有本机封存摘要，只做隔离复核。')
    else:
        challenge='SEAL-VERIFY'
        print('首次封存会在 mily-os 写入独立费用快照，保留本机摘要，然后隔离复核。不会切换服务。')
    if ask('确认来源和操作权限后输入 '+challenge+' > ')!=challenge:
        return None
    return tx,stamp,sealed


def main(action):
    require(action in ('refresh','backup') and sys.stdin.isatty() and sys.stdout.isatty())
    print('读取 mily-os 当前实例、两路入库、归档与备份目录，读回测试计划。无需登录 vite-ai。',flush=True)
    raw,operator,info=read()
    now=time.time_ns()//1000000
    b,archive,grant,timer,dates=joint.collect(raw,now)
    rows=recovery.candidates([line for line in raw.splitlines() if line.strip()][-1],now)
    base=obs.ROOT/'.local'/b['release'][:4]
    save_pair(b,archive,base)
    test=joint.check_test(operator,info,grant,b,now)
    summary=joint.summary(b,archive,timer,dates,test)
    joint.save(summary,base/'joint')
    if action=='refresh':
        return 0
    pilot=b['pilot']
    after=(pilot['state']=='expired' and pilot['generation']==1 and pilot['revision']=='1.0.0'
           and pilot['expiresAt']-pilot['issuedAt']==1800000 and pilot['expiresAt']<=b['observedAt']
           and type(pilot['lastReceivedMs']) is int
           and pilot['committedAt']<=pilot['lastReceivedMs']<pilot['expiresAt'])
    require(b['release']==obs.RECEIVER_RELEASE and b['scope']==obs.SCOPE and b['restarts']==0
            and (pilot['state']=='absent' or after) and b['productionV2'] is False)
    if after:
        rows=[row for row in rows if row[2]>=pilot['expiresAt']]
        print('仅复核试运行到期后已创建且含生产库的副本，未创建在线备份。')
    folder=base/'cold'
    cold.private_dir(folder)
    selected=confirm(rows,b['serviceStartedAtMs'],folder,input)
    if not selected:
        print('已记录本轮 mily-os 状态，没有执行封存或恢复。')
        return 2
    return verify_copy(selected,folder,after)


if __name__=='__main__':
    os.umask(0o077)
    try:
        require(len(sys.argv)==2)
        status=main(sys.argv[1])
    except (Exception,SystemExit,KeyboardInterrupt):
        print('核对中止。未自动重试。若已开始封存，先核实 mily-os 副本和本机回执。',file=sys.stderr)
        status=1
    sys.exit(status)
