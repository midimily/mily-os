"""Two offline, allowlisted amd64 kits. Sign the exact role-bound archive digest."""
import base64
import gzip
import hashlib
import io
import os
from pathlib import Path
import stat
import subprocess as sp
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[3]
KEY = ROOT/'.local/release-signing/test-ed25519-private.pem'
PIN = '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
NODE_SRI = 'vRk8mXc3mi3oveQf8wNrLKMuJWK7mBEi2ASQ8+Tv/0QjebLcsdodqVzE0xvCKPZ3575pG2jfWsKnfCVkoeIKTw=='
COMMON = ['deploy/e040/install.sh', 'tools/monitoring-kit/input.mjs', 'p0/platform/private-file.mjs',
          'p0/platform/notifications.mjs']
KITS = {
    'observer': ('e040b-observer', [*COMMON, 'deploy/e040/mily-observer.service', 'deploy/e040/notify.conf',
        'deploy/e040/probe-check.mjs', 'scripts/platform-observer.mjs', 'scripts/platform-channels.mjs',
        'scripts/lib/foundation.mjs', 'p0/platform/observer.mjs', 'p0/platform/self-check.mjs']),
    'trial': ('e041a-trial', [*COMMON, 'deploy/e041/trial.mjs', 'deploy/e041/offline.mjs',
        'deploy/e041/operator.py', 'p0/analysis/trial.mjs', 'p0/analysis/platform.mjs',
        'p0/analysis/cost.mjs', 'p0/analysis/e033-ranking.mjs', 'p0/analysis/openai.mjs'])
}


def require(ok):
    if not ok:
        raise ValueError('Unsafe or mismatched kit')


def regular(path):
    s = path.lstat()
    require(path.resolve() == path and stat.S_ISREG(s.st_mode) and s.st_nlink == 1)
    return path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def openssl(*args):
    return sp.check_output(['openssl', *args])


def verify(folder, role):
    label, names = KITS[role]
    pub = regular(folder/'test-signing-public.pem')
    require(digest(openssl('pkey','-pubin','-in',pub,'-outform','DER')) == PIN)
    sums = regular(folder/'SHA256SUMS')
    openssl('pkeyutl','-verify','-pubin','-inkey',pub,'-rawin','-in',sums,'-sigfile',regular(folder/'SHA256SUMS.sig'))
    archive = regular(folder/(label+'.tar.gz'))
    require(set(folder.iterdir()) == {archive,pub,sums,folder/'SHA256SUMS.sig'})
    sha = digest(archive.read_bytes())
    require(sums.read_bytes() == f'{sha}  {archive.name}\n'.encode())
    with tarfile.open(archive,'r:gz') as tar:
        files = sorted([*names,'ROLE','bin/node','bin/NODE-LICENSE','FILES.sha256'])
        require(tar.getnames() == files and all(m.isfile() for m in tar))
        require(tar.extractfile('ROLE').read() == (role+'\n').encode())
        checks = ''.join(f'{digest(tar.extractfile(f).read())}  {f}\n' for f in files if f != 'FILES.sha256')
        require(checks.encode() == tar.extractfile('FILES.sha256').read())
        require(tar.getmember('bin/node').mode == 0o755)
    print(f'Verified {label} {sha}')


def runtime():
    data = regular(ROOT/'.local/release-runtime/node.tgz').read_bytes()
    require(hashlib.sha512(data).digest() == base64.b64decode(NODE_SRI))
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as tar:
        return {'bin/node':tar.extractfile('package/bin/node').read(),
                'bin/NODE-LICENSE':tar.extractfile('package/LICENSE').read()}


def build(role, node):
    label, names = KITS[role]
    s = regular(KEY).stat()
    require(s.st_uid == os.getuid() and not s.st_mode & 0o077)
    require(digest(openssl('pkey','-in',KEY,'-pubout','-outform','DER')) == PIN)
    contents = {name:regular(ROOT/name).read_bytes() for name in names}
    contents.update(node)
    contents['ROLE'] = (role+'\n').encode()
    contents['FILES.sha256'] = ''.join(f'{digest(contents[f])}  {f}\n' for f in sorted(contents)).encode()
    parent = ROOT/'artifacts'
    parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=parent) as stage:
        folder = Path(stage)/label
        folder.mkdir(mode=0o700)
        archive = folder/(label+'.tar.gz')
        with gzip.GzipFile(filename='',fileobj=archive.open('xb'),mode='wb',mtime=0,compresslevel=6) as gz:
            with tarfile.open(fileobj=gz,mode='w|') as tar:
                for name, data in sorted(contents.items()):
                    item=tarfile.TarInfo(name)
                    item.mode=0o755 if name=='bin/node' else 0o644
                    item.size=len(data)
                    tar.addfile(item,io.BytesIO(data))
        sha = digest(archive.read_bytes())
        sums=folder/'SHA256SUMS'
        sums.write_bytes(f'{sha}  {archive.name}\n'.encode())
        (folder/'test-signing-public.pem').write_bytes(openssl('pkey','-in',KEY,'-pubout'))
        (folder/'SHA256SUMS.sig').write_bytes(openssl('pkeyutl','-sign','-inkey',KEY,'-rawin','-in',sums))
        verify(folder,role)
        dest=parent/(label+'-'+sha[:12])
        if dest.exists():
            verify(dest,role)
        else:
            folder.rename(dest)
        print(dest)


if __name__ == '__main__':
    os.umask(0o077)
    if sys.argv[1:] == ['build-trial']:
        build('trial',runtime())
    elif sys.argv[1:] == ['build']:
        node=runtime()
        for role in KITS:
            build(role,node)
    elif len(sys.argv)==4 and sys.argv[1]=='verify' and sys.argv[2] in KITS:
        verify(Path(sys.argv[3]).absolute(),sys.argv[2])
    else:
        sys.exit('Usage: pack.py build | build-trial | verify observer|trial DIRECTORY')
