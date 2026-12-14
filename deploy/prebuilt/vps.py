#!/usr/bin/env python3
"""E024 local operator helper; never a remote agent or arbitrary command runner.

Only Debian 12/systemd/cgroup-v2 is supported. A foreground watcher owns one
bounded transient unit; exiting the watcher stops that unit, never other services.
"""
import argparse
import fcntl
import json
import math
import os
from pathlib import Path
import pwd
import re
import signal
import stat
import subprocess
import sys
import time
import uuid

BASE = Path('/srv/mily-platform-e024')
INPUT = BASE / 'input'
PREFIX = BASE / 'current'
LOGS = Path('/var/log/mily-platform-e024')
LOCK = Path('/run/lock/mily-platform-e024.lock')
CGROUP = Path('/sys/fs/cgroup')
ACCOUNT = 'mily-platform'
UNIT_PREFIX = 'mily-platform-e024-'
PHASES = ('install', 'enrollment', 'init', 'run')
MIB = 1024 * 1024
MAX_SECONDS = 3600
# This literal is extracted from the verified helper by the isolated runtime
# test. Execute it as the service user, before the application allocates memory;
# the flag survives fork/exec and Python is replaced, not kept as a supervisor.
TRIAL_EXEC = """import ctypes, os, sys
def refuse():
    raise SystemExit('E024 process memory policy refused')
if sys.platform != 'linux' or os.geteuid() == 0 or len(sys.argv) < 2:
    refuse()
if not os.path.isabs(sys.argv[1]):
    refuse()
try:
    prctl = ctypes.CDLL(None, use_errno=True).prctl
    prctl.argtypes = [ctypes.c_int] + [ctypes.c_ulong] * 4
    prctl.restype = ctypes.c_int
    if prctl(41, 1, 0, 0, 0) != 0 or prctl(42, 0, 0, 0, 0) != 1:
        refuse()
except (AttributeError, OSError):
    refuse()
os.execv(sys.argv[1], sys.argv[1:])
"""
PROPERTIES = {
    'MemoryAccounting': 'yes', 'MemoryHigh': '512M', 'MemoryMax': '512M',
    'MemorySwapMax': '512M', 'CPUQuota': '100%', 'TasksMax': '256',
    'Restart': 'no', 'RuntimeMaxSec': str(MAX_SECONDS), 'TimeoutStopSec': '15',
    'KillMode': 'control-group', 'OOMPolicy': 'stop', 'UMask': '0077',
    'NoNewPrivileges': 'yes', 'PrivateTmp': 'yes', 'ProtectSystem': 'strict',
    'ProtectHome': 'read-only', 'ProtectControlGroups': 'yes',
    'ProtectKernelTunables': 'yes', 'ProtectKernelModules': 'yes',
    'RestrictSUIDSGID': 'yes', 'LockPersonality': 'yes',
    'CapabilityBoundingSet': '', 'RestrictAddressFamilies': 'AF_UNIX AF_INET AF_INET6',
}
SHOW_KEYS = ('LoadState', 'ActiveState', 'SubState', 'Result', 'ExecMainCode',
             'ExecMainStatus', 'MainPID', 'ControlGroup', 'Description', 'Transient')


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def read(path):
    return Path(path).read_text(encoding='utf-8')


def safe_path(value, *, exists=True):
    p = Path(value)
    require(str(p) == str(value) and p.is_absolute() and str(p) != '/' and
            re.fullmatch(r'/[A-Za-z0-9_./-]+', str(p)) and
            not any(part in ('.', '..') for part in str(value).split('/')),
            'Real absolute path without spaces required')
    require(p.resolve(strict=exists) == p, 'Symlink path refused')
    return p


def owned_path(value, uid, *, directory=False, private=False, under=BASE):
    p = safe_path(value)
    require(p == under or under in p.parents, 'Path is outside the E024 directory')
    s = p.lstat()
    require(s.st_uid == uid and not s.st_mode & 0o022, 'Expected service-owned path, not group/world writable')
    require(stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode), 'Unexpected file type')
    if private:
        require(not s.st_mode & 0o077, 'Private service-owned file/directory required')
    return p


def unit_name(phase):
    require(phase in PHASES, 'Unsupported phase')
    return UNIT_PREFIX + phase + '.service'


def validate_unit(unit):
    require(unit in tuple(unit_name(p) for p in PHASES), 'Only this E024 helper owns that unit')
    return unit


