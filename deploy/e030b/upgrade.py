"""B-only upgrade. A read-only application mount is the sole switch. No database rewind."""
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import tempfile
import uuid

HERE = Path(__file__).resolve().parent
ROOT = Path('/opt/mily-os/e025')
SERVICE = 'mily-platform-e025.service'
UNIT = Path('/etc/systemd/system') / SERVICE
DROP = UNIT.parent / (SERVICE + '.d') / '30-mily-overview.conf'
BASE_ID = 'e025-ac9e0953c7ba72ed77d31533'
BASE_SUMS = 'd82e8271148524a2d5c4ca9f63534b80bcd832a4f750e9e7807ea22b1bc4dc09'
ENV = {'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C.UTF-8','SYSTEMD_PAGER':'cat'}


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def emit(**fields):
    # The service can still recover if the operator's SSH channel goes away.
    try:
        os.write(1,(json.dumps(fields)+'\n').encode())
    except OSError:
        pass


def trusted(path, directory=False):
    s = path.lstat()
    require(s.st_uid==0 and not s.st_mode & 0o022 and path.resolve(strict=True)==path and
            (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1),
            'Untrusted system path: '+str(path))
    return path


def digest(path):
    with trusted(path).open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def baseline():
    for p in [ROOT.parent,ROOT,HERE,UNIT.parent,Path('/etc/mily-os/e025-tls')]:
        trusted(p,True)
    entry = ROOT/'deploy.py'
    require(digest(entry)=='658657687411a26bd078bbe03961bb98ae889c75ea8a0448325d6f132a4e7a8d'
            and digest(ROOT/'SHA256SUMS')==BASE_SUMS, 'Unexpected E025 release')
    spec = importlib.util.spec_from_file_location('base',entry)
    old = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(old)
    old.emit = emit
    old.host_check()
    index = old.verify(ROOT)
    require(index['releaseId']==BASE_ID and json.loads(trusted(old.STATE).read_text())==
            {'phase':'active','releaseId':BASE_ID},'E025 transition incomplete')
    require(trusted(UNIT).read_bytes()==(ROOT/SERVICE).read_bytes(),'Modified E025 unit')
    return old,index


def mounted():
    return '[Service]\nBindReadOnlyPaths='+str(HERE/'app')+':'+str(ROOT/'app')+'\n'


def selection():
    if not os.path.lexists(DROP.parent):
        return False
    trusted(DROP.parent,True)
    require(all(p==DROP for p in DROP.parent.glob('*.conf')),'Unrecognized service configuration')
    if not os.path.lexists(DROP):
        return False
    require(trusted(DROP).read_text()==mounted(),'Unexpected application mount')
    return True


