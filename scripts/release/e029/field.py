"""Mac operator entry. Pinned packages and fixed operations, no generic remote commands."""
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

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
BUNDLED = (HERE/'release-index.json').is_file()
DEFAULT = HERE if BUNDLED else ROOT/'artifacts/e029-vps'
HOSTS = HERE/'hosts.json' if BUNDLED else ROOT/'.local/e029/hosts.json'
PIN = '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
OPENSSL = '/opt/homebrew/opt/openssl@3/bin/openssl'
if not Path(OPENSSL).is_file():
    OPENSSL = shutil.which('openssl')
OPS = {'A':{'upload','install','check','once','status','backup','rollback'},
       'B':{'upload','preview','enroll','status','rotate','backup','rollback','resume','recover'}}


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def signature(path, key):
    sp.run([OPENSSL,'pkeyutl','-verify','-pubin','-inkey',key,'-rawin','-in',path,
            '-sigfile',str(path)+'.sig'],check=True,stdout=sp.DEVNULL,stderr=sp.PIPE)


def verified(role, folder=DEFAULT):
    key = folder/'test-signing-public.pem'
    der = sp.check_output([OPENSSL,'pkey','-pubin','-in',key,'-outform','DER'])
    require(hashlib.sha256(der).hexdigest()==PIN,'Untrusted signer')
    index = folder/'release-index.json'
    signature(index,key)
    meta = json.loads(index.read_bytes())
    require(meta['version']=='0.1.0-alpha.1-test.e029' and meta['signer']==PIN,'Wrong release')
    if BUNDLED:
        for file in ['field.sh','field.py','hosts.json']:
            require(hashlib.sha256((HERE/file).read_bytes()).hexdigest()==meta['operatorFiles'][file],
                    'Changed operator file or target address')
    item = meta['releases'][role]
    expected = 'mily-os-e029-'+role+'-debian'+('13' if role=='A' else '12')+'-amd64.tar.gz'
    require(item['archive']==expected,'Wrong role archive')
    path = folder/expected
    signature(path,key)
    require(hashlib.sha256(path.read_bytes()).hexdigest()==item['sha256'],'Wrong archive hash')
    return item, path


def remote(role, action, args, folder=DEFAULT):
    item,archive = verified(role,folder)
    sha = item['sha256']
    dest = '/opt/mily-e029-'+role.lower()+'-'+sha[:16]
    version = '13' if role=='A' else '12'
    marker = '/opt/viteai-product' if role=='A' else '/opt/mily-os/e025'
    header = f"""set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
test "$(id -u)" = 0
test "$(uname -m)" = x86_64
grep -qx 'ID=debian' /etc/os-release
grep -qx 'VERSION_ID="{version}"' /etc/os-release
test -d {marker}
dest={dest}
"""
    if action == 'upload':
        key = base64.b64encode((folder/'test-signing-public.pem').read_bytes()).decode()
        sig = base64.b64encode(Path(str(archive)+'.sig').read_bytes()).decode()
        header += f"""tmp=$(mktemp -d /opt/.mily-e029.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
cat > package.tar.gz
echo '{sha}  package.tar.gz' | sha256sum --strict -c - >/dev/null
echo '{key}' | base64 -d > key.pem
echo '{sig}' | base64 -d > signature
test "$(openssl pkey -pubin -in key.pem -outform DER | sha256sum | cut -d' ' -f1)" = '{PIN}'
openssl pkeyutl -verify -pubin -inkey key.pem -rawin -in package.tar.gz -sigfile signature >/dev/null
if [[ ! -e $dest && ! -L $dest ]]; then
  umask 022
  tar --no-same-owner -xzf package.tar.gz
  mv -T -n E029-{role} "$dest"
  umask 077
fi
"""
    header += fr"""cd "$dest"
test "$(pwd -P)" = "$dest"
test "$(stat -c %u:%a .)" = 0:755
test -z "$(find . \( ! -user root -o -perm /022 -o -type l \) -print -quit)"
test "$(openssl pkey -pubin -in test-signing-public.pem -outform DER | sha256sum | cut -d' ' -f1)" = '{PIN}'
openssl pkeyutl -verify -pubin -inkey test-signing-public.pem -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig >/dev/null
sha256sum --strict -c SHA256SUMS >/dev/null
"""
    if action=='upload':
        return header+f'echo "Verified E029 {role} $dest"',archive
    entry = ['/bin/bash','./a.sh'] if role=='A' else ['/usr/bin/python3','-I','-B','./b.py']
    return header+'exec '+shlex.join(entry+[action,*args]),None


def ssh(role, action, args, payload=b'', private=False):
    hosts = json.loads(HOSTS.read_bytes())
    require(set(hosts)=={'A','B'} and hosts['A']!=hosts['B'],'Two different targets required')
    address = str(ipaddress.IPv4Address(hosts[role]))
    code,archive = remote(role,action,args)
    command = ['ssh','-T','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
               '-o','ConnectTimeout=12','-o','ServerAliveInterval=15','root@'+address,
               '/bin/bash -c '+shlex.quote(code)]
    print('E029',role,address,action,flush=True)
    if archive:
        with archive.open('rb') as stream:
            sp.run(command,stdin=stream,check=True)
    else:
        return sp.run(command,input=payload,check=True,stdout=sp.PIPE if private else None).stdout


def main(argv):
    if argv==['verify']:
        for role in ('B','A'):
            item,_ = verified(role)
            print('Verified',role,item['archive'],item['sha256'])
        return
    if len(argv)==2 and argv[0]=='transfer' and re.fullmatch('[0-9a-f]{32}',argv[1]):
        verified('A')
        token = ssh('B','handoff',argv[1:],b'E029-transfer\n',private=True)
        require(re.fullmatch(rb'mi_[a-zA-Z0-9_-]{43}',token),'Handoff rejected')
        ssh('A','receive',[],token)
        return
    require(len(argv)>=2,'Expected A/B action or transfer transaction-id')
    role,action,*args=argv
    role=role.upper()
    require(action in OPS.get(role,set()),'Unknown action')
    if role=='B' and action in ('preview','enroll','rotate','rollback'):
        require(len(args)==1 and re.fullmatch('[a-z][a-z0-9_]{0,127}',args[0]),'Explicit internal account required')
    elif role=='B' and action=='recover':
        require(len(args)==1 and re.fullmatch('[0-9a-f]{32}',args[0]),'Transaction ID required')
    else:
        require(not args,'Unexpected arguments')
    ssh(role,action,args)


if __name__=='__main__':
    try:
        main(sys.argv[1:])
    except (RuntimeError,sp.SubprocessError,OSError,KeyError,ValueError) as e:
        sys.exit('E029 stopped: '+ (str(e) if isinstance(e,RuntimeError) else type(e).__name__+' (see operation output)'))
