#!/usr/bin/env python3
"""Offline container fixture; Python controller, exec handoffs for memory admission."""
import datetime, http.client, json, os, pathlib, re, shlex, signal, ssl, subprocess, sys, threading, time

STAGE = sys.argv[1] if len(sys.argv) > 1 else ''
if STAGE not in ('install', 'initialize', 'serve') or len(sys.argv) not in (2, 4):
    raise SystemExit('Usage: memory-runtime-lite.py install|initialize|serve [--finish exit-code]')
if len(sys.argv) == 4 and sys.argv[2] != '--finish':
    raise SystemExit('Unsupported resume operation')
LAB = pathlib.Path('/lab')
CANDIDATE = LAB/'output/mily-os-platform'
SOURCE = LAB/'source'
# The source-built candidate contains the same pinned Node binary as the SDK.
# Runtime-only experiments can reuse that verified build without another SDK copy.
NODE = CANDIDATE/'bin/node'
PREFIX = LAB/'installed'
SEALED = LAB/'memory-signed'
CTL = PREFIX/'milyctl'
ORIGIN = 'https://127.0.0.1:18443'
REPORT = LAB/('memory-'+STAGE+'.json')
LOG = LAB/('memory-'+STAGE+'.log')
service = None
cookie = None
request_count = 0
service_events = []
service_diagnostics = []
identity_lost = False
threads = []

def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()

def read_json(path):
    return json.loads(pathlib.Path(path).read_text())

def private_write(path, value):
    with pathlib.Path(path).open('x') as f:
        f.write(value if isinstance(value, str) else json.dumps(value, indent=2)+'\n')
    pathlib.Path(path).chmod(0o600)

def check(condition, message):
    if not condition:
        raise RuntimeError(message)

def log(**value):
    with LOG.open('a') as f:
        f.write(json.dumps({'time': now(), **value})+'\n')

def diagnostics(data):
    text = data.decode(errors='replace') if isinstance(data, bytes) else str(data or '')
    patterns = {
        'heap_exhausted': r'out of memory|heap limit|allocation failed|ineffective mark-compacts',
        'process_killed': r'(?:^|\n)Killed(?:\s|$)',
        'memory_admission': r'Memory admission|Insufficient host memory',
        'cgroup_evidence': r'cgroup.*(?:unavailable|missing|below|invalid)|memory\.max unavailable',
        'signature_or_inventory': r'signature|checksum mismatch|inventory mismatch|untrusted package',
        'private_path_or_identity': r'private.*required|owned by|non-root',
        'destination_exists': r'already exists|output exists',
        'missing_file': r'ENOENT|no such file|cannot find module|module not found',
        'access_denied': r'EACCES|EPERM|permission denied',
        'disk_exhausted': r'ENOSPC|no space left|free disk',
        'port_unavailable': r'EADDRINUSE|configured port unavailable',
        'tls_configuration': r'TLS certificate|TLS key mismatch|certificate verify|PEM routines',
        'initialization_failed': r'account initialization failed|invalid enrollment|invalid internal account',
        'service_readiness': r'service startup timeout|service start failed|service exited before ready',
        'timeout': r'timeout|timed out|deadline'
    }
    return {'stderrBytes': len(text.encode()), 'clues': [k for k, p in patterns.items() if re.search(p, text, re.I)],
            'errorCodes': sorted(set(re.findall(r'\b(?:EACCES|EPERM|ENOMEM|ENOSPC|ENOENT|EADDRINUSE|ECONNREFUSED|ETIMEDOUT|ERR_MODULE_NOT_FOUND)\b', text))),
            'memoryThresholds': [{'kind': k, 'minimumMiB': int(v)} for k, v in re.findall(r'\b(host total|host MemAvailable|cgroup limit|cgroup available estimate) below (\d{1,6}) MiB\b', text)],
            'rawStderrOmitted': True}

def number(path):
    try:
        value = pathlib.Path(path).read_text().strip()
        return int(value) if value.isdigit() else None
    except OSError:
        return None