def systemctl_args(action, unit):
    require(action in ('show', 'stop', 'reset-failed'), 'Unsupported systemctl operation')
    validate_unit(unit)
    args = ['/usr/bin/systemctl', action, unit, '--no-pager']
    if action == 'show':
        args += ['--all', '--property=' + ','.join(SHOW_KEYS)]
    return args


def systemctl_show(unit, runner=subprocess.run):
    result = runner(systemctl_args('show', unit), text=True, capture_output=True, timeout=10)
    fields = dict(line.split('=', 1) for line in result.stdout.splitlines() if '=' in line)
    require(result.returncode == 0 or (result.returncode in (1, 4) and fields.get('LoadState') == 'not-found'),
            'Cannot read systemd unit state')
    require(all(k in fields for k in SHOW_KEYS), 'Incomplete systemd unit state')
    return fields


def stop_unit(unit, runner=subprocess.run):
    result = runner(systemctl_args('stop', unit), text=True, capture_output=True, timeout=25)
    require(result.returncode == 0, 'Could not stop the E024 unit; inspect systemctl status')


def parse_nonnegative(value, label):
    require(re.fullmatch(r'[0-9]+', value.strip()), 'Missing/invalid ' + label)
    return int(value.strip())


def key_values(text, required, label):
    result = {}
    for line in text.splitlines():
        fields = line.split()
        require(len(fields) == 2 and fields[0] not in result, 'Invalid ' + label)
        result[fields[0]] = parse_nonnegative(fields[1], label)
    require(all(k in result for k in required), 'Incomplete ' + label)
    return result


def pressure(text):
    lines = [line.split() for line in text.splitlines() if line.startswith('full ')]
    require(len(lines) == 1, 'Missing/duplicate PSI full evidence')
    fields = {}
    for item in lines[0][1:]:
        pair = item.split('=')
        require(len(pair) == 2 and pair[0] not in fields, 'Invalid PSI fields')
        fields[pair[0]] = pair[1]
    try:
        value = float(fields['avg10'])
    except (ValueError, KeyError):
        raise RuntimeError('Invalid PSI avg10') from None
    require(math.isfinite(value) and 0 <= value <= 100, 'Invalid PSI avg10')
    return value


def host_sample(reader=read):
    info = reader('/proc/meminfo')
    values = {}
    for key in ('MemTotal', 'MemAvailable', 'SwapFree'):
        hits = re.findall(r'^' + key + r':\s+([0-9]+)\s+kB\s*$', info, re.M)
        require(len(hits) == 1, 'Missing/duplicate ' + key)
        values[key] = int(hits[0]) * 1024
    require(0 <= values['MemAvailable'] <= values['MemTotal'], 'Invalid host memory')
    vm = key_values(reader('/proc/vmstat'), ('pswpin', 'pswpout'), 'vmstat')
    return {'totalBytes': values['MemTotal'], 'availableBytes': values['MemAvailable'],
            'swapFreeBytes': values['SwapFree'], 'memoryFullAvg10': pressure(reader('/proc/pressure/memory')),
            'ioFullAvg10': pressure(reader('/proc/pressure/io')), 'swapInPages': vm['pswpin'],
            'swapOutPages': vm['pswpout']}


def admission(host):
    require(host['totalBytes'] >= 900 * MIB, 'Host physical memory below 900 MiB')
    require(host['availableBytes'] >= 256 * MIB, 'Host available memory below 256 MiB')
    require(host['swapFreeBytes'] >= 256 * MIB, 'Host free Swap below 256 MiB')
    require(host['memoryFullAvg10'] < 20 and host['ioFullAvg10'] < 20,
            'Host already under sustained memory/IO pressure')


