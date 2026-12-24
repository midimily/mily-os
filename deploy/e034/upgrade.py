"""Switch only the pinned application mount. Keep E025 instance and E031 retention."""
import contextlib
import fcntl
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
DUAL=False  # fixed by signed build
COMBINED=False  # fixed by signed build
ACCOUNT=False  # fixed by signed build
SCHEDULE=False  # fixed by signed build
DASHBOARD=False  # fixed by signed build
SHARED=False  # fixed by signed build
REALM_FIX=False  # fixed by signed build
USAGE_BASE=HERE.parent/'e042-90577ec204895ece92b71553'
USAGE_SUMS='0814b9fdcf6124075767b3944c479fabaa8c8090791d1ebf3fb8e5d88b4865ab'
PREVIOUS = HERE.parent/'e038-d7ab1f6d10314276799f3974'
E041=HERE.parent/'e041-d28893078c0d57e2c3b3dc33'
E041_SUMS='f78fa5efd8107b5bf74f2bcef323c18e88687eee986acc0e39941a5fc6b1e4d6'
R3=Path('/opt/mily-e041a/p0/analysis/cost.mjs')
ROTATOR = Path('/opt/mily-e031-b-5486ce7f37c79a6f')
PRIOR_SUMS = '77434d3e86169a1920b5302e4314907396894fa25f2713c53d74fdac733f7037'
ROTATE_SUMS = 'fe2ea2c6496316b56c156612f26544af37bf706c7665e7348f9d7bfeb3bd1cbe'
TEST = ('authorize-test','rotate-test','disable-test','approve-test')
PRODUCTION=()
if DUAL:
    PREVIOUS=USAGE_BASE
    PRIOR_SUMS=USAGE_SUMS
    PRODUCTION=('authorize-production','rotate-production','revoke-production')
if COMBINED:
    PREVIOUS=HERE.parent/'e045-df40dd6ab274bb70ce35dc7b'
    PRIOR_SUMS='0857cf4824fa8575df62c6de44bd0459981348d3fab9493d6c7f46faf58e9d7f'
if ACCOUNT:
    PREVIOUS=HERE.parent/'e047-08cae2ee82922ed28e1018b5'
    PRIOR_SUMS='3ae41e206b4d60a06df615fb28917879ba99a865f8b34d0f315b78b2827a48ee'
if SCHEDULE:
    PREVIOUS=HERE.parent/'e048-fe5c42ec7f1aa9ae3a5bf0b8'
    PRIOR_SUMS='b40a41cc7f1ab4449ceb2fcbba61b6ad5c71ab498bf8c9b2cedecb1a7da0847b'
if DASHBOARD:
    PREVIOUS=HERE.parent/'e049-8991974bfd505950d7657794'
    PRIOR_SUMS='009ed1c2cef845712c6b464760c5cb836e86e1648bdafed79dd6dbfe4fa79707'
if SHARED:
    PREVIOUS=HERE.parent/'e050-c6ef1ebff0667346cead9d03'
    PRIOR_SUMS='bf2d476c181aa7eb9e3bd359e998507fa3e00f713f24b5f473a4e7e475f624cf'
if REALM_FIX:
    PREVIOUS=HERE.parent/'e051-38d5cdee57a6f7c53ecb15e8'
    PRIOR_SUMS='cdf62c23b85c77362e6093771a955022fa1a1916727258730cdf3f6e7f5dec77'
EDITION='E052' if REALM_FIX else 'E051' if SHARED else 'E050' if DASHBOARD else 'E049' if SCHEDULE else 'E048' if ACCOUNT else 'E047' if COMBINED else 'E045' if DUAL else 'E042'
ACTIONS = ('usage-status','preview','apply','status','rollback','recover','backup','trends','cold-seal','cold-check','restore-check','review-test',*TEST,*PRODUCTION)


def load():
    # These routines are pinned to the same E025 baseline as the signed E030-B.
    spec = importlib.util.spec_from_file_location('core', HERE/'core.py')
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)
    return core


core = load()
require, emit, trusted, digest = core.require, core.emit, core.trusted, core.digest
DROP, SERVICE, ROOT = core.DROP, core.SERVICE, core.ROOT


