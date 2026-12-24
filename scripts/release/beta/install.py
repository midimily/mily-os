"""Fresh install only, invoked over a pinned human SSH connection. Debian 12."""
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import time

BASE = Path('/opt/mily-os/e025/bin')
APP = Path('/opt/mily-os/beta-invite')
STATE = Path('/srv/mily-beta')
INSTANCE = STATE / 'data/instance'
SERVICE = 'mily-beta.service'
UNIT = Path('/etc/systemd/system') / SERVICE
ACCOUNT = 'mily-beta'
PIN = '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
INDEX = 'ad444433272bfdc35459e0fbfe278de7dbd9ebcc65bf448c65e7a2864a580573'
PORT = 18447
KERNEL = 13011
ENV = {'PATH':'/usr/sbin:/usr/bin:/sbin:/bin', 'LANG':'C.UTF-8', 'SYSTEMD_PAGER':'cat'}


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def run(*args, **kwargs):
    return subprocess.run(args, check=True, env=ENV, stdout=subprocess.PIPE, timeout=70, **kwargs).stdout


def alpha():
    state = run('systemctl','show','mily-platform-e025.service','-p','InvocationID','--value').strip()
    page = run('curl','-fsS','--max-time','8','--resolve','mily.midimily.com:8447:127.0.0.1',
               'https://mily.midimily.com:8447/')
    require(state and hashlib.sha256(page).hexdigest()==INDEX, 'E050 baseline mismatch')
    return state


def unpack(stage, data):
    seen = set()
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive:
        for item in archive:
            name = item.name
            require(re.fullmatch(r'[a-zA-Z0-9_./-]+',name) and name not in seen and
                    not set(name.split('/')).intersection({'','..','.'}) and
                    (name.split('/')[0] in ('app','maintenance') or name=='mily-beta.service'),
                    'Invalid release path')
            seen.add(name)
            path = stage / name
            if item.isdir():
                path.mkdir()
                path.chmod(0o755)
            else:
                require(item.isreg() and not item.linkname,'Invalid release type')
                with archive.extractfile(item) as source, path.open('xb') as target:
                    shutil.copyfileobj(source,target)
                path.chmod(0o644)
    require({'app/cli.mjs','app/release.json','app/agent.zip','mily-beta.service',
             'maintenance/scripts/beta/operator.mjs'} <= seen,'Incomplete package')


