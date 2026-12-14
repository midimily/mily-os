#!/usr/bin/python3
"""Fixed-target E024 upgrade. Run only after verifying the signed transport."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time

BASE = Path(__file__).resolve().parent
ROOT = Path('/opt/mily-os/e025')
DATA = Path('/srv/mily-platform-e025')
UNITS = Path('/etc/systemd/system')
STATE = ROOT.parent / 'e025-transition.json'
USER = 'mily-platform'
SERVICE = 'mily-platform-e025.service'
TIMER = 'mily-platform-e025-tls.timer'
UNIT_FILES = (SERVICE, TIMER, 'mily-platform-e025-tls.service')
OLD = 'mily-platform-e024-run.service'
HELPER = Path('/root/mily-e024-input/vps.py')
HOST = 'mily.midimily.com'
ORIGIN = 'https://' + HOST + ':8447'
SIGNER = '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
PYTHON = ['/usr/bin/python3', '-I', '-B']


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def emit(**fields):
    print(json.dumps(fields), flush=True)


def run(*args, timeout=60, **kwargs):
    return subprocess.run(args, check=True, timeout=timeout, **kwargs)


def output(*args, **kwargs):
    return run(*args, stdout=subprocess.PIPE, **kwargs).stdout.decode().strip()


def digest(file):
    with file.open('rb') as fp:
        return hashlib.file_digest(fp, 'sha256').hexdigest()


def trusted(path, directory=False):
    st = path.lstat()
    require(st.st_uid == 0 and not st.st_mode & 0o022 and
            (stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode) and st.st_nlink == 1),
            'Unsafe root path: ' + str(path))
    return path


def verify(directory):
    trusted(directory, True)
    files = set()
    for f in directory.rglob('*'):
        trusted(f, f.is_dir())
        if f.is_file():
            files.add(f.relative_to(directory).as_posix())
    key = directory / 'test-signing-public.pem'
    der = run('openssl', 'pkey', '-pubin', '-in', key, '-outform', 'DER', stdout=subprocess.PIPE).stdout
    require(hashlib.sha256(der).hexdigest() == SIGNER, 'Untrusted signing key')
    sums = directory / 'SHA256SUMS'
    run('openssl', 'pkeyutl', '-verify', '-pubin', '-inkey', key, '-rawin', '-in', sums,
        '-sigfile', directory / 'SHA256SUMS.sig', stdout=subprocess.DEVNULL)
    expected = {}
    for line in sums.read_text().splitlines():
        checksum, name = line.split('  ', 1)
        require(name not in expected, 'Duplicate signed name')
        expected[name] = checksum
    require(files == expected.keys() | {'SHA256SUMS', 'SHA256SUMS.sig'}, 'Unexpected files in E025')
    for name, checksum in expected.items():
        require(digest(directory / name) == checksum, 'Checksum mismatch: ' + name)
    index = json.loads((directory / 'release-index.json').read_text())
    require(index['version'] == '0.1.0-alpha.1-test.e025' and index['origin'] == ORIGIN and
            re.fullmatch('e025-[0-9a-f]{24}', index['releaseId']), 'Unexpected release')
    return index


def host_check():
    require(os.geteuid() == 0 and sys.platform == 'linux' and os.uname().machine == 'x86_64'
            and Path('/run/systemd/system').is_dir(), 'Expected root on amd64 systemd')
    os_info = Path('/etc/os-release').read_text().splitlines()
    require('ID=debian' in os_info and 'VERSION_ID="12"' in os_info and
            Path('/sys/fs/cgroup/cgroup.controllers').exists(), 'Expected Debian 12 with cgroup v2')
    user = pwd.getpwnam(USER)
    require(user.pw_uid > 0 and user.pw_gid > 0 and user.pw_gid == int(output('getent', 'group', USER).split(':')[2]),
            'Missing dedicated service account')
    return user


def preflight():
    addresses = {entry[4][0] for entry in socket.getaddrinfo(HOST, 8447, type=socket.SOCK_STREAM)}
    require(addresses == {'__E025_TARGET_IPV4__'}, 'DNS does not match the dedicated IPv4 endpoint')
    for tool in ['curl', 'systemd-analyze', 'runuser', 'ss', 'journalctl', 'systemd-run']:
        require(shutil.which(tool), 'Missing ' + tool)
    mem = {r.split(':')[0]: int(r.split()[1]) // 1024 for r in Path('/proc/meminfo').read_text().splitlines()}
    require(mem['MemTotal'] >= 900 and mem['MemAvailable'] >= 256 and mem['SwapFree'] >= 256,
            'Insufficient host headroom for E025')
    for name in ('memory', 'io'):
        pressure = Path('/proc/pressure', name).read_text()
        full = re.search(r'^full avg10=([0-9.]+) ', pressure, re.M)
        require(full and 0 <= float(full[1]) < 20, 'Unsafe or unknown host pressure: ' + name)
    require(min(shutil.disk_usage(p).free for p in ('/srv', '/opt')) >= 1024 ** 3,
            'Need 1 GiB free for staging and data migration')
    run(*PYTHON, BASE / 'certificates.py', 'check')
    run('systemd-analyze', 'verify', *(BASE / x for x in UNIT_FILES))
    emit(check='host', availableMiB=mem['MemAvailable'], swapFreeMiB=mem['SwapFree'], capacityValidated=False)


def ensure_dir(path):
    if not os.path.lexists(path):
        path.mkdir()
        path.chmod(0o755)
    require(trusted(path, True).resolve() == path, 'Unsafe installation directory')


def show(unit, *keys):
    wanted = set(keys) | {'LoadState'}
    result = subprocess.run(['systemctl', 'show', '--all', unit, '--property=' + ','.join(sorted(wanted))],
                            capture_output=True, text=True, timeout=10)
    fields = dict(line.split('=', 1) for line in result.stdout.splitlines() if '=' in line)
    require(wanted <= fields.keys() and (result.returncode == 0 or
            (result.returncode in (1, 4) and fields['LoadState'] == 'not-found')), 'Cannot inspect ' + unit)
    return fields


def previous_live():
    prev = show(OLD, 'ActiveState', 'Description', 'Transient')
    if prev['ActiveState'] in ('inactive', 'failed'):
        return False
    require(prev['ActiveState'] == 'active' and prev['Transient'] == 'yes' and
            re.fullmatch('Mily E024 watched [a-f0-9]{32}', prev['Description']),
            'Unknown or transitioning previous unit, refusing cutover')
    require(digest(trusted(HELPER)) == 'be07ab1e0a37fb34c839171453c9405d17cfe2d72c1ee417f1de58e8c21df552',
            'E024 recovery helper mismatch')
    return True


def free(port):
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(('0.0.0.0' if port == 8447 else '127.0.0.1', port))


def migrate(action):
    run('runuser', '-u', USER, '--', *PYTHON, ROOT / 'migrate.py', action, cwd='/', timeout=180)


def install_files(index, user):
    ensure_dir(ROOT.parent)
    if not os.path.lexists(ROOT):
        copy = Path(tempfile.mkdtemp(dir=ROOT.parent, prefix='.e025-'))
        shutil.copytree(BASE, copy, dirs_exist_ok=True)
        require(verify(copy) == index, 'Staged E025 verification failed')
        copy.rename(ROOT)
    require(verify(ROOT) == index, 'Different installed E025 build, refusing overwrite')
    migrate('check')
    ensure_dir(Path('/etc/mily-os'))
    run(*PYTHON, ROOT / 'certificates.py', 'sync')
    for name in ('tls-cert.pem', 'tls-key.pem'):
        run('runuser', '-u', USER, '--', '/usr/bin/test', '-r', '/etc/mily-os/e025-tls/current/' + name, cwd='/')
    if not os.path.lexists(DATA):
        DATA.mkdir(mode=0o700)
        os.chown(DATA, user.pw_uid, user.pw_gid)
    st = DATA.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == user.pw_uid and stat.S_IMODE(st.st_mode) == 0o700
            and not os.path.lexists(DATA / 'instance'), 'Existing or unsafe E025 data, refusing overwrite')
    for name in UNIT_FILES:
        path = UNITS / name
        existing = show(name, 'LoadState', 'FragmentPath', 'DropInPaths', 'ActiveState', 'UnitFileState')
        require(existing['ActiveState'] in ('inactive', 'failed') and not existing.get('DropInPaths') and
                (existing['LoadState'] == 'not-found' or
                 (existing['FragmentPath'] == str(path) and existing.get('UnitFileState') in ('disabled', 'static'))),
                'Existing or modified unit ' + name)
        if os.path.lexists(path):
            require(trusted(path).read_bytes() == (ROOT / name).read_bytes(), 'Foreign unit ' + name)
    for name in UNIT_FILES:
        path = UNITS / name
        if not path.exists():
            with path.open('xb') as out:
                out.write((ROOT / name).read_bytes())
                os.fchmod(out.fileno(), 0o644)
    run('systemctl', 'daemon-reload')
    for name in UNIT_FILES:
        entry = show(name, 'LoadState', 'FragmentPath', 'DropInPaths')
        require(entry['LoadState'] == 'loaded' and not entry['DropInPaths'] and
                entry['FragmentPath'] == str(UNITS / name), 'Unexpected loaded unit ' + name)


def identity_ready(log, build):
    ready = False
    for line in log.splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if not isinstance(record, dict):
            continue
        if record.get('event') == 'ready':
            ready = (record.get('identityAvailable') is True and record.get('origin') == ORIGIN and
                     record.get('buildId') == build)
        if record.get('event') == 'identity_unavailable':
            ready = False
    return ready


def healthy(index, timeout=35):
    until = time.monotonic() + timeout
    while True:
        props = show(SERVICE, 'ActiveState', 'InvocationID', 'MainPID', 'MemoryCurrent', 'NRestarts')
        invocation = props.get('InvocationID', '')
        if props['ActiveState'] == 'active' and re.fullmatch('[0-9a-f]{32}', invocation):
            log = output('journalctl', '-b', '--no-pager', '-o', 'cat', '_SYSTEMD_INVOCATION_ID=' + invocation)
            if identity_ready(log, index['buildId']):
                bound = output('ss', '-H', '-ltn', '( sport = :8447 or sport = :3011 )')
                require(sorted(row.split()[3] for row in bound.splitlines()) ==
                        ['0.0.0.0:8447', '127.0.0.1:3011'], 'Unexpected public/internal listeners')
                code = output('curl', '-q', '--noproxy', '*', '--resolve', HOST + ':8447:127.0.0.1',
                              '--max-time', '10', '-fsS', '-o', '/dev/null', '-w', '%{http_code}', ORIGIN + '/')
                require(code == '200' and show(SERVICE, 'InvocationID').get('InvocationID') == invocation,
                        'HTTPS verification or stable service check failed')
                emit(releaseId=index['releaseId'], service=props, origin=ORIGIN, https=200, identityReady=True,
                     publicReachability='not_checked', login='not_checked', capacityValidated=False)
                return
        if time.monotonic() >= until:
            emit(service=props)
            raise RuntimeError('Service or identity did not become ready')
        time.sleep(1)


def record(index, phase):
    with tempfile.NamedTemporaryFile(mode='w', dir=ROOT.parent, delete=False) as f:
        json.dump({'releaseId': index['releaseId'], 'phase': phase}, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, STATE)


def stop_new(index):
    run('systemctl', 'disable', '--now', SERVICE, TIMER)
    run('systemctl', 'stop', UNIT_FILES[2])
    free(3011)
    migrate('rollback')
    record(index, 'rolled_back')
    emit(restored='E024', retainedE025=True, previousService='stopped')


def recover_previous():
    if not previous_live():
        free(3011)
        # The old foreground helper may still be finishing its last sample.
        with trusted(Path('/run/lock/mily-platform-e024.lock')).open('rb') as prior_lock:
            for attempt in range(60):
                try:
                    fcntl.flock(prior_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    require(attempt < 59, 'E024 supervisor has not released its lock')
                    time.sleep(0.5)
        run('systemd-run', '--unit=mily-e024-recovery-' + str(time.time_ns()), '--collect',
            '--working-directory=' + str(HELPER.parent), '--', *PYTHON, HELPER, 'start')
        for _ in range(15):
            time.sleep(1)
            if show(OLD, 'ActiveState')['ActiveState'] == 'active' and previous_live():
                emit(recovery='E024 trial active', login='not_checked')
                return
        raise RuntimeError('E024 recovery needs operator inspection')


def apply(index, user):
    free(8447)
    preflight()
    live = previous_live()
    if not live:
        free(3011)
    install_files(index, user)
    require(previous_live() == live, 'Previous unit changed, retry preflight')
    record(index, 'switching')
    try:
        if live:
            run('systemctl', 'stop', OLD)
        free(3011)
        migrate('forward')
        record(index, 'starting')
        run('systemctl', 'start', SERVICE)
        healthy(index)
        run('systemctl', 'enable', SERVICE)
        run('systemctl', 'enable', '--now', TIMER)
        record(index, 'active')
        emit(installed=True, autostart=True, renewalSyncTimer=True)
    except BaseException:
        if os.path.lexists(DATA / 'instance'):
            stop_new(index)
        else:
            STATE.unlink()
        if live:
            recover_previous()
        raise


def main():
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LANG='C.UTF-8', SYSTEMD_PAGER='cat')
    action, = sys.argv[1:]
    require(action in ('status', 'check', 'apply', 'rollback', 'rearm'), 'Use status, check, apply, rollback or rearm')
    user = host_check()
    index = verify(BASE)
    with open('/run/mily-platform-e025.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if action == 'check':
            preflight()
            emit(previousRunning=previous_live())
            return
        phase = None
        if os.path.lexists(STATE):
            state = json.loads(trusted(STATE).read_text())
            require(state['releaseId'] == index['releaseId'] and verify(ROOT) == index, 'Transition release mismatch')
            phase = state['phase']
        if action == 'status' or (action == 'apply' and phase == 'active'):
            emit(phase=phase, timer=show(TIMER, 'ActiveState', 'UnitFileState'))
            healthy(index, timeout=2)
        elif action == 'rollback':
            require(phase in ('active', 'starting', 'switching') and not previous_live()
                    and os.path.lexists(DATA / 'instance'), 'Unsafe rollback state')
            stop_new(index)
        elif action == 'rearm':
            require(phase in ('rolled_back', 'switching') and
                    all(show(unit, 'ActiveState')['ActiveState'] in ('inactive', 'failed') for unit in UNIT_FILES),
                    'Only a stopped and rolled-back or interrupted upgrade can be rearmed')
            migrate('check')
            if os.path.lexists(DATA / 'instance'):
                require(phase == 'rolled_back', 'Use rollback to preserve the migrated instance first')
                migrate('archive')
            STATE.unlink()
            emit(rearmed=True, next='apply')
        else:
            require(phase is None, 'Existing transition preserved, inspect before retrying')
            apply(index, user)


if __name__ == '__main__':
    try:
        for sig in (signal.SIGHUP, signal.SIGTERM):
            signal.signal(sig, lambda *_: sys.exit(1))
        main()
    except (RuntimeError, OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        sys.exit('E025 stopped: ' + str(error))