def group_sample(unit, control_group, reader=read):
    validate_unit(unit)
    require(control_group == '/system.slice/' + unit, 'Unexpected service cgroup; refusing unrelated group')
    root = str(CGROUP) + control_group
    n = lambda name: parse_nonnegative(reader(root + '/' + name), name)
    require(n('memory.max') == 512 * MIB, 'E024 memory.max is not 512 MiB')
    require(n('memory.high') == 512 * MIB, 'E024 memory.high is not 512 MiB')
    require(n('memory.swap.max') == 512 * MIB, 'E024 memory.swap.max is not 512 MiB')
    require(n('pids.max') == 256, 'E024 pids.max is not 256')
    cpu = reader(root + '/cpu.max').split()
    require(len(cpu) == 2 and cpu[0].isdigit() and cpu[1].isdigit() and
            int(cpu[1]) > 0 and int(cpu[0]) == int(cpu[1]), 'E024 cpu.max is not 100%')
    events = key_values(reader(root + '/memory.events'), ('oom', 'oom_kill', 'max', 'high'), 'memory.events')
    swap_events = key_values(reader(root + '/memory.swap.events'), ('high', 'max', 'fail'), 'memory.swap.events')
    return {'path': control_group, 'currentBytes': n('memory.current'), 'peakBytes': n('memory.peak'),
            'swapBytes': n('memory.swap.current'), 'events': events, 'swapEvents': swap_events,
            'memoryFullAvg10': pressure(reader(root + '/memory.pressure')),
            'ioFullAvg10': pressure(reader(root + '/io.pressure')), 'limitsVerified': True}


def swap_counters(group):
    counters = group.get('swapEvents')
    require(isinstance(counters, dict) and all(type(counters.get(key)) is int and counters[key] >= 0
            for key in ('high', 'max', 'fail')), 'Missing/invalid Swap event evidence')
    return {key: counters[key] for key in ('high', 'max', 'fail')}


class Watch:
    def __init__(self, host, group, at, page_size=4096):
        self.initial = group
        self.last_host, self.last_at = host, at
        self.low = self.pressured = self.swap_busy = 0
        self.page_size = page_size
        self.last_swap_events = swap_counters(group)

    def observe(self, host, group, at):
        for name in ('oom', 'oom_kill'):
            require(group['events'][name] >= self.initial['events'][name], 'OOM counter decreased')
            require(group['events'][name] == 0, 'E024 service reported OOM')
        current_swap_events = swap_counters(group)
        require(all(current_swap_events[key] >= self.last_swap_events[key] for key in current_swap_events),
                'Swap event counter decreased')
        swap_failure_delta = current_swap_events['fail'] - self.last_swap_events['fail']
        # Linux THP swap fallback can increment fail despite successful fallback.
        # The authorized field profile records this evidence; OOM and sustained
        # host pressure/low headroom/swap traffic still stop the current unit.
        self.last_swap_events = current_swap_events
        self.low = self.low + 1 if host['availableBytes'] < 96 * MIB else 0
        busy = max(host['memoryFullAvg10'], host['ioFullAvg10'], group['memoryFullAvg10'], group['ioFullAvg10']) >= 20
        self.pressured = self.pressured + 1 if busy else 0
        elapsed = at - self.last_at
        require(elapsed > 0, 'Non-increasing sample time')
        deltas = [host[key] - self.last_host[key] for key in ('swapInPages', 'swapOutPages')]
        require(all(delta >= 0 for delta in deltas), 'Host Swap counters decreased')
        pages = sum(deltas)
        rate = pages * self.page_size / elapsed
        self.swap_busy = self.swap_busy + 1 if rate >= 64 * MIB else 0
        self.last_host, self.last_at = host, at
        require(self.low < 3, 'Host available memory stayed below 96 MiB')
        require(self.pressured < 3, 'Sustained memory/IO pressure')
        require(self.swap_busy < 3, 'Sustained Swap traffic above 64 MiB/s')
        return {'hostAvailableBytes': host['availableBytes'], 'serviceCurrentBytes': group['currentBytes'],
                'servicePeakBytes': group['peakBytes'], 'serviceSwapBytes': group['swapBytes'],
                'swapTrafficBytesPerSecond': round(rate), 'events': group['events'], 'swapEvents': group['swapEvents'],
                'swapFailuresObserved': current_swap_events['fail'] > 0,
                'swapFailureCount': current_swap_events['fail'], 'swapFailureDelta': swap_failure_delta,
                'swapFailurePolicy': 'diagnostic-only',
                'hostMemoryFullAvg10': host['memoryFullAvg10'], 'hostIOFullAvg10': host['ioFullAvg10'],
                'serviceMemoryFullAvg10': group['memoryFullAvg10'], 'serviceIOFullAvg10': group['ioFullAvg10']}


def identity():
    account = pwd.getpwnam(ACCOUNT)
    require(account.pw_uid > 0 and account.pw_gid > 0, 'Dedicated non-root user/group required')
    return account


