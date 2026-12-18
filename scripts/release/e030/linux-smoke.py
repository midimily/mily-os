"""Mac -> disposable offline Debian 13 amd64. No SSH to VPS, bind mount, or real credentials."""
from pathlib import Path
import importlib.util
import subprocess as sp
import sys
import io
import tarfile

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[2]
kit=Path(sys.argv[1]).resolve()
def module(home):
    spec=importlib.util.spec_from_file_location('field',home/'field.py')
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

old=module(ROOT/'artifacts/e029-vps')
new=module(kit)
info,_=new.verified()
item,agent=old.verified('A')
preflight=new.remote(info,'check')[1].split('/bin/bash deploy/e030/a.sh check')[0]
suite="""
set -euo pipefail
mkdir -p /opt/viteai-product
bash upload < agent
bash install
bash storage | tee storage.log
test "$(grep -c 'storage_sample' storage.log)" = 3
tar xzf receiver
bash stage < addon
base=/opt/mily-e029-a-"""+item['sha256'][:16]+"""
root=/opt/mily-e030-"""+info['hashes'][new.ARCHIVE][:16]+"""
(cd "$root"; sha256sum -c node.sha256)
install -d -o mily-collector -g mily-collector -m 0700 probe
cd probe
runuser -u mily-collector -- openssl req -x509 -newkey rsa:2048 -nodes -keyout key -out cert -days 1 -subj /CN=mily.midimily.com -addext subjectAltName=DNS:mily.midimily.com 2>/dev/null
runuser -u mily-collector -- env NODE_EXTRA_CA_CERTS="$PWD/cert" "$base/agent/bin/node" /tmp/e030/loopback.mjs "$root" "$base"
"""
docker=['docker','--host','unix://'+str(Path.home()/'.colima/mily-os-p0/docker.sock')]
cmd=[*docker,'run','--rm','--pull=never','-i','--network','none','--platform','linux/amd64',
     '--add-host','mily.midimily.com:127.0.0.1','--memory','1g','--user','0','--entrypoint','/bin/bash',
     'mily-kit-test:collector','-ec','mkdir /tmp/e030; cd /tmp/e030; tar xf -; timeout 140 bash suite']
with sp.Popen(cmd,stdin=sp.PIPE) as p:
    with tarfile.open(mode='w|',fileobj=p.stdin) as tar:
        for name,path in [('agent',agent),('receiver',old.verified('B')[1]),('addon',kit/new.ARCHIVE),
                          ('loopback.mjs',HERE/'loopback.mjs')]:
            tar.add(path,arcname=name)
        for name,data in [('upload',old.remote('A','upload',[])[0]),('install',old.remote('A','install',[])[0]),
                          ('storage',new.remote(info,'storage')[1]),
                          ('stage',preflight),('suite',suite)]:
            f=tarfile.TarInfo(name)
            f.size=len(data.encode())
            tar.addfile(f,io.BytesIO(data.encode()))
    p.stdin.close()
    sys.exit(p.wait(timeout=170))
