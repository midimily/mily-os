"""Offline E024 → E025 → E024, signed amd64 applications on dedicated Colima.

Run python3 scripts/release/e025/linux-smoke.py [path/to/E025] [--profile qemu-900].
The default caps all stages at 512 MiB. qemu-900 uses 900 MiB so the emulator
can exercise the full migration. e025-512 isolates the E025 run at 512 MiB
while allowing 900 MiB for the emulator's E024 setup and rollback. No host
directory sharing. Only the VM's native arm64 Python and libraries are mounted
read-only for THP control and testing. This does not exercise systemd or ACME.
"""
from hashlib import sha256
import argparse
import http.client
import importlib.util
import json
import os
from pathlib import Path
import secrets
import select
import ssl
import subprocess as sp
import sys
import tarfile
import time
import tempfile

OLD_ID = 'e024-a3973327e68936685c942f8c'
DOMAIN = 'mily.midimily.com'
LOOP = '127.0.0.1'
IMAGE = 'sha256:e2cefe50236665fd18c2132a1ee1e9fe9154ddb2f1a56edabc93c935ead939c6'
SIGNER = '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'


def check(value, reason):
    if not value:
        raise RuntimeError(reason)


def inputs(folder, key, old):
    sums = folder / 'SHA256SUMS'
    sp.run(['openssl', 'pkeyutl', '-verify', '-pubin', '-inkey', key, '-rawin', '-in', sums,
            '-sigfile', folder / 'SHA256SUMS.sig'], stdout=sp.DEVNULL, check=True)
    if old:
        check(sha256(sums.read_bytes()).hexdigest() ==
              '9a52b0b570572fa7bc21b8eb592815043d56a02c542bca67bf8fa3c5cf512826', 'E024 baseline')
    # Send only the signed runtime, application and migration inputs.
    for line in sums.read_text().splitlines():
        digest, name = line.split('  ')
        if not name.startswith(('app/', 'bin/')) and (old or name not in {'migrate.py', 'release-index.json'}):
            continue
        file = folder / name
        check(file.resolve() == file and file.is_relative_to(folder) and file.is_file(), 'Invalid input path')
        check(sha256(file.read_bytes()).hexdigest() == digest, 'Signed input checksum')
        yield file, ('old/versions/' + OLD_ID if old else 'release') + '/' + name


def host():
    here = Path(__file__).resolve()
    root = here.parents[3]
    old = root / 'artifacts/e024-prebuilt/mily-os-platform_0.1.0-alpha.1-test.e024_linux_amd64'
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release', nargs='?', type=Path, default=root / 'artifacts/e025-direct/E025')
    parser.add_argument('--profile', choices=['512', 'qemu-900', 'e025-512'], default='512')
    args = parser.parse_args()
    release = args.release.resolve()
    key = old.parent / 'test-signing-public.pem'
    der = sp.check_output(['openssl', 'pkey', '-pubin', '-in', key, '-outform', 'DER'])
    check(sha256(der).hexdigest() == SIGNER, 'Unexpected signer')
    files = [*inputs(old, key, True), *inputs(release, key, False), (here, 'suite.py')]
    run_lab(root,files,args.profile)


