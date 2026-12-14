#!/usr/bin/env python3
"""Native VM controller for QEMU application processes in one bounded container.

Enter only its network namespace with nsenter; keep this controller outside its
cgroup and mount namespace. Never use this fixture against a user VPS.
"""
import datetime
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import signal
import ssl
import stat
import subprocess
import sys
import threading
import time

MIB = 1024 * 1024
ORIGIN = 'https://127.0.0.1:18443'
PREFIX = '/lab/installed'
CTL = PREFIX + '/milyctl'
PACKAGE = '/input/package'
DOCKER = ['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock']
ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'HOME': '/root'}


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def membership(pid):
    paths = [line[3:] for line in Path('/proc/' + str(pid) + '/cgroup').read_text().splitlines() if line.startswith('0::')]
    check(len(paths) == 1 and paths[0].startswith('/') and '..' not in paths[0].split('/'), 'Invalid cgroup membership')
    return paths[0]


def process_info(pid):
    status = Path('/proc/' + str(pid) + '/status').read_text()
    nspid = re.findall(r'^NSpid:\s+([0-9\s]+)$', status, re.M)
    ppid = re.findall(r'^PPid:\s+(\d+)$', status, re.M)
    rss = re.findall(r'^VmRSS:\s+(\d+)\s+kB$', status, re.M)
    check(len(nspid) == 1 and len(ppid) == 1, 'PID namespace evidence unavailable')
    fields = Path('/proc/' + str(pid) + '/stat').read_text().rsplit(') ', 1)[1].split()
    return {'pid': pid, 'start': int(fields[19]), 'parent': int(ppid[0]),
            'inner': int(nspid[0].split()[-1]), 'rss': int(rss[0]) * 1024 if rss else None,
            'thpEnabled': int(re.search(r'^THP_enabled:\s+([01])$', status, re.M)[1]) if re.search(r'^THP_enabled:\s+([01])$', status, re.M) else None}


def clues(data):
    text = data.decode(errors='replace') if isinstance(data, bytes) else str(data)
    patterns = {'process_page_policy': r'E024 process memory policy refused', 'memory_admission': r'admission|Insufficient host memory', 'timeout': r'timed out|timeout|deadline',
                'signature': r'signature|checksum|inventory mismatch', 'exists': r'EEXIST|already exists',
                'access_denied': r'EACCES|EPERM|permission denied', 'missing_file': r'ENOENT|module not found',
                'heap_exhausted': r'out of memory|heap limit|allocation failed', 'port_conflict': r'EADDRINUSE|port unavailable'}
    return {'stderrBytes': len(text.encode()), 'clues': [k for k, p in patterns.items() if re.search(p, text, re.I)], 'rawStderrOmitted': True}