def install():
    os.umask(0o077)
    require(os.getuid()==0 and Path('/etc/debian_version').read_text().startswith('12.'),'Wrong system')
    require(all(not os.path.lexists(p) for p in (UNIT,APP,STATE)),'Refusing an existing installation')
    require(not run('systemctl','show',SERVICE,'-p','FragmentPath','--value').strip(),'Service exists')
    for parent in (APP.parent, STATE.parent, UNIT.parent, BASE):
        require(parent.resolve(strict=True)==parent and parent.stat().st_uid==0 and
                not parent.stat().st_mode & 0o022,'Untrusted parent')
    for binary,expected in [('node','bc17c508ffeed0ec622934f9b7fa72f8e78da65350e63c3eceb56fa688aa5e12'),
                            ('workerd','422db7e0d34d68b4adbbf1c25bdfb06a378590debe07e3e9417e05273843d5ef')]:
        path = BASE/binary
        require(path.resolve()==path and path.stat().st_uid==0 and not path.stat().st_mode & 0o022 and
                hashlib.sha256(path.read_bytes()).hexdigest()==expected,'Unexpected runtime')
    for port in [PORT,KERNEL]:
        with socket.socket() as s:
            s.bind(('127.0.0.1',port))
    before = alpha()
    public,signature = sys.stdin.buffer.read(44),sys.stdin.buffer.read(64)
    size = int.from_bytes(sys.stdin.buffer.read(4),'big')
    require(hashlib.sha256(public).hexdigest()==PIN and 0<size<=16000000,'Wrong signing key or length')
    data = sys.stdin.buffer.read(size)
    enrollment = json.loads(sys.stdin.buffer.read(4096))
    require([a['username'] for a in enrollment['accounts']]==['manager','developer','reviewer'] and
            enrollment['businesses']==[] and enrollment['grants']==[],'Unexpected enrollment')
    with tempfile.TemporaryDirectory(dir=APP.parent) as d:
        tmp = Path(d)
        for file,body in [('release',data),('public',public),('sig',signature)]:
            (tmp/file).write_bytes(body)
        run('openssl','pkeyutl','-verify','-pubin','-keyform','DER','-inkey',tmp/'public',
            '-rawin','-in',tmp/'release','-sigfile',tmp/'sig')
        stage = tmp/'stage'
        stage.mkdir()
        unpack(stage,data)
        build = json.loads((stage/'app/release.json').read_text())
        require(build['buildId'].startswith('beta-invite-') and build['betaTest']['renewal']==1 and
                build['invitation']['agentSha256']==hashlib.sha256((stage/'app/agent.zip').read_bytes()).hexdigest(),
                'Wrong profile')
        print('Signature and E050 baseline verified',flush=True)
        run('useradd','--system','--user-group','--no-create-home','--home-dir',STATE,
            '--shell','/usr/sbin/nologin',ACCOUNT)
        user = pwd.getpwnam(ACCOUNT)
        stage.chmod(0o755)
        stage.rename(APP)
    run('install','-d','-m','0750','-o','root','-g',ACCOUNT,STATE)
    run('install','-d','-m','0700','-o',ACCOUNT,'-g',ACCOUNT,STATE/'data',STATE/'operator')
    config = dict(node=str(BASE/'node'),workerd=str(BASE/'workerd'),listenHost='127.0.0.1',
                  origin='https://localhost:18447',port=PORT,kernelPort=KERNEL)
    def worker(*args):
        return run('runuser','-u',ACCOUNT,'--',*args,cwd=STATE/'data')
    with tempfile.TemporaryDirectory(dir='/run') as d:
        tmp = Path(d)
        for name,body in [('config',config),('enroll',enrollment)]:
            (tmp/name).write_text(json.dumps(body))
            os.chown(tmp/name,user.pw_uid,user.pw_gid)
        os.chown(tmp,user.pw_uid,user.pw_gid)
        worker('openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
               '-nodes','-days','180','-keyout',tmp/'key','-out',tmp/'cert','-subj','/CN=localhost',
               '-addext','subjectAltName=DNS:localhost','-addext','basicConstraints=critical,CA:FALSE',
               '-addext','extendedKeyUsage=serverAuth')
        result = json.loads(worker(BASE/'node',APP/'app/cli.mjs','init',APP/'app',INSTANCE,
                                   tmp/'config',tmp/'enroll',tmp/'key',tmp/'cert'))
        require(result['initialized'] and result['buildId']==build['buildId'],'Initialization failed')
    print('Empty private instance initialized',flush=True)
    with UNIT.open('xb') as f:
        f.write((APP/SERVICE).read_bytes())
    UNIT.chmod(0o644)
    run('systemctl','daemon-reload')
    run('systemctl','start',SERVICE)
    try:
        for attempt in range(40):
            try:
                page = worker('curl','-fsS','--max-time','4','--cacert',INSTANCE/'tls-cert.pem',
                              '--resolve','localhost:18447:127.0.0.1',config['origin']+'/')
                break
            except subprocess.CalledProcessError:
                time.sleep(0.5)
        else:
            raise RuntimeError('No private HTTPS response')
        require(hashlib.sha256(page).hexdigest()==build['files']['index.html'],'Wrong Beta page')
        require(alpha()==before,'E050 changed')
        run('systemctl','enable',SERVICE)
    except BaseException:
        run('systemctl','stop',SERVICE)
        raise
    print(json.dumps(dict(build=build['buildId'], e050Unchanged=True, betaHomeVerified=True,
                          agentSha256=build['invitation']['agentSha256'])))


if __name__=='__main__':
    install()
