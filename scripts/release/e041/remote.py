"""Fixed B host operations. Executed by the operator's SSH session, never by a web endpoint."""
import base64
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess as sp
import sys
import tempfile

BASE = Path('/opt/mily-e041a')
STATE = Path('/var/lib/mily-analysis')
SERVICE = 'mily-platform-e025.service'
ARCHIVE = 'e041a-trial.tar.gz'
ACCOUNT = 'mily-analysis'


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(file):
    h = hashlib.sha256()
    with file.open('rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''):
            h.update(chunk)
    return h.hexdigest()


def check_host():
    require(os.getuid()==0 and Path('/run/systemd/system').is_dir(), 'need_root_systemd')
    release = Path('/etc/os-release').read_text().splitlines()
    require('ID=debian' in release and 'VERSION_ID="12"' in release and
            os.uname().machine == 'x86_64' and Path('/srv/mily-platform-e025').is_dir(), 'wrong_host')
    meta = sp.check_output(['systemctl','show',SERVICE,'-p','ActiveState,InvocationID,NRestarts'], text=True)
    fields = dict(line.split('=',1) for line in meta.splitlines())
    require(fields['ActiveState']=='active' and re.fullmatch('[0-9a-f]{32}',fields['InvocationID']), 'platform_not_active')
    return fields


def trusted(path, directory=False):
    s = path.lstat()
    require(s.st_uid==0 and not (s.st_mode & 0o022) and path.resolve()==path and
            (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1),
            'unsafe_installation')


def inspect_install(manifest):
    present = os.path.lexists(BASE)
    state = os.path.lexists(STATE)
    try:
        account = pwd.getpwnam(ACCOUNT)
    except KeyError:
        account = None
    if not present:
        require(not state and account is None, 'existing_account_or_ledger')
        return 'absent'
    require(account is not None and account.pw_uid!=0 and account.pw_shell=='/usr/sbin/nologin',
            'wrong_service_account')
    trusted(BASE,True)
    sums = BASE/'FILES.sha256'
    trusted(sums)
    require(digest(sums)==manifest, 'other_version_or_damaged_installation')
    for line in sums.read_text().splitlines():
        expected, name = line.split('  ',1)
        file = BASE/name
        for parent in file.relative_to(BASE).parents:
            trusted(BASE/parent,True)
        trusted(file)
        require(digest(file)==expected, 'installation_hash_mismatch')
    if state:
        info=STATE.lstat()
        require(STATE.resolve()==STATE and stat.S_ISDIR(info.st_mode) and info.st_uid==account.pw_uid
                and not (info.st_mode&0o077) and (STATE/'cost.sqlite').is_file(), 'ledger_needs_review')
    return 'installed' if state else 'no_ledger'


def stage(meta, stream):
    require(inspect_install(meta['manifest'])=='absent', 'first_install_only')
    # The two copies of the unpacked runtime exist only during first install.
    require(min(shutil.disk_usage(d).free for d in ('/root','/opt')) > meta['size']+2*meta['unpacked'],
            'not_enough_install_space')
    with tempfile.TemporaryDirectory(prefix='mily-trial-', dir='/root') as work:
        folder=Path(work)
        for name in ['test-signing-public.pem','SHA256SUMS','SHA256SUMS.sig']:
            (folder/name).write_bytes(base64.b64decode(meta[name],validate=True))
        key=folder/'test-signing-public.pem'
        pub=sp.check_output(['openssl','pkey','-pubin','-in',key,'-outform','DER'])
        require(hashlib.sha256(pub).hexdigest()==meta['pin'],'signing_key_mismatch')
        sp.run(['openssl','pkeyutl','-verify','-pubin','-inkey',key,'-rawin','-in',folder/'SHA256SUMS',
                '-sigfile',folder/'SHA256SUMS.sig'],check=True)
        require((folder/'SHA256SUMS').read_bytes()==(meta['sha256']+'  '+ARCHIVE+'\n').encode(),
                'wrong_release')
        remaining=meta['size']
        with (folder/ARCHIVE).open('xb') as out:
            while remaining:
                buf=stream.read(min(1024*1024,remaining))
                require(buf,'short_upload')
                remaining-=len(buf)
                out.write(buf)
        require(not stream.read(1) and digest(folder/ARCHIVE)==meta['sha256'],'archive_mismatch')
        sp.run(['tar','--no-same-owner','-xzf',ARCHIVE],cwd=folder,check=True)
        sp.run(['bash','deploy/e040/install.sh'],cwd=folder,check=True)
    require(inspect_install(meta['manifest'])=='no_ledger','install_incomplete')


R2_SUMS='e390aaf788068443cf60b5de21fc28583fd432f92885e64e4a664573ef6f11cf'
R2_COST='01cdb684d606bb846c48ad51bbce57c05a6f1e929741b82362511b0caefa7ca2'
COST='p0/analysis/cost.mjs'


def tighten(base, manifest, sums, code):
    # Only the verified R2 -> R3 cost module can change. Write code first, so
    # interruption can leave a stricter module, never a weaker one with new sums.
    sha=lambda data: hashlib.sha256(data).hexdigest()
    entry=(sha(code)+'  '+COST+'\n').encode()
    old=sums.replace(entry,(R2_COST+'  '+COST+'\n').encode())
    require(sha(sums)==manifest and sha(old)==R2_SUMS,'unrecognized_update')
    trusted(base,True)
    index=base/'FILES.sha256'
    trusted(index)
    require(digest(index) in (manifest,R2_SUMS),'other_version')
    for line in sums.decode().splitlines():
        expected,name=line.split('  ',1)
        path=base/name
        for directory in Path(name).parents:
            trusted(base/directory,True)
        trusted(path)
        actual=digest(path)
        require(actual==expected or (name==COST and actual==R2_COST and digest(index)==R2_SUMS),
                'damaged_installation')
    for path,data in ((base/COST,code),(index,sums)):
        if digest(path)==sha(data):
            continue
        with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
            try:
                f.write(data)
                f.flush()
                os.fchmod(f.fileno(),0o644)
                os.fsync(f.fileno())
                os.replace(f.name,path)
            finally:
                Path(f.name).unlink(missing_ok=True)


def main(args):
    action, encoded, *extra = args
    os.umask(0o077)
    os.environ['PATH']='/usr/sbin:/usr/bin:/sbin:/bin'
    meta=json.loads(base64.b64decode(encoded,validate=True))
    before=check_host()
    if action=='limit' and len(extra)==2:
        require(not sp.check_output(['systemctl','list-units','--no-legend','--plain',
                '--state=activating,active,deactivating','mily-ai-trial-*.service']).strip(),'trial_in_progress')
        tighten(BASE,meta['manifest'],*(base64.b64decode(f,validate=True) for f in extra))
    installation=inspect_install(meta['manifest'])
    cmd=['/usr/bin/python3','-I','-B',str(BASE/'deploy/e041/operator.py')]
    if action=='inspect' and not extra:
        print(json.dumps(dict(role='B',platform='active',installation=installation,
                              restarts=int(before['NRestarts']),freeMiB=shutil.disk_usage('/opt').free//1048576)))
        return
    try:
        if action=='limit' and len(extra)==2:
            require(installation=='installed','no_ledger')
            sp.run([*cmd,'budget'],check=True)
            print('R3 · UTC 月限额 $10，预警 $6，未发起模型请求。')
        elif action=='stage' and not extra:
            stage(meta,sys.stdin.buffer)
        elif action=='first' and not extra:
            require(installation in ('installed','no_ledger') and sys.stdin.isatty(),'need_installed_tty')
            sp.run([*cmd,'first'],check=True)
        elif action=='status' and not extra:
            print('B · E041-A R3 ·',installation,flush=True)
            if installation=='installed':
                sp.run([*cmd,'budget'],check=True)
        elif action=='receipt' and len(extra)==1 and re.fullmatch('[0-9a-f]{32}',extra[0]):
            require(installation=='installed','no_ledger')
            sp.run([*cmd,'receipt',extra[0]],check=True)
            sp.run([*cmd,'budget'],check=True)
        else:
            raise ValueError('unknown_action')
    finally:
        require(check_host()==before,'platform_changed_check_status')
        print('B · 平台服务 active，进程实例及重启计数未变。',flush=True)


if __name__=='__main__':
    try:
        main(sys.argv[1:])
    except ValueError as error:
        reason=str(error)
        sys.exit('B stopped: '+(reason if re.fullmatch('[a-z_]+',reason) else 'check_input'))
    except (Exception,KeyboardInterrupt):
        sys.exit('B stopped. Check status/receipt. No automatic retry.')