def verify_tree(folder, pin):
    trusted(folder, True)
    sums = folder/'SHA256SUMS'
    require(digest(sums)==pin, 'Wrong signed inventory for '+folder.name)
    expected = {'SHA256SUMS'}
    if folder in (PREVIOUS,E041,USAGE_BASE):
        expected.add('SHA256SUMS.sig')
    for row in sums.read_text().splitlines():
        checksum, name = row.split('  ')
        require(digest(folder/name)==checksum, 'Changed release input: '+name)
        expected.add(name)
    actual = set()
    for p in folder.rglob('*'):
        trusted(p, p.is_dir())
        if p.is_file():
            actual.add(p.relative_to(folder).as_posix())
    require(expected==actual, 'Unknown release files')


def mount(target):
    return '[Service]\nBindReadOnlyPaths='+str(target/'app')+':'+str(ROOT/'app')+'\n'


def selection():
    trusted(DROP.parent, True)
    require(list(DROP.parent.glob('*.conf'))==[DROP], 'Unexpected service overrides')
    value = trusted(DROP).read_text()
    for folder in ((PREVIOUS,HERE) if DUAL else (PREVIOUS,E041,HERE)):
        if value==mount(folder):
            return folder
    raise RuntimeError('Unexpected source or target application mount')


def select(folder):
    if selection()==folder:
        return
    require(folder in (PREVIOUS,E041,HERE), 'Unsupported target')
    with tempfile.NamedTemporaryFile('w', dir=DROP.parent, delete=False) as fp:
        fp.write(mount(folder))
        fp.flush()
        os.fchmod(fp.fileno(),0o644)
        os.fsync(fp.fileno())
    os.replace(fp.name, DROP)
    core.sync(DROP.parent)


def worker(old, action, tx=None, payload=b''):
    args = ['runuser','-u',old.USER,'--',*old.PYTHON,HERE/'worker.py',action,tx or uuid.uuid4().hex]
    return json.loads(old.output(*args, input=payload, cwd='/', timeout=180))


def retention(old):
    verify_tree(ROTATOR, ROTATE_SUMS)
    for name in ('mily-e031-rotate.service','mily-e031-rotate.timer'):
        file = core.UNIT.parent/name
        require(trusted(file).read_text()==(ROTATOR/name).read_text().replace('@ROOT@',str(ROTATOR)),
                'Unexpected E031 unit')
        state = old.show(name,'FragmentPath','DropInPaths','NeedDaemonReload','ActiveState','UnitFileState')
        require(state['FragmentPath']==str(file) and not state['DropInPaths'] and state['NeedDaemonReload']=='no',
                'Unexpected E031 configuration')
        if name.endswith('.timer'):
            require(state['ActiveState']=='active' and state['UnitFileState']=='enabled','Check the E031 timer first')
    report = json.loads(old.output('runuser','-u',old.USER,'--',*old.PYTHON,ROTATOR/'rotate.py','ready',cwd='/'))
    require(report['guards'] and report['scope']=='vite-ai/production','Missing v1 retention')
    emit(retention=report)


def launch_snapshot(old):
    state = old.show(SERVICE,'ActiveState','SubState','InvocationID','MainPID','NRestarts',
                     'ControlGroup','ActiveEnterTimestampMonotonic')
    require(state['ActiveState']=='active' and state['SubState']=='running' and
            re.fullmatch('[a-f0-9]{32}',state['InvocationID']) and
            re.fullmatch('[1-9][0-9]*',state['MainPID']) and
            state['ControlGroup']=='/system.slice/'+SERVICE, 'Unconfirmed current service')
    return state


def launch_event(old, state, index):
    # Absence is different from explicit degradation, conflicting evidence or a failed query.
    log = old.output('journalctl','-b','--quiet','--no-pager','-o','cat',
                     '_SYSTEMD_INVOCATION_ID='+state['InvocationID'], timeout=10)
    found = False
    for line in log.splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            require(not any(marker in line for marker in ('"ready"','identity_unavailable')),
                    'Malformed identity event')
            continue
        if not isinstance(record,dict):
            continue
        if record.get('event') in ('ready','identity_unavailable'):
            require(old.identity_ready(line,index['buildId']), 'Negative or mismatched identity event')
            found = True
    return found