class Suite:
    def __init__(self, stage, container, pid, ident, wrapper):
        check(stage in ('install', 'initialize', 'serve'), 'Unsupported stage')
        check(re.fullmatch(r'mily-e024-[A-Za-z0-9-]+', container), 'Unexpected fixture container name')
        check(re.fullmatch(r'[a-f0-9]{64}', ident), 'Full Docker container ID required')
        check(os.geteuid() == 0 and sys.platform == 'linux', 'Native VM root fixture required')
        check(os.uname().machine == 'aarch64', 'Controller must be native aarch64 in the dedicated VM')
        self.stage, self.container, self.pid, self.ident = stage, container, pid, ident
        wrapper = Path(wrapper)
        check(wrapper == Path(__file__).resolve().parent / 'trial-exec.json' and wrapper.lstat().st_uid == 0 and not wrapper.lstat().st_mode & 0o077, 'Private trusted wrapper required')
        self.exec_code = json.loads(wrapper.read_text())
        check(isinstance(self.exec_code, str) and 0 < len(self.exec_code) <= 8192, 'Invalid signed execution wrapper')
        self.exec_prefix = ['/usr/bin/python3.12', '-c', self.exec_code]
        self.group_path = membership(pid)
        check(any(p == ident or p == 'docker-' + ident + '.scope' for p in self.group_path.split('/')), 'PID cgroup does not match full container ID')
        check(membership(os.getpid()) != self.group_path and not membership(os.getpid()).startswith(self.group_path + '/'), 'Controller must stay outside the workload cgroup')
        self.group = Path('/sys/fs/cgroup') / self.group_path.lstrip('/')
        self.lab = Path('/proc/' + str(pid) + '/root/lab')
        check(self.lab.is_dir() and self.lab.stat().st_uid == 1000, 'Expected fixture-owned lab volume')
        self.fallback = Path(__file__).resolve().parent / ('external-' + stage + '-' + ident)
        self.fallback.mkdir(mode=0o700)
        self.validate_container()
        self.controls = self.read_controls()
        self.baseline = self.members()
        self.baseline_thp_faults = self.table('memory.stat').get('thp_fault_alloc')
        check(self.baseline_thp_faults == 0, 'Baseline fixture must not allocate transparent huge pages')
        self.service = None
        self.cookie = None
        self.start_count = 0
        self.http_count = 0
        self.identity_lost = False
        self.events = []
        self.diagnostics = []
        self.log_lock = threading.Lock()
        self.report = {'kind': 'prebuilt-platform-external-controller-stage', 'stage': stage, 'passed': False,
                       'controller': 'native-aarch64-python-outside-workload-cgroup', 'tests': [], 'samples': [],
                       'nativeVPS': False, 'capacityValidated': False, 'applicationExecution': 'Linux amd64 under QEMU',
                       'controllerInWorkloadCgroup': False, 'controls': self.controls, 'startedAt': now(),
                       'workloadLauncher': 'native aarch64 Python 3.12 fixture executing the signed policy inside the workload cgroup before exec of amd64 QEMU application',
                       'trialExecSha256': hashlib.sha256(self.exec_code.encode()).hexdigest(),
                       'baselineTHPFaultAlloc': self.baseline_thp_faults,
                       'limitations': ['Synthetic loopback data; no application systemd PID1 or native VPS capacity acceptance.']}
        self.log_path = self.lab / ('memory-' + stage + '.log')
        self.log_file = os.fdopen(self.new_file(self.log_path), 'w')
        for name in ('memory-' + stage + '.json', 'metrics-' + stage + '.json'):
            check(not (self.lab / name).exists() and not (self.lab / name).is_symlink(), 'Prior stage report must not be overwritten')

    def new_file(self, path):
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        os.fchown(fd, 1000, 1000)
        return fd

    def write_input(self, name, value):
        check(re.fullmatch(r'[a-z0-9.-]+', name), 'Fixture file name required')
        with os.fdopen(self.new_file(self.lab / name), 'w') as output:
            output.write(value if isinstance(value, str) else json.dumps(value) + '\n')

    def log(self, **value):
        with self.log_lock:
            self.log_file.write(json.dumps({'time': now(), **value}) + '\n')
            self.log_file.flush()

    def docker(self, args, timeout=20):
        return subprocess.run(DOCKER + args, env=ENV, capture_output=True, timeout=timeout, check=True)

    def validate_container(self):
        state = json.loads(self.docker(['inspect', self.container]).stdout)[0]
        check(state['Id'] == self.ident and state['State']['Running'] and state['State']['Pid'] == self.pid, 'Container identity or PID changed')
        check(membership(self.pid) == self.group_path, 'Container cgroup changed')
        return state

    def number(self, name):
        raw = (self.group / name).read_text().strip()
        check(re.fullmatch(r'\d+', raw), 'Missing numeric cgroup evidence: ' + name)
        return int(raw)

    def table(self, name):
        pairs = [line.split() for line in (self.group / name).read_text().splitlines()]
        check(all(len(p) == 2 and p[1].isdigit() for p in pairs) and len({p[0] for p in pairs}) == len(pairs), 'Invalid cgroup table: ' + name)
        return {k: int(v) for k, v in pairs}

    def read_controls(self):
        controls = {n: self.number(n) for n in ('memory.high', 'memory.max', 'memory.swap.max', 'pids.max')}
        cpu = (self.group / 'cpu.max').read_text().split()
        check(len(cpu) == 2 and all(p.isdigit() for p in cpu) and int(cpu[1]) > 0 and int(cpu[0]) == int(cpu[1]), 'CPU quota is not 100%')
        controls['cpu.max'] = ' '.join(cpu)
        check(controls['memory.high'] == 512 * MIB and controls['memory.max'] == 512 * MIB and controls['memory.swap.max'] == 512 * MIB and controls['pids.max'] == 256, 'Trial cgroup controls differ from the signed profile')
        return controls

    def members(self):
        found = {}
        for value in (self.group / 'cgroup.procs').read_text().split():
            pid = int(value)
            try:
                info = process_info(pid)
                check(membership(pid) == self.group_path, 'Cgroup PID membership changed')
                found[pid] = info
            except FileNotFoundError:
                pass
        return found

    def signal(self, info, sig):
        try:
            current = process_info(info['pid'])
            check(current['start'] == info['start'] and membership(info['pid']) == self.group_path, 'Refusing a reused or unrelated PID')
            os.kill(info['pid'], sig)
        except ProcessLookupError:
            pass
        except FileNotFoundError:
            pass

    def cleanup_new_processes(self):
        # This container is exclusively owned by this fixture. Never signal its
        # pre-existing init/sleep processes or a PID that changed start time.
        for pid, info in self.members().items():
            baseline = self.baseline.get(pid)
            if baseline is None or baseline['start'] != info['start']:
                self.signal(info, signal.SIGKILL)

    def command(self, file, *args, success=True):
        self.validate_container()
        self.read_controls()
        command = DOCKER + ['exec', '--user', '1000:1000', '--workdir', '/lab', self.container, *self.exec_prefix,
                            '/bin/sh', '-c', 'umask 077; exec "$@"', 'e024-command', str(file), *map(str, args)]
        try:
            result = subprocess.run(command, env=ENV, stdin=subprocess.DEVNULL, capture_output=True, timeout=180)
        except subprocess.TimeoutExpired:
            self.cleanup_new_processes()
            raise RuntimeError('Fixture command exceeded its 180-second deadline') from None
        check(len(result.stdout) <= 1048576 and len(result.stderr) <= 1048576, 'Command output exceeded fixture budget')
        if result.returncode and success:
            detail = clues(result.stderr)
            self.log(event='command_failed', operation=str(args[0]) if args else None, code=result.returncode, **detail)
            raise RuntimeError('Fixture command failed; code=' + str(result.returncode) + '; clues=' + ','.join(detail['clues']))
        return result

    def test(self, name, fn):
        start = time.monotonic()
        self.log(event='test_started', name=name)
        try:
            fn()
        except Exception as error:
            self.report['tests'].append({'name': name, 'status': 'failed', 'error': str(error)[:1500], 'durationMs': round((time.monotonic() - start) * 1000)})
            raise
        value = {'name': name, 'status': 'passed', 'durationMs': round((time.monotonic() - start) * 1000)}
        self.report['tests'].append(value)
        self.log(**value)
        print('PASS ' + name, flush=True)

    def json_command(self, *args):
        return json.loads(self.command(*args).stdout.decode().strip().splitlines()[-1])

    def install(self):
        def verify():
            manifest = json.loads((Path('/proc/' + str(self.pid) + '/root') / PACKAGE.lstrip('/') / 'kit.json').read_text())
            check(manifest['version'] == '0.1.0-alpha.1-test.e024' and manifest['trust'] == 'prebuilt-test', 'Expected signed prebuilt E024 kit')
            self.report['releaseId'] = manifest['releaseId']
            self.command(PACKAGE + '/verify.sh', '/input/test-signing-public.pem')
        self.test('prebuilt-package-signature-verifies-before-install', verify)
        def installed():
            result = self.json_command(PACKAGE + '/install.sh', PREFIX, '/input/test-signing-public.pem')
            check(result.get('installed') is True, 'Installation did not report success')
            state = self.json_command(CTL, 'diagnose')
            check(state['initialized'] is False and state['liveHealth'] == 'not_checked', 'Uninitialized diagnosis mismatch')
            check((self.lab / 'installed').stat().st_mode & 0o777 == 0o700, 'Prefix must be private')
            check((self.lab / 'installed/trusted-signing-public.pem').stat().st_mode & 0o777 == 0o400, 'Trusted key must be private read-only')
        self.test('signed-nonroot-install-and-uninitialized-diagnosis', installed)

    def initialize(self):
        def enrollment():
            code = 'import {hashPassword} from ' + json.dumps(PACKAGE + '/app/password.mjs') + ';process.stdout.write(Buffer.from(await hashPassword("operator","Synthetic-memory-test-only!")).toString("hex"));'
            digest = self.command(PACKAGE + '/bin/node', '--input-type=module', '-e', code).stdout.decode().strip()
            check(re.fullmatch(r'[a-f0-9]{64}', digest), 'Invalid password digest')
            self.write_input('memory-enrollment.json', {'accounts': [{'username': 'operator', 'passwordHash': digest}], 'businesses': [{'id': 'synthetic', 'environment': 'test', 'name': 'Synthetic memory test'}], 'grants': [{'subject': 'operator', 'businessId': 'synthetic', 'environment': 'test'}]})
        self.test('unchanged-password-derivation-and-private-enrollment', enrollment)
        self.write_input('memory-tls.cnf', '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n')
        self.command('/usr/bin/openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', '/lab/memory-tls-key.pem', '-out', '/lab/memory-tls-cert.pem', '-days', '1', '-config', '/lab/memory-tls.cnf')
        self.write_input('memory-site.json', {'origin': ORIGIN, 'listenHost': '127.0.0.1', 'port': 18443, 'kernelPort': 13011})
        args = (CTL, 'init-platform', '/lab/memory-site.json', '/lab/memory-enrollment.json', '/lab/memory-tls-key.pem', '/lab/memory-tls-cert.pem')
        def initialized():
            check(self.json_command(*args).get('initialized') is True, 'Initialization failed')
            check(self.json_command(CTL, 'diagnose')['initialized'] is True, 'Initialized diagnosis mismatch')
            state_files = [self.lab / ('installed/instance/' + p) for p in ('state.json', 'current.json', 'identity.sqlite', 'monitoring.sqlite', 'receiver.sqlite')]
            before = [hashlib.sha256(p.read_bytes()).hexdigest() for p in state_files]
            repeated = self.command(*args, success=False)
            check(repeated.returncode != 0 and 'exists' in clues(repeated.stderr)['clues'], 'Repeated initialization must refuse existing state')
            check(before == [hashlib.sha256(p.read_bytes()).hexdigest() for p in state_files], 'Repeated initialization changed existing state')
        self.test('real-account-initialization-and-repeat-refusal-preserve-state', initialized)
        def unit():
            self.command(CTL, 'unit', '/lab/memory-generated.service')
            text = (self.lab / 'memory-generated.service').read_text()
            for directive in ('User=1000', 'Group=1000', 'WorkingDirectory=/lab/installed', 'KillMode=control-group', 'MemoryHigh=512M', 'MemoryMax=512M', 'MemorySwapMax=512M', 'CPUQuota=100%', 'TasksMax=256', 'Restart=no', 'RuntimeMaxSec=3600'):
                check(directive in text.splitlines(), 'Generated unit mismatch: ' + directive)
            check('[Install]' not in text, 'Trial must not enable boot activation')
        self.test('nonroot-unit-generation-without-systemd-install', unit)

    def service_tree(self):
        if self.service is None or self.service.get('identity') is None:
            return {}
        members = self.members()
        root = self.service['identity']
        root_now = members.get(root['pid'])
        if root_now is None or root_now['start'] != root['start']:
            return {}
        found = {root['pid']: root_now}
        while True:
            children = {pid: info for pid, info in members.items() if info['parent'] in found and pid not in found}
            if not children:
                return found
            found.update(children)

    def start(self):
        check(self.service is None, 'Stop the previous service first')
        self.validate_container()
        self.read_controls()
        self.start_count += 1
        pid_file = 'external-service-' + str(self.start_count) + '.pid'
        check(not (self.lab / pid_file).exists(), 'Fresh service PID marker required')
        script = 'set -euC; umask 077; printf "%s\\n" "$$" > "$1"; shift; exec "$@"'
        proc = subprocess.Popen(DOCKER + ['exec', '--user', '1000:1000', '--workdir', '/lab', self.container, *self.exec_prefix, '/bin/sh', '-c', script, 'e024-service', '/lab/' + pid_file, CTL, 'run'], env=ENV, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.service = {'cli': proc, 'identity': None, 'threads': [], 'ready': [], 'outputError': False}
        service = self.service
        def stdout():
            while True:
                line = proc.stdout.readline(1048577)
                if not line:
                    return
                if len(line) > 1048576:
                    service['outputError'] = True
                    return
                try:
                    event = json.loads(line)
                except (ValueError, UnicodeError):
                    continue
                if not isinstance(event, dict):
                    continue
                if event.get('event') == 'ready':
                    failure = event.get('identityFailure')
                    if failure not in (None, 'startup_timeout', 'spawn_error', 'process_exit'):
                        service['outputError'] = True
                        return
                    safe = {'event': 'service_ready', 'identityAvailable': event.get('identityAvailable'), 'identityFailure': failure}
                    self.events.append(safe)
                    self.log(**safe)
                    service['ready'].append(event)
                elif event.get('event') == 'identity_unavailable':
                    self.identity_lost = True
                    self.log(event='identity_unavailable')
        def stderr():
            tail = b''
            while True:
                data = proc.stderr.read1(4096)
                if not data:
                    return
                tail = (tail + data)[-8192:]
                detail = clues(tail)
                self.diagnostics.extend(detail['clues'])
                self.log(event='service_stderr', **detail)
        for fn in (stdout, stderr):
            thread = threading.Thread(target=fn, daemon=True)
            service['threads'].append(thread)
            thread.start()
        deadline = time.monotonic() + 90
        while not service['ready'] or service['identity'] is None:
            check(proc.poll() is None, 'Service exited before readiness; clues=' + ','.join(sorted(set(self.diagnostics))))
            check(not service['outputError'], 'Service output exceeded budget')
            check(time.monotonic() < deadline, 'Service readiness timeout')
            marker = self.lab / pid_file
            if service['identity'] is None and marker.exists():
                check(stat.S_ISREG(marker.lstat().st_mode) and marker.stat().st_uid == 1000 and marker.stat().st_mode & 0o077 == 0, 'Untrusted service PID marker')
                raw = marker.read_text().strip()
                if not raw:
                    time.sleep(0.05)
                    continue
                check(raw.isdigit(), 'Invalid namespace PID marker')
                matches = [info for info in self.members().values() if info['inner'] == int(raw)]
                check(len(matches) == 1 and matches[0]['pid'] not in self.baseline, 'Service PID must match one new cgroup member')
                service['identity'] = matches[0]
            time.sleep(0.05)
        ready = service['ready'][0]
        check(ready.get('identityAvailable') is True, 'Identity not ready: ' + str(ready.get('identityFailure')))
        check(ready.get('origin') == ORIGIN and self.service_tree(), 'Ready origin or process identity mismatch')

    def stop(self):
        service = self.service
        if service is None:
            return
        check(service['identity'] is not None and service['cli'].poll() is None, 'Service exited unexpectedly')
        tree = self.service_tree()
        check(tree, 'Service process identity vanished')
        self.signal(service['identity'], signal.SIGTERM)
        code = service['cli'].wait(timeout=20)
        check(code == 0, 'Service stop failed; exit=' + str(code))
        deadline = time.monotonic() + 3
        while True:
            current = self.members()
            left = [pid for pid, info in tree.items() if pid in current and current[pid]['start'] == info['start']]
            if not left:
                break
            check(time.monotonic() < deadline, 'Service descendants survived stop')
            time.sleep(0.05)
        for thread in service['threads']:
            thread.join(timeout=2)
        self.service = None

    def api(self, path, body=None):
        self.http_count += 1
        context = ssl.create_default_context(cafile=str(self.lab / 'memory-tls-cert.pem'))
        conn = http.client.HTTPSConnection('127.0.0.1', 18443, timeout=15, context=context)
        payload = None if body is None else json.dumps(body)
        headers = {'sec-fetch-site': 'same-origin', 'x-mily-request': 'monitor'}
        if body is not None:
            headers.update({'origin': ORIGIN, 'content-type': 'application/json', 'content-length': str(len(payload.encode()))})
        if self.cookie:
            headers['cookie'] = '__Host-mily_monitor=' + self.cookie
        started = time.monotonic()
        try:
            conn.request('GET' if body is None else 'POST', path, body=payload, headers=headers)
            response = conn.getresponse()
            data = response.read(1048577)
            check(len(data) <= 1048576, 'HTTP response exceeded budget')
            self.report.setdefault('httpLatencyMs', []).append(round((time.monotonic() - started) * 1000))
            return response.status, dict(response.getheaders()), data
        finally:
            conn.close()

    def sample(self, label):
        tree = self.service_tree()
        check(tree and all(info['rss'] is not None for info in tree.values()), 'Service RSS evidence unavailable')
        check(all(info['thpEnabled'] == 0 for info in tree.values()), 'Per-process page policy did not survive exec/fork')
        value = {'label': label, 'at': now(), 'serviceTreeRssBytes': sum(info['rss'] for info in tree.values()), 'processCount': len(tree),
                 'runnerRssBytes': process_info(os.getpid())['rss'], 'controllerInWorkloadCgroup': False, 'allServiceProcessesTHPDisabled': True,
                 'cgroupCurrentBytes': self.number('memory.current'), 'cgroupSwapBytes': self.number('memory.swap.current')}
        self.report['samples'].append(value)
        self.log(event='resource_sample', **value)

    def serve(self):
        def login():
            self.start()
            self.sample('first-ready')
            digest = json.loads((self.lab / 'memory-enrollment.json').read_text())['accounts'][0]['passwordHash']
            status, headers, _ = self.api('/monitor/api/login', {'username': 'operator', 'passwordHash': digest})
            check(status == 200, 'Login status mismatch: ' + str(status))
            cookie = next((v for k, v in headers.items() if k.lower() == 'set-cookie'), None)
            check(cookie is not None, 'Login cookie missing')
            self.cookie = cookie.split(';')[0].split('=', 1)[1]
            status, _, body = self.api('/monitor/api/session')
            check(status == 200 and json.loads(body)['subject'] == 'operator', 'Session mismatch')
            check(self.api('/monitor/api/businesses/synthetic/test/host')[0] == 200, 'Own scope unreadable')
            check(self.api('/monitor/api/businesses/other/test/host')[0] == 404, 'Other scope was not refused')
            check(self.api('/monitor/api/executeCode')[0] == 404, 'Undelivered feature was not refused')
        self.test('ready-identity-login-and-business-scope', login)
        def stable():
            started, count = time.monotonic(), 0
            while time.monotonic() - started < 60:
                check(self.service['cli'].poll() is None and not self.identity_lost, 'Service or identity lost')
                self.sample('steady')
                count += 1
                if count % 5 == 0:
                    check(self.api('/monitor/api/session')[0] == 200, 'Session lost during stability sample')
                time.sleep(1)
            self.report['stabilityDurationMs'] = round((time.monotonic() - started) * 1000)
        self.test('sixty-second-sampled-service-and-session-stability', stable)
        self.test('graceful-stop-reaps-service-descendants', self.stop)
        def restart():
            self.start()
            self.sample('second-ready')
            status, _, body = self.api('/monitor/api/session')
            check(status == 200 and json.loads(body)['subject'] == 'operator', 'Existing session was not retained')
            check(self.api('/monitor/api/businesses/other/test/host')[0] == 404 and not self.identity_lost, 'Restart changed scope or identity')
            self.stop()
        self.test('same-instance-restart-preserves-existing-session-and-scope', restart)

    def finish(self):
        try:
            if self.service is not None:
                try:
                    self.stop()
                except Exception as error:
                    self.report['cleanupError'] = str(error)
                    self.report['passed'] = False
                    service = self.service
                    self.cleanup_new_processes()
                    cli = service['cli']
                    try:
                        cli.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        cli.kill()
                        cli.wait(timeout=5)
                    for thread in service['threads']:
                        thread.join(timeout=1)
            remaining = {pid: info for pid, info in self.members().items() if pid not in self.baseline or self.baseline[pid]['start'] != info['start']}
            if remaining:
                self.report['passed'] = False
                self.report['cleanupError'] = 'Unexpected fixture processes remained in workload cgroup'
                self.cleanup_new_processes()
        except Exception as error:
            self.report['passed'] = False
            self.report['cleanupError'] = str(error)
        metrics = {'stage': self.stage, 'stageExitCode': 0 if self.report['passed'] else 1, 'errors': {}, 'controllerInWorkloadCgroup': False}
        for name in ('memory.max', 'memory.high', 'memory.current', 'memory.peak', 'memory.swap.max', 'memory.swap.current'):
            try:
                metrics[name] = self.number(name)
            except Exception as error:
                metrics['errors'][name] = str(error)
        for name in ('memory.events', 'memory.swap.events', 'memory.stat', 'cpu.stat'):
            try:
                metrics[name] = self.table(name)
            except Exception as error:
                metrics['errors'][name] = str(error)
        events = metrics.get('memory.events', {})
        resource_failures = []
        if metrics['errors']:
            resource_failures.append('missing_or_invalid_resource_evidence')
        for key in ('oom', 'oom_kill'):
            if events.get(key) != 0:
                resource_failures.append('memory.events.' + key)
        swap_failures = metrics.get('memory.swap.events', {}).get('fail')
        if swap_failures is None:
            resource_failures.append('missing_swap_failure_evidence')
        elif swap_failures:
            self.report['resourceDiagnostics'] = {'swapFailuresObserved': True, 'swapFailureCount': swap_failures, 'action': 'diagnostic-only; native trial policy'}
        if resource_failures:
            self.report['passed'] = False
            self.report['resourceFailures'] = resource_failures
            self.report.setdefault('error', 'Resource stage refused: ' + ', '.join(resource_failures))
            metrics['stageExitCode'] = 1
        self.report.update(endedAt=now(), httpRequests=self.http_count, readyEvents=self.events)
        self.log_file.close()
        for name, value in [('memory-' + self.stage + '.json', self.report), ('metrics-' + self.stage + '.json', metrics)]:
            encoded = json.dumps(value, indent=2) + '\n'
            # VM-side fallback survives disappearance of /proc/PID/root.
            fallback = self.fallback / name
            with fallback.open('x') as output:
                output.write(encoded)
            fallback.chmod(0o600)
            with os.fdopen(self.new_file(self.lab / name), 'w') as output:
                output.write(encoded)
        print(json.dumps({'stage': self.stage, 'passed': self.report['passed'], 'tests': len(self.report['tests']), 'error': self.report.get('error'), 'fallback': str(self.fallback)}), flush=True)


def main():
    check(len(sys.argv) == 6 and sys.argv[3].isdigit(), 'Usage: stage containerName hostPid fullContainerId wrapperJson')
    def deadline(*_):
        raise TimeoutError('External fixture reached its bounded deadline')
    def interrupted(*_):
        raise RuntimeError('External fixture interrupted')
    signal.signal(signal.SIGALRM, deadline)
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, interrupted)
    # Leave room for cleanup before the driver's independent 600-second cutoff.
    signal.alarm(540)
    suite = Suite(sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4], sys.argv[5])
    try:
        {'install': suite.install, 'initialize': suite.initialize, 'serve': suite.serve}[suite.stage]()
        suite.report['passed'] = True
    except Exception as error:
        suite.report['error'] = str(error)[:1500]
        suite.log(event='stage_failed', error=suite.report['error'])
    finally:
        signal.alarm(45)
        suite.finish()
        signal.alarm(0)
    return 0 if suite.report['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