def run_lab(root, files, profile, *, background=None, phase_input=None):
    docker = ['docker', '--config', root / '.local/p0/docker', '--host',
              'unix://' + str(Path.home() / '.colima/mily-os-p0/docker.sock')]
    name = ('mily-e033c-' if background else 'mily-e025-smoke-') + secrets.token_hex(8)
    volume = name + '-data'
    run = [*docker, 'run', '--rm', '--name', name, '--pull=never', '--platform=linux/amd64',
           '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
           '--cpus=1', '--pids-limit=256',
           '--mount', 'type=volume,src=' + volume + ',dst=/lab,volume-nocopy']

    if any(str(dest) in ('E041/usage.py','E042/usage.py','E045/usage.py','E047/usage.py','E048/usage.py','E049/usage.py','E050/usage.py') for _,dest in files):
        run.extend(['--tmpfs','/run/mily-ai-usage:rw,nosuid,nodev,noexec,size=1m,uid=1000,gid=1000,mode=0750'])
    def limited(mib):
        return [*run, '--memory=' + str(mib) + 'm', '--memory-swap=' + str(mib + 512) + 'm']
    # All bind sources are in the Linux VM, not on the Mac.
    mounts = []
    for path in ['/usr/bin/python3.12', '/usr/lib/python3.12', '/usr/lib/aarch64-linux-gnu',
                 '/usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1']:
        dest = '/lib/ld-linux-aarch64.so.1' if path.endswith('.so.1') else path
        mounts.extend(['--mount', 'type=bind,src=' + path + ',dst=' + dest + ',readonly'])
    policy = """
import ctypes, os, runpy, sys, tarfile
os.umask(0o077)
libc = ctypes.CDLL(None)
if libc.prctl(41, 1, 0, 0, 0) or libc.prctl(42, 0, 0, 0, 0) != 1:
    raise RuntimeError('THP policy unavailable')
"""
    stage = """
with tarfile.open(fileobj=sys.stdin.buffer, mode='r|') as source:
    source.extractall(filter='data')
"""
    detached = False
    sp.run([*docker, 'volume', 'create', volume], check=True, stdout=sp.DEVNULL)
    try:
        sp.run([*limited(512), '--user=0:0', '--cap-add=CHOWN', '--entrypoint=/bin/chown', IMAGE, '1000:1000',
                '/lab'], timeout=30, check=True)
        cmd = [*mounts, '--init', '--user=1000:1000', '--workdir=/lab',
               '--tmpfs', '/tmp:rw,nosuid,nodev,size=32m', '--add-host=' + DOMAIN + ':' + LOOP,
               '--entrypoint=/usr/bin/python3.12', '-i', IMAGE, '-B', '-u', '-c']
        # Split staging and runtime cgroups so unpacking two runtimes is excluded
        # from the measurement. The test controller stays in the runtime cgroup.
        with sp.Popen([*limited(512), *cmd, policy + stage], stdin=sp.PIPE) as proc:
            try:
                with tarfile.open(mode='w|', fileobj=proc.stdin, bufsize=1024*1024) as archive:
                    for file, dest in files:
                        archive.add(file, arcname=dest, recursive=False)
                proc.stdin.close()
                check(proc.wait(timeout=90) == 0, 'Linux staging failed')
            finally:
                if proc.poll() is None:
                    proc.kill()
        if background:
            # Keep completed logs until the operator exports them. Only the
            # disposable lab volume is shared across staging and measurement.
            command = limited(900)
            command.remove('--rm')
            sp.run([*command, '-d', '--label=mily.e033c=' + background,
                    '--log-opt=max-size=8m', '--log-opt=max-file=1', *cmd,
                    policy + "runpy.run_path('/lab/suite.py', run_name='__main__')",
                    background], check=True, stdout=sp.DEVNULL)
            detached = True
            return name
        for phase in ('old', 'new', 'rollback'):
            mib = 512 if profile == '512' or (profile == 'e025-512' and phase == 'new') else 900
            print(json.dumps({'phase': phase, 'qemuMemoryLimitMiB': mib}), flush=True)
            # Allow a local rehearsal to issue a credential only after the preceding
            # phase committed. Keep sensitive input off argv and out of the lab logs.
            payload = phase_input(phase) if phase_input else None
            pipe = {'input':payload} if payload else {'stdin':sp.DEVNULL}
            result = sp.run([*limited(mib), *cmd, policy + "runpy.run_path('/lab/suite.py', run_name='__main__')",
                             phase, str(mib)], timeout=270, **pipe)
            check(result.returncode == 0, 'Linux smoke failed during ' + phase)
        print(json.dumps({'passed': True, 'profile': profile, 'capacityValidated': False}))
    finally:
        # Restrict cleanup to the uniquely named local resources we created.
        if not detached:
            sp.run([*docker, 'rm', '-f', name], stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=30)
            sp.run([*docker, 'volume', 'rm', volume], check=True, stdout=sp.DEVNULL, timeout=30)


def certificate(dir, name, kind, days=1):
    dir.mkdir()
    key, cert = dir / 'tls-key.pem', dir / 'tls-cert.pem'
    sp.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', str(days), '-keyout',
            key, '-out', cert, '-subj', '/CN=' + name, '-addext', 'subjectAltName=' + kind + ':' + name,
            '-addext', 'basicConstraints=critical,CA:FALSE'], check=True, timeout=45, stderr=sp.DEVNULL)
    return key, cert