def listener_owners(raw):
    owners = {}
    for line in raw.splitlines():
        fields = line.split()
        pids = re.findall(r'\bpid=([1-9][0-9]*)\b',line)
        require(len(fields)>=5 and fields[0]=='LISTEN' and fields[3] not in owners and len(pids)==1,
                'Cannot identify a unique listener')
        owners[fields[3]] = pids[0]
    require(set(owners)=={'0.0.0.0:8447','127.0.0.1:3011'},'Unexpected platform listeners')
    return owners['0.0.0.0:8447'],owners['127.0.0.1:3011']


def live_owners(old, folder, state):
    web, kernel = listener_owners(old.output('ss','-H','-ltnp','( sport = :8447 or sport = :3011 )'))
    for pid, binary in [(state['MainPID'],'node'),(web,'node'),(kernel,'workerd')]:
        proc = Path('/proc')/pid
        require('0::'+state['ControlGroup'] in (proc/'cgroup').read_text().splitlines() and
                (proc/'exe').samefile(ROOT/'bin'/binary) and
                (proc/'root'/ROOT.relative_to('/')/'app').samefile(folder/'app'),
                'Unexpected listener owner, binary or running application')
    return web,kernel


def identity_probe():
    # The pinned identity worker rejects this before reading a body or touching a user.
    # A generic 403, open socket or working homepage alone is insufficient.
    conn = http.client.HTTPConnection('127.0.0.1',3011,timeout=3)
    try:
        conn.request('POST','/verify',body=b'{}',headers={'Content-Type':'application/json'})
        response = conn.getresponse()
        require(response.status==403 and response.getheader('Cache-Control')=='no-store' and
                response.read(129)==b'{"error":"identity_refused"}','Unexpected identity protocol response')
    except (OSError,http.client.HTTPException):
        raise RuntimeError('Local identity probe failed') from None
    finally:
        conn.close()


def platform(old, folder, *, fresh=False):
    index = json.loads(trusted(folder/'index.json').read_text())
    # On any start (including recovery), always require a new matching journal event.
    fallback = False
    if not fresh:
        state = launch_snapshot(old)
        fallback = not launch_event(old,state,index)
    if fallback:
        entered = int(state['ActiveEnterTimestampMonotonic'])
        require(0 < entered <= time.monotonic_ns()//1000-60_000_000,
                'No launch event for a newly started service. Check status later.')
        owners = live_owners(old,folder,state)
        identity_probe()
    else:
        old.healthy(index,timeout=40)
    curl = ['curl','-q','--noproxy','*','--resolve',old.HOST+':8447:127.0.0.1','-sS','--max-time','10']
    for path in ('index.html','app.js'):
        data = old.run(*curl,'-f','--max-filesize','524288','-w','%{http_code}',
                       old.ORIGIN+'/'+('' if path=='index.html' else path),stdout=subprocess.PIPE).stdout
        require(data[-3:]==b'200' and hashlib.sha256(data[:-3]).hexdigest()==digest(folder/'app'/path),
                'HTTPS status or web assets mismatch')
    if fallback:
        launch_event(old,state,index)
        require(owners==live_owners(old,folder,state) and launch_snapshot(old)==state,
                'Service or listener changed during live verification')
        emit(identityEvent='not_observed',identityProbe='expected_refusal',listenerOwnersVerified=True,
             https=200,login='not_checked',capacityValidated=False)
    emit(activeRelease=folder.name,builtAt=index.get('builtAt'),pageDigestVerified=True,login='not_checked',productionHealth='unknown')


def check_test(old, expected=None):
    state = worker(old,'status')
    pilot=worker(old,'production-status') if DUAL else {'production':'absent'}
    if DASHBOARD:
        emit(robot=worker(old,'bot-status'))
    if DUAL:
        emit(pilot=pilot,authenticatedProductionPlan='not_checked')
    code = old.output('curl','-q','--noproxy','*','--resolve',old.HOST+':8447:127.0.0.1',
                      '-sS','--max-time','10','-o','/dev/null','-w','%{http_code}',old.ORIGIN+'/v2/plans/active')
    # The dedicated receiver challenges a missing bearer. The original browser
    # router rejects the same request at its same-origin boundary.
    emit(resources=state, testRoute=code=='401' and state['test']=='configured', authenticatedPlan='not_checked')
    require(code in ('401','403') and (expected is None or expected==state['test']), 'Unexpected test state')
    if state['test']!='expired' and pilot['production']!='expired':
        require((code=='401')==('configured' in (state['test'],pilot['production'])),'Resource route not in expected state')