def check_machine():
    require(os.geteuid() == 0, 'Run the operator helper as root; service processes use mily-platform')
    require(sys.platform == 'linux' and os.uname().machine == 'x86_64', 'Debian 12 amd64 required')
    os_release = dict(line.split('=', 1) for line in read('/etc/os-release').splitlines() if '=' in line)
    require(os_release.get('ID', '').strip('"') == 'debian' and
            os_release.get('VERSION_ID', '').strip('"') == '12', 'Debian 12 required')
    require(read('/proc/1/comm').strip() == 'systemd', 'systemd must be PID 1')
    require((CGROUP / 'cgroup.controllers').is_file() and 'memory' in read(CGROUP / 'cgroup.controllers').split(),
            'cgroup v2 memory controller required')
    require(any(' - cgroup2 ' in line and line.split()[4] == str(CGROUP) and line.split()[3] == '/'
                for line in read('/proc/self/mountinfo').splitlines()), 'Native cgroup-v2 mount required')


def make_private_dir(path, uid, gid):
    safe_path(str(path), exists=False)
    if path.exists():
        owned_path(str(path), uid, directory=True, private=True, under=path)
        return
    path.mkdir(mode=0o700)
    # INPUT has a service-owned parent: never follow a replacement symlink while
    # changing ownership as root. fchown affects only the opened directory.
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fchown(fd, uid, gid)
    finally:
        os.close(fd)


def prepare():
    try:
        account = identity()
    except KeyError:
        subprocess.run(['/usr/sbin/useradd', '--system', '--user-group', '--home-dir', str(BASE),
                        '--shell', '/usr/sbin/nologin', ACCOUNT], check=True)
        account = identity()
    make_private_dir(BASE, account.pw_uid, account.pw_gid)
    make_private_dir(INPUT, account.pw_uid, account.pw_gid)
    emit({'prepared': True, 'user': ACCOUNT, 'input': str(INPUT), 'prefix': str(PREFIX),
          'existingInstanceModified': False})


def validate_install(package, public_key, uid):
    package = owned_path(package, uid, directory=True, under=INPUT)
    public_key = owned_path(public_key, uid, under=INPUT)
    require(not PREFIX.exists(), 'Installation already exists; choose recovery, never overwrite')
    for entry in package.rglob('*'):
        owned_path(str(entry), uid, directory=entry.is_dir(), under=INPUT)
    manifest = json.loads(read(package / 'kit.json'))
    require(manifest.get('version') == '0.1.0-alpha.1-test.e024' and
            manifest.get('role') == 'platform' and manifest.get('resourceProfile') == 'e024-small-vps-trial',
            'Expected the E024 prebuilt trial package')
    owned_path(str(package / 'install.sh'), uid, under=INPUT)
    return [str(package / 'install.sh'), str(PREFIX), str(public_key)]


def operation(phase, args, uid):
    owned_path(str(BASE), uid, directory=True, private=True)
    owned_path(str(INPUT), uid, directory=True, private=True)
    if phase == 'install':
        return validate_install(args.package, args.public_key, uid)
    owned_path(str(PREFIX), uid, directory=True, private=True)
    ctl = owned_path(str(PREFIX / 'milyctl'), uid)
    if phase == 'enrollment':
        require(sys.stdin.isatty() and sys.stdout.isatty(), 'Enrollment requires an interactive terminal')
        require(re.fullmatch(r'[a-z][a-z0-9_]{0,127}', args.username), 'Invalid username')
        require(all(re.fullmatch(r'[a-z][a-z0-9-]{0,63}', s) for s in (args.business, args.environment)), 'Invalid scope')
        require(not (INPUT / 'enrollment.json').exists(), 'Enrollment already exists; never overwrite')
        return [str(ctl), 'enrollment', args.username, args.business, args.environment, str(INPUT / 'enrollment.json')]
    if phase == 'init':
        require(not (PREFIX / 'instance').exists(), 'Instance already exists; preserve it for diagnosis')
        files = [owned_path(str(INPUT / f), uid, private=f in ('enrollment.json', 'tls-key.pem'), under=INPUT)
                 for f in ('site.json', 'enrollment.json', 'tls-key.pem', 'tls-cert.pem')]
        site = json.loads(read(files[0]))
        require(site.get('listenHost') == '127.0.0.1', 'Trial must bind HTTPS to loopback')
        return [str(ctl), 'init-platform', *map(str, files)]
    require(phase == 'run', 'Unsupported operation')
    config = json.loads(read(owned_path(str(PREFIX / 'instance/config.json'), uid, private=True)))
    require(config.get('listenHost') == '127.0.0.1', 'Trial must bind HTTPS to loopback')
    return [str(ctl), 'run']


