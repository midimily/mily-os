#!/usr/bin/python3
"""Fixed E025 operator commands. Run from the verified, root-owned E029 package."""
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
import uuid

ROOT = Path('/opt/mily-os/e025')
HOME = Path(__file__).resolve().parent
PY = ['/usr/bin/python3','-I','-B']
ID = 'e025-ac9e0953c7ba72ed77d31533'
HASH = '658657687411a26bd078bbe03961bb98ae889c75ea8a0448325d6f132a4e7a8d'
ENV = {'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C.UTF-8'}


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def trusted(path, directory=False):
    st = path.lstat()
    require(st.st_uid == 0 and not st.st_mode & 0o022 and path.resolve() == path and
            (stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode) and st.st_nlink == 1),
            'Unsafe operator installation')
    return path


def baseline():
    trusted(HOME, True)
    trusted(ROOT, True)
    entry = trusted(ROOT/'deploy.py')
    require(hashlib.sha256(entry.read_bytes()).hexdigest() == HASH, 'Unexpected E025 verifier')
    spec = importlib.util.spec_from_file_location('e025',entry)
    old = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(old)
    old.host_check()
    index = old.verify(ROOT)
    require(index['releaseId'] == ID and json.loads(trusted(old.STATE).read_text()) ==
            {'phase':'active','releaseId':ID}, 'Wrong E025 transition')
    service = old.show(old.SERVICE,'FragmentPath','DropInPaths','User')
    require(service['FragmentPath'] == str(old.UNITS / old.SERVICE) and not service['DropInPaths']
            and service['User'] == old.USER and trusted(old.UNITS/old.SERVICE).read_bytes() ==
            (ROOT / old.SERVICE).read_bytes(), 'Unexpected systemd unit')
    return old,index


def worker(action, tx, subject):
    p = subprocess.run(['runuser','-u','mily-platform','--',*PY,HOME/'instance.py',action,tx,subject],
                       cwd='/',env=ENV,check=True,stdout=subprocess.PIPE)
    if action == 'handoff':
        require(re.fullmatch(rb'mi_[a-zA-Z0-9_-]{43}',p.stdout), 'Invalid response')
        return p.stdout
    return json.loads(p.stdout)


def change(old,index,action,subject,tx,call=worker):
    """The only switch point is an atomic exchange on the service account."""
    unit = old.SERVICE
    active = lambda: old.show(unit,'ActiveState')['ActiveState']
    def start():
        old.run('systemctl','start',unit)
        old.healthy(index)
    def stop():
        old.run('systemctl','stop',unit)
        require(active() == 'inactive','B did not stop')
    if action != 'recover':
        require(active() == 'active','Expected running B before maintenance')
    if action == 'enroll':
        preview = call('preview',tx,subject)
        old.emit(preview=preview)
        if not preview['changes']:
            return {'changed':False,'alreadyEnrolled':True}
    old.emit(transaction=tx,phase='stopping',operation=action)
    stop()
    try:
        result = call(action,tx,subject)
    except BaseException:
        # Failure during staging normally leaves the old directory active. On late
        # failure after exchange, try the guarded inverse before restarting.
        if action in ('enroll','rotate'):
            try:
                call('recover',tx,subject)
            except Exception:
                old.emit(physicalRecovery='not_applied',transaction=tx)
        start()
        raise
    try:
        start()
    except Exception:
        if result['changed'] and action in ('enroll','rotate'):
            stop()
            try:
                call('recover',tx,subject)
            except Exception:
                old.emit(physicalRecovery='refused',transaction=tx,reason='Inspect current state, backup and identity logs')
                raise
            start()
            old.emit(physicalRecovery='verified',transaction=tx)
        raise
    return {**result,'identityReady':True,'https':200,'login':'not_checked','productionHealth':'unknown'}


def main():
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(ENV)
    require(os.getuid()==0, 'Run on B as root')
    action,*args = sys.argv[1:]
    require(action in ('status','preview','enroll','rotate','rollback','backup','recover','handoff','resume'),
            'Unknown B action')
    require(len(args)==(0 if action in ('status','backup','resume') else 1),'Check B arguments')
    subject,tx = 'operator',uuid.uuid4().hex
    if action in ('handoff','recover'):
        tx = args[0]
        require(re.fullmatch('[a-f0-9]{32}',tx),'Supply the transaction ID')
    elif args:
        subject = args[0]
        require(re.fullmatch('[a-z][a-z0-9_]{0,127}',subject),'Invalid internal username')
    with open('/run/mily-platform-e025.lock','a') as mutex:
        fcntl.flock(mutex,fcntl.LOCK_EX | fcntl.LOCK_NB)
        old,index = baseline()
        if action == 'handoff':
            require(not sys.stdout.isatty() and sys.stdin.buffer.read(15) == b'E029-transfer\n',
                    'Use the Mac transfer helper only')
            require(old.show(old.SERVICE,'ActiveState')['ActiveState']=='active','Platform inactive')
            sys.stdout.buffer.write(worker(action,tx,subject))
            return
        if action == 'preview':
            old.emit(preview=worker(action,tx,subject))
            return
        if action in ('status','resume'):
            if action == 'resume':
                old.run('systemctl','start',old.SERVICE)
            old.healthy(index,timeout=35 if action=='resume' else 2)
            return
        tls = os.open('/etc/mily-os/e025-tls',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            fcntl.flock(tls,fcntl.LOCK_EX|fcntl.LOCK_NB)
            signal.signal(signal.SIGHUP, signal.SIG_IGN)
            result = change(old,index,'withdraw' if action=='rollback' else action,subject,tx)
            old.emit(**result)
        finally:
            os.close(tls)


if __name__ == '__main__':
    try:
        main()
    except (OSError,RuntimeError,ValueError,KeyError,subprocess.SubprocessError) as exc:
        sys.exit('E029 B stopped: '+str(exc))