def journal_evidence(old, restore=False):
    # Only project typed counters and timestamps. Never expose journal text.
    args=('_UID=0','SYSLOG_IDENTIFIER=mily-e042-restore') if restore else (
        '_SYSTEMD_UNIT=mily-e031-rotate.service','--grep=rotated')
    try:
        lines=old.output('journalctl','--quiet','--no-pager','--since=7 days ago','-o','json',
                         '--output-fields=MESSAGE','-n','512',*args,timeout=8).splitlines()
        events=[]
        for line in lines:
            record=json.loads(line)
            stamp=int(record['__REALTIME_TIMESTAMP'])//1000
            msg=record['MESSAGE']
            if restore:
                if msg in ('isolated_verified','isolated_failed'):
                    events.append(dict(at=stamp,result=msg))
                continue
            report=json.loads(msg)
            if report.get('scope')!='vite-ai/production' or report.get('guards') is not True:
                continue
            for channel in ('host','application'):
                item=report['rotated'].get(channel)
                if item and item['retired']==720 and type(item['archived'])==bool:
                    events.append(dict(at=stamp,channel=channel,retired=720,archived=item['archived']))
        return dict(state='observed' if events else 'not_observed',last=events[-8:],
                    eventsSeen=len(events),withoutArchive=sum(e.get('archived') is False for e in events))
    except Exception:
        return dict(state='unknown')


def same_production(before,after):
    # Counters may advance during the switch. Never rewrite or re-enable a grant.
    return (before['production']==after['production'] or
            (before['production']=='configured' and after['production']=='expired')) and all(
        before.get(k)==after.get(k) for k in ('revision','issuedAt','committedAt','expiresAt','generation'))


def check_window(action, before, payload):
    # Additional limits applied after the worker verified the signed approval.
    if action=='revoke-production':
        return
    approval=json.loads(payload)['approval']
    lifetime=approval['expiresAt']-approval['issuedAt']
    if action=='authorize-production':
        require(before['production']=='absent' and lifetime==1800000,'First grant requires a 30 minute window')
        return
    require(action=='rotate-production' and lifetime==30*86400000,'Unexpected renewal')
    if before['generation']==1:
        require(before['production']=='expired' and before['expiresAt']-before['issuedAt']==1800000
                and type(before['lastReceivedMs']) is int
                and before['issuedAt']<=before['committedAt']<=before['lastReceivedMs']<before['expiresAt'],
                'Review the completed first window and receipt before rotation')