def exercise(instance, ca, account, token, cookies, on_session=None):
    cfg = json.loads((instance / 'config.json').read_text())
    app = Path(json.loads((instance / 'current.json').read_text())['current'])
    public = cfg['port'] == 8447
    host = DOMAIN if public else LOOP
    check(cfg['listenHost'] == ('0.0.0.0' if public else LOOP), 'Unexpected bind setting')
    ctx = ssl.create_default_context(cafile=str(ca))

    def api(path, body=None, cookie=None, collector=False, extra=None, method=None):
        conn = http.client.HTTPSConnection(host, cfg['port'], context=ctx, timeout=15)
        headers = {'Authorization': 'Bearer ' + token} if collector else {
            'sec-fetch-site': 'same-origin', 'x-mily-request': 'monitor', 'origin': cfg['origin']}
        if cookie:
            headers['cookie'] = cookie
        if body:
            headers['content-type'] = 'application/json'
        try:
            conn.request(method or ('POST' if body else 'GET'), path, json.dumps(body) if body else None,
                         headers={**headers, **(extra or {})})
            response = conn.getresponse()
            data = response.read(1024*1024)
            return response.status, response.getheader('Set-Cookie'), data
        finally:
            conn.close()

    started=time.monotonic()
    with tempfile.TemporaryFile(dir='/tmp') as errors:
        service = sp.Popen([cfg['node'], app / 'cli.mjs', 'serve', instance], stdout=sp.PIPE,
                           stdin=sp.DEVNULL, stderr=errors)
        diagnostic=os.dup(errors.fileno())
    try:
        check(select.select([service.stdout], [], [], 90)[0], 'Timed out before ready')
        ready = json.loads(service.stdout.readline() or b'{}')
        if not ready:
            # Only fixed failure categories from the synthetic guest, never a raw log.
            status=service.wait(timeout=10)
            log=os.pread(diagnostic,8192,0)
            codes=['EADDRINUSE','ENOENT','EACCES','Release checksum mismatch','Unsupported release',
                   'Service exited','Service startup timeout','Out of memory','Segmentation fault',
                   'uncaught target signal','clock','SQLite','database','lock','TLS','migration','Service startup timeout']
            print(json.dumps(dict(exit=status,causes=[k for k in codes if k.encode() in log])))
        identity=ready.get('identityFailure')
        print(json.dumps(dict(startupMs=round((time.monotonic()-started)*1000),
            identityFailure=identity if identity in (None,'spawn_error','startup_timeout','process_exit') else 'other')))
        check(ready.get('event') == 'ready' and ready.get('origin') == cfg['origin'], 'Startup failure')
        check(ready.get('identityAvailable') is True, 'Identity unavailable')
        # Kernel binding stays private throughout. Verify the actual Linux socket.
        sockets = {line.split()[1] for line in Path('/proc/net/tcp').read_text().splitlines()[1:]
                   if line.split()[3] == '0A'}
        listener = ('00000000' if public else '0100007F') + f":{cfg['port']:04X}"
        kernel = f':{3011:04X}'
        check(listener in sockets and '0100007F' + kernel in sockets and
              '00000000' + kernel not in sockets, 'Unexpected listeners')
        check(api('/')[0] == 200, 'HTTPS root failed')
        if public:
            check(api('/', extra={'host': DOMAIN})[0] == 421, 'Unexpected Host accepted')
            check(api('/monitor/api/login', account, extra={'origin': 'https://' + DOMAIN})[0] == 403,
                  'Unexpected Origin accepted')
        for prior in cookies:
            check(api('/monitor/api/businesses', cookie=prior)[0] == 401, 'Stale session accepted')
        status, value, _ = api('/monitor/api/login', account)
        check(status == 200 and value, 'Login failed')
        cookie = value.split(';', 1)[0]
        if on_session is not None:
            return on_session(api, cookie, ready)
        path = '/monitor/api/businesses/synthetic/test/host'
        check(api('/monitor/api/businesses/other/test/host', cookie=cookie)[0] == 404, 'Scope violation')

        def latest():
            status, _, data = api(path, cookie=cookie)
            check(status == 200, 'Cannot read assigned host')
            return next(item['value'] for item in json.loads(data)['checks'] if item['id'] == 'uptime')

        seq = len(cookies) + 1
        check(latest() == (None if seq == 1 else seq-1), 'Previous host sample not preserved')
        sample = {'schema_version': 1, 'sequence': seq, 'stream_id': 'a'*32,
                  'observed_at': int(time.time()*1000), 'values': {'uptime': seq, 'memory': 0.2,
                  'cpu': 0.2, 'disk': 0.3, 'inode': 0.1}}
        status, _, receipt = api('/collector/v1/host', sample, collector=True)
        check(status == 200 and json.loads(receipt)['status'] == 'stored', 'Collector failed')
        check(latest() == seq, 'New host sample not readable')
        print(json.dumps({'origin': cfg['origin'], 'bind': cfg['listenHost'], 'verifiedTLS': True,
                          'identityAvailable': True, 'login': 200, 'readHost': 200,
                          'sampleSequence': seq, 'staleCookiesRejected': len(cookies)}))
        return cookie
    finally:
        os.close(diagnostic)
        if service.poll() is None:
            service.terminate()
            check(service.wait(timeout=30) == 0, 'Service shutdown failed')


