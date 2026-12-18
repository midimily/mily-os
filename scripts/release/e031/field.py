"""Mac operator. No arbitrary SSH targets or commands."""
import base64
import hashlib
import ipaddress
import json
from pathlib import Path
import re
import shlex
import shutil
import subprocess as sp
import sys
import time

HERE=Path(__file__).resolve().parent
PIN='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
OPENSSL='/opt/homebrew/opt/openssl@3/bin/openssl'
if not Path(OPENSSL).is_file():
    OPENSSL=shutil.which('openssl')
OPS=('check','enable','status','disable')


def require(ok):
    if not ok:
        raise ValueError('Invalid E031 input or signature')


def verified():
    key=HERE/'test-signing-public.pem'
    der=sp.check_output([OPENSSL,'pkey','-pubin','-in',key,'-outform','DER'])
    require(hashlib.sha256(der).hexdigest()==PIN)
    for file in ('release-index.json','E031-A.tar.gz','E031-B.tar.gz'):
        sp.run([OPENSSL,'pkeyutl','-verify','-pubin','-inkey',key,'-rawin','-in',HERE/file,
                '-sigfile',HERE/(file+'.sig')],check=True,stdout=sp.DEVNULL)
    info=json.loads((HERE/'release-index.json').read_bytes())
    require(info['version']=='0.1.0-alpha.1-test.e031' and info['productionReady'] is False and
            set(info['hashes'])=={'field.py','field.sh','hosts.json','E031-A.tar.gz','E031-B.tar.gz'})
    for name,h in info['hashes'].items():
        require(hashlib.sha256((HERE/name).read_bytes()).hexdigest()==h)
    hosts=json.loads((HERE/'hosts.json').read_bytes())
    require(set(hosts)=={'A','B'} and hosts['A']!=hosts['B'])
    for role in hosts:
        require(re.fullmatch('[a-f0-9]{64}',info['inventories'][role]))
    return info,{k:str(ipaddress.IPv4Address(v)) for k,v in hosts.items()}


def remote(info,role,action,deadline=None):
    require(role in ('A','B') and (action in OPS or (role,action)==('B','ready')))
    file='E031-'+role+'.tar.gz'
    sha=info['hashes'][file]
    osver,marker=('13','/opt/viteai-product') if role=='A' else ('12','/opt/mily-os/e025')
    encode=lambda name:base64.b64encode((HERE/name).read_bytes()).decode()
    cmd=f"""set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8
[[ $EUID == 0 && $(uname -m) == x86_64 && -d /run/systemd/system && -d {marker} ]]
grep -qx 'ID=debian' /etc/os-release
grep -qx 'VERSION_ID="{osver}"' /etc/os-release
dest=/opt/mily-e031-{role.lower()}-{sha[:16]}
"""
    if deadline is not None:
        cmd+=f'[[ $(date +%s) -le {int(deadline)} ]] || exit 2\n'
    payload=b''
    if action in ('enable','check'):
        payload=(HERE/file).read_bytes()
        cmd+=f"""tmp=$(mktemp -d /opt/.e031.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
cat > release
echo "{sha}  release" | sha256sum -c --strict --status -
echo '{encode('test-signing-public.pem')}' | base64 -d > key
echo '{encode(file+'.sig')}' | base64 -d > sig
test "$(openssl pkey -pubin -in key -outform DER | sha256sum | cut -d' ' -f1)" = {PIN}
openssl pkeyutl -verify -pubin -inkey key -rawin -in release -sigfile sig >/dev/null
if [[ ! -e $dest && ! -L $dest ]]; then
  (umask 022; tar -xzf release --no-same-owner)
  mv -nT E031-{role} "$dest"
fi
"""
    cmd+=fr"""cd "$dest"
test "$(pwd -P)" = "$dest"
test "$(stat -c %u:%a .)" = 0:755
test -z "$(find . \( ! -user root -o -perm /022 -o -type l -o ! \( -type f -o -type d \) -o \( -type f -links +1 \) \) -print -quit)"
echo "{info['inventories'][role]}  SHA256SUMS" | sha256sum --strict --status -c -
sha256sum --strict --status -c SHA256SUMS
test "$(find . -type f | wc -l)" -eq $(($(wc -l < SHA256SUMS)+1))
/bin/bash manage.sh {action} {role}
"""
    return cmd,payload


def main(args):
    info,hosts=verified()
    if args==['verify']:
        print('Verified E031 offline',info['version'],info['inventories'])
        return
    if len(args)!=2 or args[0] not in hosts or args[1] not in OPS:
        sys.exit('Use bash field.sh verify | A/B check/enable/status/disable')
    def run(role,op,deadline=None):
        code,payload=remote(info,role,op,deadline)
        print('E031',role,hosts[role],op,flush=True)
        sp.run(['ssh','-T','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
                '-o','ConnectTimeout=12','-o','ServerAliveInterval=15','root@'+hosts[role],
                '/bin/bash -c '+shlex.quote(code)],input=payload,check=True)
    if args==['A','enable']:
        run('B','ready')
        run('A','enable',int(time.time())+120)
    else:
        run(*args)


if __name__=='__main__':
    try:
        main(sys.argv[1:])
    except (OSError,ValueError,KeyError,sp.SubprocessError) as exc:
        sys.exit('E031 stopped. Inspect status before retrying. '+type(exc).__name__)