def change(old, action, payload=b'', tx=None):
    current = selection()
    emergency = action in ('recover','rollback')
    active = core.verify_unit(old,True,pending=action=='recover')
    if action=='restore-check':
        import syslog
        syslog.openlog('mily-e042-restore')
        try:
            result=worker(old,action,tx)
            require(result.get('restoreVerified') is True,'Restore not verified')
        except Exception:
            syslog.syslog('isolated_failed')
            raise
        syslog.syslog('isolated_verified')
        emit(**result)
        return
    if action=='trends':
        require(current==HERE,'Apply '+EDITION+' before reading trends')
        emit(serviceState=active,operating=worker(old,'trends'),rotations=journal_evidence(old),
             restoreChecks=journal_evidence(old,True),capacityValidated=False)
        return
    if not emergency:
        require(active=='active','Service not active. Check status or use recover.')
        platform(old,current)
        core.worker(old)
        if action=='status':
            if current==HERE:
                check_test(old)
            retention(old)
            return
        if action=='review-test':
            require(current==HERE,'Apply '+EDITION+' before review')
            emit(review=worker(old,'review-test',payload=payload))
            return
        if action not in ('disable-test','revoke-production','backup'):
            retention(old)
            old.preflight()
        if DUAL and action in ('preview','apply') and current!=HERE:
            pilot=worker(old,'production-status')
            if ACCOUNT:
                require(pilot['production'] in ('absent','revoked','configured','expired'),'Unknown prior production state')
            else:
                require(pilot['production'] in ('absent','revoked'),'Refusing to reactivate a prior production store')
            if DASHBOARD:
                robot=worker(old,'bot-status')
                emit(beforeRobot=robot)
            emit(beforeTest=worker(old,'status'),beforeProduction=pilot)
        if action in PRODUCTION:
            require(current==HERE or action=='revoke-production','Wrong release for production maintenance')
            before=worker(old,'production-status')
            if action=='revoke-production' and before['production'] in ('absent','revoked'):
                emit(changed=False,pilot=before)
                return
            require(worker(old,'validate-'+action,payload=payload)=={'ok':True},'Production approval rejected')
            if COMBINED:
                check_window(action,before,payload)
        if action=='preview':
            emit(admitted=True,target=HERE.name,changed=False,requiresBriefStop=current!=HERE)
            return
        if action=='apply' and current==HERE:
            check_test(old)
            emit(alreadyActive=True,changed=False)
            return
        if action in TEST:
            require(current==HERE,'Apply '+EDITION+' before test enrollment')
            state = worker(old,'status')
            if action=='disable-test' and state['test'] in ('disabled','absent'):
                emit(changed=False,test=state['test'])
                return
            require((action=='authorize-test')==(state['test']=='absent'),
                    'Use rotate-test for an existing registry, authorize-test for the first one')
            if action=='approve-test':
                require(worker(old,'validate-change',payload=payload)=={'ok':True},'Review expired or approval rejected')
            elif action!='disable-test':
                if action=='rotate-test':
                    require(state.get('planRevision')==json.loads((HERE/'index.json').read_bytes())['plan'],
                            'Use a reviewed renewal for this plan')
                require(worker(old,'validate',payload=payload)=={'ok':True}, 'Bad signed grant')
        if action=='apply' or action in PRODUCTION:
            # E038 already serves the same test registry. Never disable it on upgrade.
            previous_registry = worker(old,'status')
            previous_test = previous_registry['test']
            require(previous_test in ('absent','configured','disabled','expired'), 'Unknown prior grant')
    elif action=='rollback' and current==PREVIOUS and active=='active':
        platform(old,current)
        emit(changed=False,alreadyActive=True)
        return

    def stop():
        old.run('systemctl','stop',SERVICE)
        require(old.show(SERVICE,'ActiveState')['ActiveState'] in ('inactive','failed'), 'Service did not stop')
        old.free(8447)
        old.free(3011)

    def start(target):
        select(target)
        old.run('systemctl','daemon-reload')
        if old.show(SERVICE,'ActiveState')['ActiveState']=='failed':
            old.run('systemctl','reset-failed',SERVICE)
        require(core.verify_unit(old,True)=='inactive','Unexpected platform state')
        old.run('systemctl','start',SERVICE)
        platform(old,target,fresh=True)

    emit(phase='stopping',operation=action)
    target = PREVIOUS if emergency else HERE if action=='apply' else current
    switched = False
    try:
        stop()
        if not emergency:
            saved = worker(old,'backup')
            require(saved['backupVerified'] and saved['changed'] is False, 'Backup incomplete')
            emit(**saved)
            if action in PRODUCTION:
                emit(pilot=worker(old,action,payload=payload))
            if action in TEST:
                emit(resources=worker(old,action,payload=payload))
        elif DUAL and current==HERE and not ACCOUNT:
            # A return to the previous release must never leave an activation eligible for re-apply.
            if worker(old,'production-status')['production'] in ('configured','expired'):
                emit(pilot=worker(old,'revoke-production'))
        switched = True
        start(target)
        if target==HERE:
            expected = previous_test if action=='apply' or action in PRODUCTION else 'disabled' if action=='disable-test' else 'configured' if action in TEST else None
            check_test(old,expected)
            if DUAL and (action=='apply' or action in PRODUCTION):
                after=worker(old,'status')
                require(all(previous_registry.get(k)==after.get(k) for k in ('planRevision','manifestSha256','issuedAt')),
                        'Test plan changed during switch')
            if ACCOUNT and action=='apply':
                require(same_production(pilot,worker(old,'production-status')),'Production plan changed during switch')
            if DASHBOARD and action=='apply':
                current_robot=worker(old,'bot-status')
                require((robot['state']==current_robot['state'] or (robot['state']=='configured' and current_robot['state']=='expired'))
                        and all(robot.get(k)==current_robot.get(k) for k in ('generation','issuedAt','expiresAt')),
                        'Robot plan changed during switch')
            if action in PRODUCTION:
                expected='revoked' if action=='revoke-production' else 'configured'
                require(worker(old,'production-status')['production']==expected,'Unexpected production state')
    except Exception:
        fallback = current if current==E041 and not emergency else PREVIOUS if switched or emergency or action in PRODUCTION else current
        emit(phase='recovering',target=fallback.name)
        stop()
        if DUAL and fallback==PREVIOUS and not emergency and not (ACCOUNT and action=='apply'):
            try:
                if worker(old,'production-status')['production'] in ('configured','expired'):
                    emit(pilot=worker(old,'revoke-production'))
            except Exception:
                emit(productionRecovery='review_required',reactivationBlocked=True)
                if COMBINED:
                    # Both releases understand production grants. Never reopen an unverified grant.
                    raise
        start(fallback)
        emit(recovered=fallback.name,dataRestored=False)
        raise
    emit(operation=action,changed=current!=target or action in TEST or action in PRODUCTION,selected=target.name,
         dataRestored=False,capacityValidated=False)