def sync(dir):
    fd=os.open(dir,os.O_DIRECTORY|os.O_RDONLY|os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def select_release(new):
    if selection()==new:
        return
    if new:
        if not DROP.parent.exists():
            DROP.parent.mkdir()
            DROP.parent.chmod(0o755)
            sync(DROP.parent.parent)
        with tempfile.NamedTemporaryFile('w',dir=DROP.parent,delete=False) as temp:
            temp.write(mounted())
            temp.flush()
            os.fchmod(temp.fileno(),0o644)
            os.fsync(temp.fileno())
        os.replace(temp.name,DROP)
    else:
        DROP.unlink()
    sync(DROP.parent)


def verify_unit(old, new, pending=False):
    unit = old.show(SERVICE,'ActiveState','FragmentPath','DropInPaths','User','NeedDaemonReload')
    expected = str(DROP) if new else ''
    require(unit['FragmentPath']==str(UNIT) and unit['User']==old.USER and
            (unit['DropInPaths'] in ('',str(DROP)) if pending else
             unit['DropInPaths']==expected and unit['NeedDaemonReload']=='no'),
            'Unexpected or stale systemd config, inspect before continuing')
    return unit['ActiveState']


def platform(old, current, new):
    old.healthy(current,timeout=35)
    root = HERE if new else ROOT
    data = old.run('curl','-q','--noproxy','*','--resolve',old.HOST+':8447:127.0.0.1',
                   '-fsS','--max-time','10',old.ORIGIN+'/',stdout=subprocess.PIPE).stdout
    require(hashlib.sha256(data).hexdigest()==digest(root/'app/index.html'),'Unexpected page digest')
    emit(activeRelease=current['releaseId'],pageDigestVerified=True,login='not_checked',productionHealth='unknown')


def worker(old, backup=False):
    tx=uuid.uuid4().hex
    args=[HERE/'instance.py','backup',tx,'operator'] if backup else [HERE/'inspect.py']
    report=json.loads(old.output('runuser','-u',old.USER,'--',*old.PYTHON,*args,cwd='/',timeout=180))
    if backup:
        require(report==dict(transaction=tx,backupVerified=True,changed=False),'Incomplete backup')
        emit(**report)
    else:
        emit(production=report)


def change(old, previous, candidate, action):
    """Caller holds the E025 operation lock and certificate lock."""
    new=selection()
    recovering=action=='recover'
    active=verify_unit(old,new,pending=recovering)
    if action=='status':
        emit(selected='E030-B' if new else 'E025',service=active)
        require(active=='active','Platform not active')
        platform(old,candidate if new else previous,new)
        worker(old)
        return
    forward=action=='apply'
    if action=='preview' or forward:
        require(active=='active','Start from an active E025 platform')
        platform(old,candidate if new else previous,new)
        worker(old)
        if new:
            emit(changed=False,alreadyActive=True)
            return
        old.preflight()
        if action=='preview':
            emit(admitted=True,changed=False,target=candidate['releaseId'],requiresBriefStop=True)
            return
    elif not new and not recovering:
        require(active=='active','Use recover to resume E025')
        platform(old,previous,False)
        emit(changed=False,alreadyActive=True)
        return

    def stop():
        old.run('systemctl','stop',SERVICE)
        require(old.show(SERVICE,'ActiveState')['ActiveState']=='inactive','Service did not stop')
        old.free(8447)
        old.free(3011)

    def start(target):
        select_release(target)
        old.run('systemctl','daemon-reload')
        require(verify_unit(old,target)=='inactive','Platform unexpectedly started')
        old.run('systemctl','start',SERVICE)
        platform(old,candidate if target else previous,target)

    emit(phase='stopping',operation=action)
    try:
        stop()
        if forward:
            worker(old,backup=True)
            start(True)
        else:
            start(False)
    except Exception:
        if forward:
            emit(phase='recovering',target='E025')
            stop()
            start(False)
            emit(recovered='E025',dataRestored=False)
        raise
    emit(operation=action,changed=new!=forward,dataRestored=False,capacityValidated=False)


def main(action):
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(ENV)
    require(os.getuid()==0 and action in ('status','preview','apply','rollback','recover'),'Invalid operation')
    index=json.loads(trusted(HERE/'index.json').read_text())
    require(index['from']==BASE_ID and index['baseInventory']==BASE_SUMS and
            re.fullmatch('e030b-[a-f0-9]{24}',index['releaseId']) and HERE==ROOT.parent/index['releaseId'],
            'Wrong target directory or baseline')
    signal.signal(signal.SIGHUP,signal.SIG_IGN)
    with open('/run/mily-platform-e025.lock','a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        old,previous=baseline()
        if action not in ('rollback','recover'):
            meta=json.loads(trusted(HERE/'app/release.json').read_text())
            require(meta['compatibility']==previous['compatibility'] and meta['buildId']==index['buildId']
                    and digest(HERE/'app/release.json')==index['application'] and meta['features']['ai'] is False,
                    'Candidate incompatible with E025')
        fd=os.open('/etc/mily-os/e025-tls',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            change(old,previous,index,action)
        finally:
            os.close(fd)


if __name__=='__main__':
    try:
        main(*sys.argv[1:])
    except (OSError,RuntimeError,ValueError,KeyError,subprocess.SubprocessError) as exc:
        sys.exit('E030-B stopped: '+str(exc))

