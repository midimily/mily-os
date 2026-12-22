"""Mac-only attended E048 release. Keep a bounded projection, never the raw operator log."""
from pathlib import Path
import hashlib
import json
import os
import subprocess as sp
import sys
import time

ROOT=Path(__file__).resolve().parents[3]
KIT=ROOT/'artifacts/e048-platform'
RELEASE='e048-fe5c42ec7f1aa9ae3a5bf0b8'
FIELD='c2b22d5ba7ac90b429598924375efe465c2ad6d3fd1c113a435203c433ce3066'

def require(ok):
    if not ok:
        raise ValueError('unexpected receipt')

def project(items,now,release=RELEASE):
    def last(key):
        return next(x for x in reversed(items) if key in x)
    site=last('activeRelease')
    require(site['activeRelease']==release and site['pageDigestVerified'] is True)
    prod=last('production')['production']
    test=last('resources')['resources']
    pilot=last('pilot')['pilot']
    require(prod['scope']=='vite-ai/production')
    result=dict(release=release,observedAt=now,scope=prod['scope'],hostRows=prod['hostRows'],
                applicationRows=prod['applicationRows'],testRevision=test.get('revision'),testState=test['test'],
                state=pilot['production'],productionHealth='unknown')
    require(result['state'] in ('absent','revoked','expired','configured'))
    if result['state'] in ('configured','expired'):
        require(pilot['revision']=='1.0.0' and pilot['used']+pilot['remaining']==320 and
                0<pilot['issuedAt']<=pilot['committedAt']<=now+60000 and
                0<pilot['expiresAt']-pilot['issuedAt']<=30*86400000)
        result.update({k:pilot[k] for k in ('revision','generation','issuedAt','expiresAt','committedAt',
                                           'used','remaining','lastReceivedMs')})
        t=pilot['lastReceivedMs']
        result['receivedAfterRotation']=bool(type(t) is int and pilot['generation']>=2 and
                                           pilot['committedAt']<=t<min(pilot['expiresAt'],now+60000))
    return result

def run(action,*,release=RELEASE,kit=KIT,pin=FIELD,projector=project,archive_digest=None):
    require(action in ('publish','status') and sys.stdout.isatty() and sys.stdin.isatty())
    os.umask(0o077)
    require(hashlib.sha256((kit/'field.py').read_bytes()).hexdigest()==pin)
    cmd=['python3','-I','-B',str(kit/'field.py')]
    if archive_digest is None:
        sp.run(cmd+['verify'],check=True)
    else:
        receipt=sp.check_output(cmd+['verify'],text=True).split()
        require(receipt==['Verified',release[:4].upper(),'offline',release,archive_digest])
        print('签名包已核对',release,flush=True)
    folder=ROOT/'.local'/release[:4]
    folder.mkdir(exist_ok=True,mode=0o700)
    require(folder.resolve()==folder and folder.stat().st_uid==os.getuid() and not folder.stat().st_mode&0o077)
    if action=='publish':
        print('mily-os 即将备份并短暂停写，保留 vite-ai 的采集计划。只需输入 mily-os 服务器 SSH 密码。')
    else:
        print('只读核对 mily-os 版本和公众号队列最近入库。')
    print('如操作中断，先核对状态，勿重复发布。',flush=True)
    lines=[]
    with sp.Popen(cmd+[action],stdout=sp.PIPE,text=True) as proc:
        for line in proc.stdout:
            if line.startswith('{'):
                row=json.loads(line)
                lines.append(row)
                if row.get('phase') in ('stopping','recovering'):
                    print('mily-os',row['phase'],flush=True)
                if row.get('backupVerified') is True:
                    print('本次升级副本已校验。',flush=True)
        require(proc.wait()==0)
    data=projector(lines,time.time_ns()//1000000,release)
    with (folder/('status-'+str(data['observedAt'])+'.json')).open('x') as f:
        json.dump(data,f)
    print('mily-os 已核对版本和页面',release)
    print('公众号执行队列',data['state'],'· 轮换后入库','已观察到' if data.get('receivedAfterRotation') else '尚未确认')
    if release==RELEASE:
        print('浏览器刷新后可在当前账号旁修改密码。无需为此次升级更改密码。')
    return data

if __name__=='__main__':
    try:
        require(len(sys.argv)==2)
        run(sys.argv[1])
    except (Exception,KeyboardInterrupt):
        sys.exit('尚未确认。请先核对 pnpm --silent platform:e048:status，勿重复发布。')