USAGE_SERVICE='mily-ai-usage.service'
USAGE_TIMER='mily-ai-usage.timer'


def usage_units():
    owner=HERE
    installed=core.UNIT.parent/USAGE_SERVICE
    if DUAL and os.path.lexists(installed) and str(PREVIOUS) in trusted(installed).read_text():
        require(digest(PREVIOUS/'usage.py')==digest(HERE/'usage.py'),'Changed usage projection')
        owner=PREVIOUS
    elif COMBINED and os.path.lexists(installed) and str(USAGE_BASE) in trusted(installed).read_text():
        verify_tree(USAGE_BASE,USAGE_SUMS)
        require(digest(USAGE_BASE/'usage.py')==digest(HERE/'usage.py'),'Changed usage projection')
        owner=USAGE_BASE
    elif os.path.lexists(installed) and str(E041) in trusted(installed).read_text():
        # Reuse the identical E041-B projection, without replacing live units.
        verify_tree(E041,E041_SUMS)
        require(digest(E041/'usage.py')==digest(HERE/'usage.py'),'Changed usage projection')
        owner=E041
    return {core.UNIT.parent/name: trusted(HERE/name).read_text().replace('RELEASE_ID',owner.name)
            for name in (USAGE_SERVICE,USAGE_TIMER)}


def usage_check(old, require_live=False):
    import pwd
    import stat
    account=pwd.getpwnam('mily-analysis')
    require(account.pw_uid!=0 and account.pw_shell=='/usr/sbin/nologin','Expected E041-A account')
    ledger=Path('/var/lib/mily-analysis/cost.sqlite')
    for path in (ledger.parent,ledger):
        s=path.lstat()
        require(path.resolve()==path and s.st_uid==account.pw_uid and not s.st_mode&0o077 and
                (stat.S_ISDIR(s.st_mode) if path==ledger.parent else
                 stat.S_ISREG(s.st_mode) and s.st_nlink==1 and 0<s.st_size<=16*1024*1024),
                'Check original private E041-A ledger')
    for path,content in usage_units().items():
        state=old.show(path.name,'FragmentPath','DropInPaths','NeedDaemonReload','ActiveState','UnitFileState')
        require(not state['DropInPaths'],'Unknown usage overrides')
        if not os.path.lexists(path):
            require(not require_live and state['LoadState']=='not-found','Unexpected usage unit')
            continue
        require(trusted(path).read_text()==content and state['FragmentPath']==str(path)
                and state['NeedDaemonReload']=='no','Unexpected usage configuration')
        if require_live and path.name==USAGE_TIMER:
            require(state['ActiveState']=='active' and state['UnitFileState']=='enabled','Usage timer inactive')
    if require_live:
        # Probe as the web account. Never read or log the ledger as root.
        probe="""import json,os,time
from pathlib import Path
p=Path('/run/mily-ai-usage/summary.json')
s=p.lstat()
if not (p.is_file() and p.resolve()==p and s.st_nlink==1 and 0<s.st_size<=65536 and s.st_mode&0o777==0o640):raise ValueError()
d=json.loads(p.read_bytes())
if d['format']!=1 or not 0<=time.time_ns()//1000000-d['asOf']<240000:raise ValueError()
print(d['asOf'])"""
        stamp=old.output('runuser','-u',old.USER,'--',*old.PYTHON,'-c',probe,cwd='/')
        emit(usage={'timer':'active','snapshot':'readable','asOf':int(stamp),'modelRequests':0})


