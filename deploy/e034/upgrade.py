"""E037. Switch only the E036 read-only application mount. Keep E025 instance and E031 retention."""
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
PREVIOUS = HERE.parent/'e036-4f56844f321c9f2eef86c61e'
ROTATOR = Path('/opt/mily-e031-b-5486ce7f37c79a6f')
PRIOR_SUMS = '893200dcbe2124934692d248991264e1c7f57ab4fa3e6df00988ccd1ae932ad1'
ROTATE_SUMS = 'fe2ea2c6496316b56c156612f26544af37bf706c7665e7348f9d7bfeb3bd1cbe'
TEST = ('authorize-test','rotate-test','disable-test','approve-test')
ACTIONS = ('preview','apply','status','rollback','recover','backup','restore-check','review-test',*TEST)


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
    if folder==PREVIOUS:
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
    for folder in (PREVIOUS,HERE):
        if value==mount(folder):
            return folder
    raise RuntimeError('Expected E036 or this exact E037 mount')


def select(folder):
    if selection()==folder:
        return
    require(folder in (PREVIOUS,HERE), 'Unsupported target')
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
    code = old.output('curl','-q','--noproxy','*','--resolve',old.HOST+':8447:127.0.0.1',
                      '-sS','--max-time','10','-o','/dev/null','-w','%{http_code}',old.ORIGIN+'/v2/plans/active')
    # The dedicated receiver challenges a missing bearer. The original browser
    # router rejects the same request at its same-origin boundary.
    emit(resources=state, testRoute=code=='401', authenticatedPlan='not_checked')
    require(code in ('401','403') and (expected is None or expected==state['test']), 'Unexpected test state')
    if state['test']!='expired':
        require((code=='401')==(state['test']=='configured'),'Resource route not in expected state')


def change(old, action, payload=b'', tx=None):
    current = selection()
    emergency = action in ('recover','rollback')
    active = core.verify_unit(old,True,pending=action=='recover')
    if action=='restore-check':
        emit(**worker(old,action,tx))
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
            require(current==HERE,'Apply E037 before review')
            emit(review=worker(old,'review-test',payload=payload))
            return
        if action not in ('disable-test','backup'):
            retention(old)
            old.preflight()
        if action=='preview':
            emit(admitted=True,target=HERE.name,changed=False,requiresBriefStop=current!=HERE)
            return
        if action=='apply' and current==HERE:
            check_test(old)
            emit(alreadyActive=True,changed=False)
            return
        if action in TEST:
            require(current==HERE,'Apply E037 before test enrollment')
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
        if action=='apply':
            # E036 already serves the same test registry. Never disable it on upgrade.
            previous_test = worker(old,'status')['test']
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
            if action in TEST:
                emit(resources=worker(old,action,payload=payload))
        switched = True
        start(target)
        if target==HERE:
            expected = previous_test if action=='apply' else 'disabled' if action=='disable-test' else 'configured' if action in TEST else None
            check_test(old,expected)
    except Exception:
        fallback = PREVIOUS if switched or emergency else current
        emit(phase='recovering',target=fallback.name)
        stop()
        start(fallback)
        emit(recovered=fallback.name,dataRestored=False)
        raise
    emit(operation=action,changed=current!=target or action in TEST,selected=target.name,
         dataRestored=False,capacityValidated=False)


def main(action, tx=None):
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(core.ENV)
    require(os.getuid()==0 and action in ACTIONS,'Invalid operation')
    require((tx is None and action!='restore-check') or
            (action=='restore-check' and re.fullmatch('[0-9a-f]{32}',tx or '')), 'Bad backup id')
    info=json.loads(trusted(HERE/'index.json').read_text())
    require(HERE==ROOT.parent/info['releaseId'] and re.fullmatch('e037-[a-f0-9]{24}',HERE.name)
            and info['from']==PREVIOUS.name and info['baseInventory']==core.BASE_SUMS,'Unexpected installation')
    limit=135168 if action in ('review-test','approve-test') else 4096
    payload = sys.stdin.buffer.read(limit+1) if action in ('authorize-test','rotate-test','review-test','approve-test') else b''
    require(len(payload)<=limit,'Grant too large')
    signal.signal(signal.SIGHUP,signal.SIG_IGN)
    with contextlib.ExitStack() as locks:
        for path in ('/run/mily-e031-management.lock','/run/mily-platform-e025.lock'):
            fp=locks.enter_context(open(path,'a'))
            fcntl.flock(fp,fcntl.LOCK_EX|fcntl.LOCK_NB)
        old,previous = core.baseline()
        verify_tree(PREVIOUS,PRIOR_SUMS)
        if action not in ('rollback','recover'):
            prior=json.loads(trusted(PREVIOUS/'index.json').read_text())
            require(all(info[k]==prior[k] for k in ('operatorKey','manifest','plan','origin','environment')),
                    'Unsupported registry change')
            meta=json.loads(trusted(HERE/'app/release.json').read_text())
            require(meta['platformRelease']=={key:info[key] for key in ('version','builtAt','releaseId')},
                    'Wrong page version')
            require(meta['compatibility']==previous['compatibility'] and meta['buildId']==info['buildId']
                    and digest(HERE/'app/release.json')==info['application'] and meta['features']['ai'] is False
                    and meta['webBuild']['operatorKey']==info['operatorKey'],'Unexpected candidate')
        fd=os.open('/etc/mily-os/e025-tls', os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        locks.callback(os.close,fd)
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        change(old,action,payload,tx)


if __name__=='__main__':
    try:
        main(*sys.argv[1:])
    except Exception as exc:
        sys.exit('E037 stopped: '+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__))