def guest():
    phase, mib = sys.argv[1:]
    lab = Path('/lab')
    check(Path.cwd() == lab and os.getuid() == 1000 and
          {p.name for p in Path('/sys/class/net').iterdir()} == {'lo'}, 'Isolated container required')
    group = Path('/sys/fs/cgroup')
    for file, limit in {'memory.max': str(int(mib) * 1024**2), 'memory.swap.max': '536870912',
                        'cpu.max': '100000 100000', 'pids.max': '256'}.items():
        check((group / file).read_text().strip() == limit, 'Unexpected cgroup limit')
    old, new, release, tls = [lab / p for p in ['old', 'new', 'release', 'tls']]
    prior = old / 'versions' / OLD_ID
    index = json.loads((release / 'release-index.json').read_text())
    check(index['sourceReleaseId'] == OLD_ID and index['version'] == '0.1.0-alpha.1-test.e025',
          'Unexpected release lineage')
    print(json.dumps({'release': index['releaseId'], 'stage': phase, 'network': 'none'}))
    spec = importlib.util.spec_from_file_location('migration', release / 'migrate.py')
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    if phase == 'old':
        new.mkdir()
        initialize(old, prior, tls, lab)
    account = json.loads(Path('accounts').read_text())['accounts'][0]
    token = Path('token').read_text()
    instance = old / 'instance'
    old_cert = lab / 'local/tls-cert.pem'
    if phase == 'old':
        first = exercise(instance, old_cert, account, token, [])
        migration.transfer(old, new, release, tls)
        Path('cookies').write_text(json.dumps([first]))
    elif phase == 'new':
        cookies = json.loads(Path('cookies').read_text())
        second = exercise(new / 'instance', tls / 'tls-cert.pem', account, token, cookies)
        migration.transfer(old, new, release, tls, reverse=True)
        Path('cookies').write_text(json.dumps([*cookies, second]))
    else:
        exercise(instance, old_cert, account, token, json.loads(Path('cookies').read_text()))
    events = dict(line.split() for line in (group / 'memory.events').read_text().splitlines())
    check(events['oom'] == events['oom_kill'] == '0', 'Memory event detected')


def initialize(old, prior, tls, lab):
    instance = old / 'instance'
    node, cli = prior / 'bin/node', prior / 'app/cli.mjs'
    key, cert = certificate(lab / 'local', LOOP, 'IP')
    certificate(tls, DOMAIN, 'DNS')
    code = ('import {hashPassword} from "' + str(prior / 'app/password.mjs') + '";'
            'import {randomBytes} from "node:crypto";process.stdout.write(Buffer.from('
            'await hashPassword("operator",randomBytes(24).toString("hex"))).toString("hex"));')
    digest = sp.check_output([node, '--input-type=module', '-e', code], timeout=90).decode()
    account = {'username': 'operator', 'passwordHash': digest}
    scope = {'businessId': 'synthetic', 'environment': 'test'}
    (old / 'active.json').write_text(json.dumps({'releaseId': OLD_ID}))
    Path('site').write_text(json.dumps({'origin': 'https://127.0.0.1:8448', 'listenHost': LOOP,
        'port': 8448, 'kernelPort': 3011, 'node': str(node), 'workerd': str(prior / 'bin/workerd')}))
    Path('accounts').write_text(json.dumps({'accounts': [account], 'businesses': [
        {'id': 'synthetic', 'name': 'test', 'environment': 'test'}],
        'grants': [{'subject': 'operator', **scope}]}))
    Path('collector').write_text(json.dumps({'id': 'local', 'ttlMs': 180000, **scope}))
    init = sp.check_output([node, cli, 'init', prior / 'app', instance, 'site', 'accounts', key, cert],
                           timeout=120)
    check(json.loads(init)['initialized'], 'Initialization failed')
    install = sp.check_output([node, cli, 'install-collector', instance, 'collector', 'token'], timeout=60)
    check(json.loads(install)['installed'], 'Collector enrollment failed')


if __name__ == '__main__':
    if __file__ == '/lab/suite.py':
        try:
            guest()
        finally:
            group = Path('/sys/fs/cgroup')
            print(json.dumps({'events': dict(line.split() for line in (group / 'memory.events').read_text().splitlines()),
                              'peak': int((group / 'memory.peak').read_text())}))
    else:
        host()