def start_usage(old):
    usage_check(old)
    for path,content in usage_units().items():
        if not os.path.lexists(path):
            with path.open('x') as fp:
                fp.write(content)
                fp.flush()
                os.fchmod(fp.fileno(),0o644)
                os.fsync(fp.fileno())
    old.run('systemctl','daemon-reload')
    usage_check(old)
    old.run('systemctl','start',USAGE_SERVICE)
    old.run('systemctl','enable','--now',USAGE_TIMER)
    usage_check(old,True)


def stop_usage(old):
    units=usage_units()
    present=[p for p in units if os.path.lexists(p)]
    if not present:
        return
    for p in present:
        require(trusted(p).read_text()==units[p],'Refusing to remove unrelated unit')
    if (core.UNIT.parent/USAGE_TIMER) in present:
        old.run('systemctl','disable','--now',USAGE_TIMER)
    if (core.UNIT.parent/USAGE_SERVICE) in present:
        old.run('systemctl','stop',USAGE_SERVICE)
    for p in present:
        p.unlink()
    old.run('systemctl','daemon-reload')


def change_with_usage(old, action, payload, tx, pin=None):
    if action in ('usage-status','preview','apply','cold-seal','cold-check'):
        require(R3.resolve(strict=True)==R3 and digest(R3.parents[2]/'FILES.sha256')=='060f69d3f9730a8c14b380860b51cc108b8602f01d9dae288cc5ea3dd3058ea5'
                and digest(R3)=='58a390a3aa6109dccb09e0613b0644fdb99d12eff79b6b591b9868ba2630295c',
                'Update the mily-os budget first with bash field.sh limit')
    if action in ('cold-seal','cold-check'):
        return cold(old,action,tx,pin)
    if action=='usage-status':
        require(selection()==HERE,'Wrong release for usage status')
        return usage_check(old,True)
    if DUAL and action in ('preview','apply'):
        usage_check(old,True)
        return change(old,action,payload,tx)
    if action=='preview':
        usage_check(old)
        emit(usage={'ledger':'private','operator':'operator','firstSync':'before_switch','modelRequests':0})
    if action=='apply':
        previous=selection()
        # Refuse untrusted units, failed platform checks and wrong baselines without changes.
        change(old,'preview')
        try:
            start_usage(old)
            return change(old,action,payload,tx)
        except Exception:
            if previous in (PREVIOUS,E041) and selection()==PREVIOUS:
                stop_usage(old)
            raise
    change(old,action,payload,tx)
    if not DUAL and action in ('rollback','recover') and selection()==PREVIOUS:
        stop_usage(old)


def cold(old,action,tx,pin):
    require(selection()==HERE,'Cold drill requires this version')
    started=time.monotonic()
    process=launch_snapshot(old)
    saved=worker(old,'restore-check',tx)
    require(saved['restoreVerified'] and saved['isolated'] and not saved['started']
            and saved['archivesVerified'] is not None and 'trends.sqlite' in saved['verifiedDatabases'],'Check platform snapshot')
    args=['systemd-run','--quiet','--wait','--pipe','--collect',
          '-p','User=mily-analysis','-p','PrivateNetwork=yes','-p','NoNewPrivileges=yes',
          '-p','ProtectSystem=strict','-p','ProtectHome=yes','-p','PrivateTmp=yes',
          '-p','ReadWritePaths=/var/lib/mily-analysis','-p','MemoryMax=128M','-p','CPUQuota=30%',
          '-p','RuntimeMaxSec=90','-p','UMask=0077','-p','LimitCORE=0',
          ROOT/'bin/node',HERE/'cold.mjs',action,tx,saved['inventory']]
    if pin: args.append(pin)
    costs=json.loads(old.output(*args,cwd='/',timeout=100))
    require(costs['ledger']=='matched_at_check' and costs['limitNanoUsd']==10000000000
            and not costs['promoted'] and launch_snapshot(old)==process,'Recheck service and ledger')
    age=time.time_ns()//1000000-saved['backupAtMs']
    require(age>=0,'Check backup clock')
    emit(cold=action,platform=saved,costs=costs,backupAgeSeconds=age//1000,
         elapsedMs=round((time.monotonic()-started)*1000),cutover=False,rpo='not_verified',rto='not_verified')