def cgroup():
    base = pathlib.Path('/sys/fs/cgroup')
    try:
        events = {k: int(v) for k, v in (line.split() for line in (base/'memory.events').read_text().splitlines())}
    except (OSError, ValueError):
        events = None
    return {'currentBytes': number(base/'memory.current'), 'peakBytes': number(base/'memory.peak'),
            'limitBytes': number(base/'memory.max'), 'swapBytes': number(base/'memory.swap.current'), 'events': events}

def save_report():
    REPORT.write_text(json.dumps(report, indent=2)+'\n')
    REPORT.chmod(0o600)

def test(name, fn):
    started = time.monotonic()
    log(event='test_started', name=name)
    try:
        fn()
    except Exception as error:
        report['tests'].append({'name': name, 'status': 'failed', 'durationMs': int((time.monotonic()-started)*1000), 'error': str(error)})
        raise
    passed(name, int((time.monotonic()-started)*1000))

def passed(name, duration):
    value = {'name': name, 'status': 'passed', 'durationMs': duration}
    report['tests'].append(value)
    log(**value)
    print('PASS '+name, flush=True)

def command(file, *args):
    try:
        result = subprocess.run([str(file), *map(str, args)], cwd=LAB, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180)
    except subprocess.TimeoutExpired:
        raise RuntimeError('Command timeout: '+str(file)) from None
    if result.returncode:
        detail = diagnostics(result.stderr)
        log(event='command_failed', file=str(file), operation=str(args[0]) if args else None, code=result.returncode, **detail)
        raise RuntimeError('Command failed: '+str(file)+'; code='+str(result.returncode)+'; clues='+','.join(detail['clues']))
    return result.stdout.decode()

def replace_with_command(name, file, *args):
    # No Python process remains alongside the actual installation/init command.
    # A minimal shell waits for the real exit status, then execs this result checker.
    report['pending'] = {'name': name, 'startedUnixMs': int(time.time()*1000)}
    log(event='test_started', name=name, controllerHandoff='exec')
    save_report()
    out = LAB/('memory-'+STAGE+'-command.stdout')
    err = LAB/('memory-'+STAGE+'-command.stderr')
    resume = [sys.executable, str(pathlib.Path(__file__).resolve()), STAGE, '--finish']
    script = '"$@" > '+shlex.quote(str(out))+' 2> '+shlex.quote(str(err))+'; code=$?; exec '+shlex.join(resume)+' "$code"'
    sys.stdout.flush()
    os.execv('/bin/sh', ['sh', '-c', script, 'memory-stage-command', str(file), *map(str, args)])

def finish_command(status):
    output = LAB/('memory-'+STAGE+'-command.stdout')
    error = LAB/('memory-'+STAGE+'-command.stderr')
    # Command files are private and transient. Keep only sanitized diagnostics.
    try:
        stdout = output.read_text()
        detail = diagnostics(error.read_bytes())
    finally:
        output.unlink(missing_ok=True)
        error.unlink(missing_ok=True)
    log(event='command_finished', code=status, **detail)
    check(status == 0, 'Command failed after exec handoff; code='+str(status)+'; clues='+','.join(detail['clues']))
    return json.loads(stdout.strip().splitlines()[-1])

def finish_pending():
    pending = report.pop('pending')
    passed(pending['name'], int(time.time()*1000)-pending['startedUnixMs'])

def pid_tree():
    if service is None:
        return []
    found, queue = set(), [service.pid]
    while queue:
        pid = queue.pop()
        if pid in found:
            continue
        found.add(pid)
        try:
            for task in pathlib.Path('/proc/'+str(pid)+'/task').iterdir():
                try:
                    queue.extend(map(int, (task/'children').read_text().split()))
                except (OSError, ValueError):
                    pass
        except OSError:
            pass
    return list(found)

def rss(pid):
    try:
        value = re.search(r'^VmRSS:\s+(\d+)\s+kB$', pathlib.Path('/proc/'+str(pid)+'/status').read_text(), re.M)
        return int(value[1])*1024 if value else None
    except OSError:
        return None

def sample(label):
    values = [value for value in (rss(pid) for pid in pid_tree()) if value is not None]
    value = {'label': label, 'at': now(), 'serviceTreeRssBytes': sum(values), 'processCount': len(values),
             'runnerRssBytes': rss(os.getpid()), 'cgroupCurrentBytes': cgroup()['currentBytes']}
    report['samples'].append(value)
    log(event='resource_sample', **value)
    return value