def run_args(phase, command, uid, gid, marker):
    require(re.fullmatch(r'Mily E024 watched [a-f0-9]{32}', marker), 'Invalid operation marker')
    require(all(type(value) is int and value > 0 for value in (uid, gid)), 'Non-root numeric user/group required')
    require(isinstance(command, list) and command and
            all(isinstance(value, str) and '\0' not in value for value in command) and
            os.path.isabs(command[0]), 'Absolute executable and argument list required')
    args = ['/usr/bin/systemd-run', '--unit=' + unit_name(phase), '--service-type=exec', '--wait',
            '--uid=' + str(uid), '--gid=' + str(gid), '--working-directory=' + str(BASE), '--description=' + marker]
    args.append('--pty' if phase == 'enrollment' else '--pipe')
    for key, value in PROPERTIES.items():
        args += ['--property=' + key + '=' + value]
    args += ['--property=ReadWritePaths=' + str(BASE), '--setenv=PATH=/usr/bin:/bin', '--setenv=LANG=C.UTF-8', '--']
    return args + ['/usr/bin/python3', '-c', TRIAL_EXEC] + command


def emit(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


def completion(phase, state, code, elapsed, observed):
    require(observed, 'Command ended without observed resource controls; no success evidence')
    if phase == 'run' and state['Result'] == 'timeout' and elapsed >= MAX_SECONDS - 5:
        return 'trial_deadline'
    require(code == 0 and state['Result'] in ('success', '') and state['ExecMainStatus'] == '0',
            'E024 phase failed; inspect the report and service output')
    return 'completed'


def ensure_inactive(unit):
    state = systemctl_show(unit)
    require(state['LoadState'] == 'not-found' or
            (state['Transient'] == 'yes' and state['Description'].startswith('Mily E024 watched ')),
            'Existing unit is not owned by this helper; it will not be replaced')
    require(state['ActiveState'] in ('inactive', 'failed'), 'E024 unit already active; inspect it before retrying')
    if state['ActiveState'] == 'failed':
        subprocess.run(systemctl_args('reset-failed', unit), check=True, capture_output=True)
    return state


def bounded(phase, args):
    account = identity()
    command = operation(phase, args, account.pw_uid)
    baseline = host_sample()
    admission(baseline)
    # A root-owned mutex serializes setup and service phases. Status/stop do not
    # acquire it, so a second SSH terminal can inspect or end a watched service.
    fd = os.open(LOCK, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    lock = os.fdopen(fd, 'w')
    require(os.fstat(fd).st_uid == 0 and not os.fstat(fd).st_mode & 0o077, 'Invalid helper lock ownership/mode')
    fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    for p in PHASES:
        ensure_inactive(unit_name(p))
    make_private_dir(LOGS, 0, 0)
    report_path = LOGS / (time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + phase + '-' + str(os.getpid()) + '.jsonl')
    report = report_path.open('x', encoding='utf-8')
    os.chmod(report_path, 0o600)
    def log(value):
        report.write(json.dumps({'atUnixSeconds': round(time.time(), 3), **value}) + '\n')
        report.flush()
    unit = unit_name(phase)
    marker = 'Mily E024 watched ' + uuid.uuid4().hex
    child = None
    observed, watcher, last_group = False, None, None
    started = time.monotonic()
    error = None
    try:
        log({'event': 'begin', 'phase': phase, 'unit': unit, 'host': baseline, 'capacityValidated': False})
        child = subprocess.Popen(run_args(phase, command, account.pw_uid, account.pw_gid, marker))
        while True:
            now = time.monotonic()
            state = systemctl_show(unit)
            if state['LoadState'] != 'not-found':
                require(state['Description'] == marker and state['Transient'] == 'yes', 'Unit ownership changed during the operation')
            if state['ControlGroup'] and state['ActiveState'] in ('activating', 'active', 'deactivating'):
                try:
                    group = group_sample(unit, state['ControlGroup'])
                except FileNotFoundError:
                    # Re-read state only for the normal cgroup teardown race.
                    state = systemctl_show(unit)
                    if state['ActiveState'] not in ('inactive', 'failed'):
                        raise
                else:
                    host = host_sample()
                    if watcher is None:
                        watcher = Watch(host, group, now - 0.001, os.sysconf('SC_PAGE_SIZE'))
                    sample = watcher.observe(host, group, now)
                    observed, last_group = True, group
                    log({'event': 'sample', **sample})
            code = child.poll()
            if code is not None:
                event = completion(phase, state, code, now - started, observed)
                log({'event': event, 'phase': phase, 'exitCode': code, 'lastGroup': last_group,
                     'liveHealth': 'not_checked', 'capacityValidated': False})
                break
            if now - started >= MAX_SECONDS:
                stop_unit(unit)
                log({'event': 'trial_deadline', 'elapsedSeconds': round(now - started), 'phase': phase,
                     'liveHealth': 'not_checked', 'capacityValidated': False})
                require(phase == 'run' and observed, 'Setup exceeded the 60-minute deadline')
                break
            require(observed or now - started < 30, 'Service did not expose resource controls within 30 seconds')
            time.sleep(2 if observed else 0.1)
    except BaseException as e:
        error = e
        log({'event': 'stopped', 'reason': 'operator_interrupt' if isinstance(e, KeyboardInterrupt) else str(e),
             'phase': phase, 'capacityValidated': False})
    finally:
        try:
            state = systemctl_show(unit)
            if state['ActiveState'] not in ('inactive', 'failed') and state['Description'] == marker and state['Transient'] == 'yes':
                stop_unit(unit)
            if child is not None:
                child.wait(timeout=25)
        except Exception as cleanup:
            log({'event': 'cleanup_error', 'reason': str(cleanup)})
            if error is None:
                error = cleanup
        log({'event': 'finished', 'phase': phase, 'resourceSamplesObserved': observed, 'capacityValidated': False})
        report.close()
        lock.close()
        emit({'phase': phase, 'report': str(report_path), 'resourceSamplesObserved': observed,
              'liveHealth': 'not_checked', 'capacityValidated': False})
    if error:
        raise error


def status():
    rows = []
    for phase in PHASES:
        unit = unit_name(phase)
        state = systemctl_show(unit)
        row = {'phase': phase, 'unit': unit, 'systemd': state, 'liveHealth': 'not_checked'}
        if state['ActiveState'] in ('active', 'activating'):
            try:
                row['resources'] = group_sample(unit, state['ControlGroup'])
            except (RuntimeError, OSError, ValueError) as e:
                row['resourceStatus'] = 'unknown'
                row['error'] = str(e)
        rows.append(row)
    emit({'phases': rows, 'host': host_sample(), 'capacityValidated': False,
          'note': 'Process state is not login/identity/collector health; verify those separately.'})


def parser():
    p = argparse.ArgumentParser(description='E024 prebuilt service: bounded local VPS operations')
    sub = p.add_subparsers(dest='action', required=True)
    for name in ('prepare', 'init', 'start', 'status', 'stop'):
        sub.add_parser(name)
    install = sub.add_parser('install')
    install.add_argument('package')
    install.add_argument('public_key')
    enroll = sub.add_parser('enrollment')
    enroll.add_argument('username')
    enroll.add_argument('business')
    enroll.add_argument('environment')
    return p


def install_signal_handlers():
    def interrupted(*_):
        raise KeyboardInterrupt()
    for number in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, interrupted)


def main():
    os.umask(0o077)
    args = parser().parse_args()
    check_machine()
    install_signal_handlers()
    if args.action == 'prepare':
        prepare()
    elif args.action == 'status':
        status()
    elif args.action == 'stop':
        # Stop only this helper's run phase. Setup is cancelled by Ctrl-C in its
        # owning terminal, avoiding unrelated installation interruption.
        state = systemctl_show(unit_name('run'))
        require(state['LoadState'] == 'not-found' or
                (state['Transient'] == 'yes' and state['Description'].startswith('Mily E024 watched ')),
                'Unit is not owned by this helper; stop refused')
        if state['LoadState'] != 'not-found':
            stop_unit(unit_name('run'))
        emit({'stopped': unit_name('run'), 'dataRetained': True})
    else:
        bounded('run' if args.action == 'start' else args.action, args)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('E024 operation interrupted; inspect its report.', file=sys.stderr)
        sys.exit(130)
    except Exception as error:
        print('E024 refused: ' + str(error), file=sys.stderr)
        sys.exit(1)