def main(action, tx=None, pin=None):
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(core.ENV)
    require(os.getuid()==0 and action in ACTIONS,'Invalid operation')
    require((action=='cold-check' and re.fullmatch('[0-9a-f]{64}',pin or '')) or
            (action!='cold-check' and pin is None),'Invalid cold pin')
    require(re.fullmatch('[0-9a-f]{32}',tx or '') if action in ('cold-check','cold-seal','restore-check')
            else tx is None,'Bad backup id')
    info=json.loads(trusted(HERE/'index.json').read_text())
    require(HERE==ROOT.parent/info['releaseId'] and re.fullmatch((EDITION.lower()+'-')+'[a-f0-9]{24}',HERE.name)
            and info['from']==PREVIOUS.name and info['baseInventory']==core.BASE_SUMS,'Unexpected installation')
    limit=135168 if action in ('review-test','approve-test') else 4096
    payload = sys.stdin.buffer.read(limit+1) if action in ('authorize-test','rotate-test','review-test','approve-test',*PRODUCTION) else b''
    require(len(payload)<=limit,'Grant too large')
    signal.signal(signal.SIGHUP,signal.SIG_IGN)
    with contextlib.ExitStack() as locks:
        for path in ('/run/mily-e031-management.lock','/run/mily-platform-e025.lock'):
            fp=locks.enter_context(open(path,'a'))
            fcntl.flock(fp,fcntl.LOCK_EX|fcntl.LOCK_NB)
        old,previous = core.baseline()
        verify_tree(PREVIOUS,PRIOR_SUMS)
        if selection()==E041 and action not in ('rollback','recover'):
            verify_tree(E041,E041_SUMS)
        if action not in ('rollback','recover'):
            prior=json.loads(trusted(PREVIOUS/'index.json').read_text())
            require(all(info[k]==prior[k] for k in ('operatorKey','manifest','plan','origin','environment')),
                    'Unsupported registry change')
            if COMBINED:
                require(all(info[k]==prior[k] for k in ('productionOperatorKey','productionManifest','productionDefault')),
                        'Unexpected production verifier change')
            meta=json.loads(trusted(HERE/'app/release.json').read_text())
            if SCHEDULE:
                require(meta['webBuild'].get('scheduledAnalysis')==1,'Missing scheduled diagnostics')
            if ACCOUNT:
                require(meta['webBuild'].get('passwordChange')==1,'Missing account support')
            if DUAL:
                require(meta['webBuild']['productionOperatorKey']==info['productionOperatorKey']!=info['operatorKey']
                        and meta['webBuild']['environment']=='dual' and info['productionDefault']=='off',
                        'Incorrect production verifier')
            require(meta['platformRelease']=={key:info[key] for key in ('version','builtAt','releaseId')},
                    'Wrong page version')
            require(meta['compatibility']==previous['compatibility'] and meta['buildId']==info['buildId']
                    and digest(HERE/'app/release.json')==info['application'] and meta['features']['ai'] is False
                    and meta['webBuild'].get('usageProjection')==1 and meta['webBuild']['operatorKey']==info['operatorKey'],'Unexpected candidate')
        fd=os.open('/etc/mily-os/e025-tls', os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        locks.callback(os.close,fd)
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        change_with_usage(old,action,payload,tx,pin)


if __name__=='__main__':
    try:
        main(*sys.argv[1:])
    except Exception as exc:
        sys.exit(EDITION+' stopped: '+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__))