def start():
    global service, identity_lost
    check(service is None, 'Previous service must be stopped')
    service = subprocess.Popen([str(CTL), 'run'], cwd=LAB, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    proc = service
    ready = []
    def stdout_reader():
        global identity_lost
        while True:
            line = proc.stdout.readline(1048577)
            if not line:
                break
            if len(line) > 1048576:
                service_diagnostics.append('output_exceeds_budget')
                break
            try:
                event = json.loads(line)
            except (ValueError, UnicodeError):
                continue
            if event.get('event') == 'ready':
                safe = {'event': 'service_ready', 'buildId': event.get('buildId'), 'identityAvailable': event.get('identityAvailable')}
                service_events.append(safe)
                log(**safe)
                ready.append(event)
            elif event.get('event') == 'identity_unavailable':
                identity_lost = True
                log(event='identity_unavailable')
    def stderr_reader():
        tail = b''
        while True:
            data = proc.stderr.read1(4096)
            if not data:
                break
            tail = (tail+data)[-8192:]
            detail = diagnostics(tail)
            service_diagnostics.extend(detail['clues'])
            log(event='service_stderr', **detail)
    for fn in (stdout_reader, stderr_reader):
        thread = threading.Thread(target=fn, daemon=True)
        threads.append(thread)
        thread.start()
    deadline = time.monotonic()+90
    while not ready:
        check(proc.poll() is None, 'Service exited before ready; code='+str(proc.returncode)+'; clues='+','.join(sorted(set(service_diagnostics))))
        check(time.monotonic() < deadline, 'Service ready timeout')
        time.sleep(0.05)
    check(ready[0].get('identityAvailable') is True, 'Identity must be ready, not degraded')
    check(ready[0].get('origin') == ORIGIN, 'Ready origin mismatch')

def stop():
    global service
    if service is None:
        return
    proc = service
    check(proc.poll() is None, 'Service exited unexpectedly; code='+str(proc.returncode))
    descendants = pid_tree()
    proc.send_signal(signal.SIGTERM)
    try:
        code = proc.wait(timeout=20)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        raise RuntimeError('Graceful stop timed out') from None
    check(code == 0, 'Unexpected stop result: '+str(code))
    service = None
    for thread in threads:
        thread.join(timeout=1)
    time.sleep(0.1)
    check(not any(pathlib.Path('/proc/'+str(pid)).exists() for pid in descendants), 'Service descendant remained after stop')

def api(path, body=None):
    global request_count
    request_count += 1
    context = ssl.create_default_context(cafile=str(LAB/'memory-tls-cert.pem'))
    connection = http.client.HTTPSConnection('127.0.0.1', 18443, timeout=15, context=context)
    payload = None if body is None else json.dumps(body)
    headers = {'sec-fetch-site': 'same-origin', 'x-mily-request': 'monitor'}
    if payload is not None:
        headers.update({'origin': ORIGIN, 'content-type': 'application/json', 'content-length': str(len(payload.encode()))})
    if cookie:
        headers['cookie'] = '__Host-mily_monitor='+cookie
    try:
        connection.request('GET' if payload is None else 'POST', path, body=payload, headers=headers)
        response = connection.getresponse()
        data = response.read(1048577)
        check(len(data) <= 1048576, 'HTTP response too large')
        return response.status, dict(response.getheaders()), data
    finally:
        connection.close()

def install_prepare():
    check(not PREFIX.exists() and not SEALED.exists(), 'Fresh installation paths required')
    def seal():
        result = read_json(CANDIDATE/'kit.json')
        check(result['role'] == 'platform' and result['trust'] == 'local-build', 'Expected real local platform candidate')
        report['releaseId'] = result['releaseId']
        check(not (LAB/'memory-local-signing.pem').exists(), 'Signing key must be fresh')
        command('openssl', 'genpkey', '-algorithm', 'ED25519', '-out', LAB/'memory-local-signing.pem')
        (LAB/'memory-local-signing.pem').chmod(0o600)
        command(NODE, SOURCE/'deploy/source/seal.mjs', CANDIDATE, LAB/'memory-local-signing.pem', SEALED)
    test('local-key-seals-real-source-built-candidate', seal)
    replace_with_command('signed-nonroot-install-and-uninitialized-diagnosis', SEALED/'install.sh', PREFIX, str(SEALED)+'.public.pem')

def install_finish(status):
    result = finish_command(status)
    check(result.get('installed') is True, 'Installation did not report success')
    state = json.loads(command(CTL, 'diagnose'))
    check(state['initialized'] is False and state['liveHealth'] == 'not_checked', 'Uninitialized diagnosis mismatch')
    check(PREFIX.stat().st_mode & 0o777 == 0o700, 'Prefix permissions')
    check((PREFIX/'trusted-signing-public.pem').stat().st_mode & 0o777 == 0o400, 'Trusted key permissions')
    finish_pending()

def initialize_prepare():
    def enrollment():
        code = 'import {hashPassword} from '+json.dumps(str(CANDIDATE/'app/password.mjs'))+';process.stdout.write(Buffer.from(await hashPassword("operator","Synthetic-memory-test-only!")).toString("hex"));'
        password_hash = command(NODE, '--input-type=module', '-e', code).strip()
        check(re.fullmatch(r'[a-f0-9]{64}', password_hash) is not None, 'Invalid password digest')
        private_write(LAB/'memory-enrollment.json', {'accounts': [{'username': 'operator', 'passwordHash': password_hash}], 'businesses': [{'id': 'synthetic', 'environment': 'test', 'name': 'Synthetic memory test'}], 'grants': [{'subject': 'operator', 'businessId': 'synthetic', 'environment': 'test'}]})
        check((LAB/'memory-enrollment.json').stat().st_mode & 0o777 == 0o600, 'Enrollment permissions')
    test('unchanged-password-derivation-and-private-enrollment', enrollment)
    private_write(LAB/'memory-tls.cnf', '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n')
    command('openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', LAB/'memory-tls-key.pem', '-out', LAB/'memory-tls-cert.pem', '-days', '1', '-config', LAB/'memory-tls.cnf')
    private_write(LAB/'memory-site.json', {'origin': ORIGIN, 'listenHost': '127.0.0.1', 'port': 18443, 'kernelPort': 13011})
    replace_with_command('real-account-initialization-with-loopback-tls', CTL, 'init-platform', LAB/'memory-site.json', LAB/'memory-enrollment.json', LAB/'memory-tls-key.pem', LAB/'memory-tls-cert.pem')

def initialize_finish(status):
    result = finish_command(status)
    check(result.get('initialized') is True, 'Initialization did not report success')
    check(json.loads(command(CTL, 'diagnose'))['initialized'] is True, 'Initialized diagnosis mismatch')
    finish_pending()
    def unit():
        command(CTL, 'unit', LAB/'memory-generated.service')
        text = (LAB/'memory-generated.service').read_text()
        check('User='+str(os.getuid())+'\n' in text and 'KillMode=control-group' in text and 'WorkingDirectory='+str(PREFIX)+'\n' in text, 'Unit identity or process boundary mismatch')
        policy = read_json(CANDIDATE/'tools/resources.json')
        budget = policy['phases']['runtime']['serviceMemoryMaxMiB'] if 'phases' in policy else policy['serviceMemoryMaxMiB']
        check(isinstance(budget, int) and budget > 0 and re.search(r'^MemoryMax='+str(budget)+r'M$', text, re.M) is not None, 'Unit must match the runtime resource policy')
        check(not pathlib.Path('/etc/systemd/system/mily-platform-test.service').exists(), 'Unit must not be installed by the suite')
    test('nonroot-unit-generation-without-systemd-install', unit)

def serve():
    global cookie
    def ready_login():
        global cookie
        start()
        sample('first-ready')
        password_hash = read_json(LAB/'memory-enrollment.json')['accounts'][0]['passwordHash']
        status, headers, _ = api('/monitor/api/login', {'username': 'operator', 'passwordHash': password_hash})
        check(status == 200, 'Login status mismatch: '+str(status))
        header = next((v for k, v in headers.items() if k.lower() == 'set-cookie'), None)
        check(header is not None, 'Login must issue cookie')
        cookie = header.split(';')[0].split('=', 1)[1]
        status, _, body = api('/monitor/api/session')
        check(status == 200 and json.loads(body)['subject'] == 'operator', 'Session mismatch')
        check(api('/monitor/api/businesses/synthetic/test/host')[0] == 200, 'Own scope must be readable')
        check(api('/monitor/api/businesses/other/test/host')[0] == 404, 'Other scope must be refused')
        check(api('/monitor/api/executeCode')[0] == 404, 'Undelivered feature must be refused')
    test('ready-identity-login-and-business-scope', ready_login)
    def stable():
        started, count = time.monotonic(), 0
        while time.monotonic()-started < 60:
            check(service.poll() is None, 'Service exited during stability sample')
            check(not identity_lost, 'Identity was lost')
            value = sample('steady')
            check(value['processCount'] > 0 and (value['cgroupCurrentBytes'] or 0) > 0, 'Resource sample unavailable')
            count += 1
            if count % 5 == 0:
                check(api('/monitor/api/session')[0] == 200, 'Session lost during stability sample')
            time.sleep(1)
        report['stabilityDurationMs'] = int((time.monotonic()-started)*1000)
    test('sixty-second-sampled-service-and-session-stability', stable)
    test('graceful-stop-reaps-service-descendants', stop)
    def restart():
        start()
        sample('second-ready')
        status, _, body = api('/monitor/api/session')
        check(status == 200 and json.loads(body)['subject'] == 'operator', 'Existing session was not retained')
        check(api('/monitor/api/businesses/other/test/host')[0] == 404, 'Restart changed scope refusal')
        check(not identity_lost, 'Identity was lost after restart')
        stop()
    test('same-instance-restart-preserves-existing-session-and-scope', restart)
    report['httpRequests'] = request_count
    report['readyEvents'] = service_events

os.umask(0o077)
report = read_json(REPORT) if len(sys.argv) == 4 else {'kind': 'platform-memory-stage', 'controller': 'python-stdlib-exec-handoff', 'stage': STAGE, 'passed': False, 'tests': [], 'samples': [], 'limitations': ['Synthetic loopback data; not native VPS, systemd PID1 or long-term capacity']}
try:
    check(sys.platform == 'linux' and os.getuid() != 0, 'Nonroot Linux container required')
    check(os.uname().machine == 'x86_64', 'amd64 required')
    os.chdir(LAB)
    if len(sys.argv) == 2:
        report['startedAt'], report['cgroupStart'] = now(), cgroup()
        report['environment'] = {'controller': sys.version.split()[0], 'uid': os.getuid(), 'network': 'offline except controlled loopback', 'systemdPID1': pathlib.Path('/proc/1/comm').read_text().strip() == 'systemd'}
        {'install': install_prepare, 'initialize': initialize_prepare, 'serve': serve}[STAGE]()
    else:
        check(STAGE in ('install', 'initialize'), 'Invalid resume stage')
        {'install': install_finish, 'initialize': initialize_finish}[STAGE](int(sys.argv[3]))
    report['passed'] = True
except Exception as error:
    report['error'] = str(error)[:1500]
    pending = report.pop('pending', None)
    if pending is not None:
        report['tests'].append({'name': pending['name'], 'status': 'failed', 'durationMs': int(time.time()*1000)-pending['startedUnixMs'], 'error': report['error']})
    log(event='stage_failed', error=report['error'])
finally:
    if service is not None:
        try:
            stop()
        except Exception as error:
            report['cleanupError'] = str(error)
            report['passed'] = False
            try:
                os.killpg(service.pid, signal.SIGKILL)
            except (OSError, AttributeError):
                pass
    report['cgroupEnd'], report['endedAt'] = cgroup(), now()
    before, after = report.get('cgroupStart', {}).get('events'), report['cgroupEnd']['events']
    if before is not None and after is not None:
        report['oomKillDelta'] = after.get('oom_kill', 0)-before.get('oom_kill', 0)
        if report['oomKillDelta'] > 0:
            report['passed'] = False
    save_report()
    print(json.dumps({'stage': STAGE, 'passed': report['passed'], 'tests': len(report['tests']), 'error': report.get('error'), 'report': str(REPORT)}), flush=True)
raise SystemExit(0 if report['passed'] else 1)
