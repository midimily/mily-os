"""Mac only. Preserve the first external E042 witness. No live swap, restore or automatic backup."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shlex
import stat
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from accept import HOME, LIMIT, decode, obs, private_dir, require

PINS = HOME/'cold'
DATABASES = ['identity.sqlite','monitoring.sqlite','receiver.sqlite','trends.sqlite']
TX = '[0-9a-f]{32}'
PIN = '[0-9a-f]{64}'


def catalog(base):
    # Metadata only. Do not open saved database, manifest or key content.
    import os, re, stat
    result = []
    uid = os.getuid()
    def owned(p, directory):
        s = p.lstat()
        return (p.resolve(strict=True) == p and s.st_uid == uid and not s.st_mode & 0o077 and
                (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink == 1))
    if not owned(base, True):
        raise ValueError()
    for job in base.iterdir():
        if not re.fullmatch('e029-[a-f0-9]{32}',job.name) or not owned(job,True):
            continue
        try:
            if all(owned(job/name,folder) for name,folder in
                   [('before.json',False),('archives.json',False),('previous',True),('archives',True)]):
                result.append(dict(transaction=job.name[5:], backupAtMs=(job/'before.json').stat().st_mtime_ns//1000000))
        except FileNotFoundError:
            continue
    return sorted(result, key=lambda row: row['backupAtMs'], reverse=True)[:5]


def list_command(field, info):
    import inspect
    code = field.remote('status',info)
    end = 'exec /usr/bin/python3 -I -B ./upgrade.py status\n'
    require(code.endswith(end))
    reader = ('import json,os,pwd\nfrom pathlib import Path\n' + inspect.getsource(catalog)
              + 'if os.getuid()==0 or os.getuid()!=pwd.getpwnam("mily-platform").pw_uid: raise ValueError()\n'
                'print(json.dumps(catalog(Path("/srv/mily-platform-e025"))))')
    return code[:-len(end)] + shlex.join(['runuser','-u','mily-platform','--','/usr/bin/python3','-I','-B','-c',reader])


def project(raw, action, tx, now, expected=None):
    require(len(raw)<=8192 and re.fullmatch(TX, tx) and
            ((action=='cold-seal' and expected is None) or (action=='cold-check' and re.fullmatch(PIN,expected))))
    event = decode(raw)
    data, costs = event['platform'],event['costs']
    require(event['cold']==action and event['cutover'] is False and event['rpo']==event['rto']=='not_verified')
    allowed=[DATABASES,DATABASES+['resources/platform.sqlite']]
    if obs.RELEASE==obs.RECEIVER_RELEASE:
        allowed+= [dbs+['resources-production/platform.sqlite'] for dbs in allowed]
    require(data['transaction']==tx and data['isolated'] is data['restoreVerified'] is True
            and data['started'] is data['dataRestored'] is False
            and data['credentials']=='sessions_tickets_and_collectors_disabled'
            and re.fullmatch(PIN,data['inventory']) and obs.count(data['archivesVerified'])<=20
            and data['verifiedDatabases'] in allowed)
    require(re.fullmatch(PIN,costs['pin']) and (expected is None or expected==costs['pin'])
            and costs['ledger']=='matched_at_check' and costs['limitNanoUsd']==LIMIT
            and costs['latestOffsite']=='not_checked' and costs['promoted'] is costs['outbound'] is False
            and type(costs['pending']) is bool)
    backup = obs.count(data['backupAtMs'])
    age = obs.count(event['backupAgeSeconds'])
    require(backup>0 and abs(now-backup-age*1000)<60000)
    positions = {}
    for stream in ('host','application'):
        row = data['lastReceived'][stream]
        require(row is not None and 0<obs.count(row['receivedAt'])<=backup)
        positions[stream] = dict(sequence=obs.count(row['sequence']),receivedAt=row['receivedAt'])
    witness = dict(format=1, release=obs.RELEASE, transaction=tx, scope=obs.SCOPE, backupAtMs=backup,
                   inventory=data['inventory'], pin=costs['pin'], databases=data['verifiedDatabases'],
                   archives=data['archivesVerified'], lastReceived=positions, pending=costs['pending'])
    return dict(witness=witness, observedAt=now, isolated=True, ledger='matched_at_check',
                backupAgeSeconds=age, checkDurationMs=obs.count(event['elapsedMs']),
                cutover=False, offsite='not_checked', rpo='not_verified', rto='not_verified')


def keep(folder, witness):
    private_dir(folder)
    tx = witness['transaction']
    require(re.fullmatch(TX, tx))
    # Link a complete, durable record with create-only semantics. A retry can
    # never overwrite a receipt, even if another terminal completed first.
    with tempfile.NamedTemporaryFile(dir=folder, mode='w') as f:
        json.dump(witness,f,sort_keys=True,separators=(',',':'))
        f.flush()
        os.fsync(f.fileno())
        os.link(f.name, folder/(tx+'.json'))
    fd = os.open(folder,os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def recall(folder, tx):
    require(re.fullmatch(TX,tx))
    private_dir(folder)
    file = folder/(tx+'.json')
    s = file.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==os.getuid()
            and not s.st_mode & 0o077 and 0<s.st_size<=4096)
    witness = decode(file.read_bytes())
    require(witness['transaction']==tx and witness['release']==obs.RELEASE and witness['scope']==obs.SCOPE
            and re.fullmatch(PIN,witness['pin']))
    return witness


def main(args):
    global PINS
    if args[:1]==['--e045']:
        obs.select_receiver_release()
        PINS=obs.ROOT/'.local/e045/cold'
        args=args[1:]
    field, info = obs.verified_operator()
    if args == ['list']:
        rows = decode(obs.fetch(list_command(field,info)))
        require(type(rows) is list and len(rows)<=5)
        print('最近的候选副本，时间为 UTC。仅检查目录标记，未验证内容。')
        for row in rows:
            require(re.fullmatch(TX,row['transaction']))
            print(datetime.fromtimestamp(obs.count(row['backupAtMs'])/1000,timezone.utc).isoformat(),
                  row['transaction'])
        if not rows:
            print('未找到带归档清单的副本。')
        return
    if len(args)!=2 or args[0] not in ('seal','verify') or not re.fullmatch(TX,args[1]):
        sys.exit('用法  platform:e043:cold list | seal TX | verify TX')
    mode, tx = args
    private_dir(PINS)
    if mode == 'seal':
        require(not os.path.lexists(PINS/(tx+'.json')))
        expected = previous = None
        action, value = 'cold-seal', tx
        print('首次封存会在 B 创建独立费用副本，保持在线服务运行。',flush=True)
    else:
        previous = recall(PINS, tx)
        expected = previous['pin']
        action, value = 'cold-check', tx+' '+expected
    raw = obs.fetch(field.remote(action,info,value))
    result = project(raw, action, tx, time.time_ns()//1000000, expected)
    if previous is None:
        keep(PINS,result['witness'])
    else:
        require(result['witness']==previous)
        if obs.RELEASE==obs.RECEIVER_RELEASE:
            folder=PINS.parent/'verified'
            private_dir(folder)
            with (folder/(str(result['observedAt'])+'.json')).open('x') as f:
                json.dump(result,f,separators=(',',':'))
    print('Mac 首次回执', (PINS/(tx+'.json')).relative_to(obs.ROOT))
    print('B 隔离核对完成。未接管，未验证异地取回。')
    print(json.dumps(result,separators=(',',':')))


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main(sys.argv[1:])
    except Exception as exc:
        sys.exit('E043 冷恢复未确认。保留原回执，核对交易号、快照、账本与磁盘。'+type(exc).__name__)
