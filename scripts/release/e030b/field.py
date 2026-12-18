"""Mac-only, signed, fixed-target E030-B operator."""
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

HERE=Path(__file__).resolve().parent
ARCHIVE='mily-os-platform_0.1.0-alpha.1-test.e030b_debian12_amd64.tar.gz'
PIN='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
OPENSSL='/opt/homebrew/opt/openssl@3/bin/openssl'
if not Path(OPENSSL).is_file():
    OPENSSL=shutil.which('openssl')
ACTIONS=('verify','upload','preview','apply','status','rollback','recover')


def require(ok):
    if not ok:
        raise ValueError('Invalid E030-B input or signature')


def verified():
    key=HERE/'test-signing-public.pem'
    der=sp.check_output([OPENSSL,'pkey','-pubin','-in',key,'-outform','DER'])
    require(hashlib.sha256(der).hexdigest()==PIN)
    for name in ['release-index.json',ARCHIVE]:
        sp.run([OPENSSL,'pkeyutl','-verify','-pubin','-inkey',key,'-rawin','-in',HERE/name,
                '-sigfile',HERE/(name+'.sig')],check=True,stdout=sp.DEVNULL)
    info=json.loads((HERE/'release-index.json').read_bytes())
    require(info['archive']==ARCHIVE and info['role']=='platform' and info['version']=='0.1.0-alpha.1-test.e030b'
            and info['from']=='e025-ac9e0953c7ba72ed77d31533' and info['productionReady'] is False
            and re.fullmatch('e030b-[a-f0-9]{24}',info['releaseId']) and re.fullmatch('[a-f0-9]{64}',info['inventory'])
            and set(info['operator'])=={'field.sh','field.py','hosts.json'})
    for name,h in {ARCHIVE:info['sha256'],**info['operator']}.items():
        require(hashlib.sha256((HERE/name).read_bytes()).hexdigest()==h)
    hosts=json.loads((HERE/'hosts.json').read_bytes())
    require(set(hosts)=={'A','B'} and hosts['B']!=hosts['A'])
    return info,str(ipaddress.IPv4Address(hosts['B']))


def remote(action,info):
    require(action in ACTIONS[1:])
    code=f"""set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8
[[ $EUID == 0 && $(uname -m) == x86_64 && -d /run/systemd/system ]]
grep -qx 'ID=debian' /etc/os-release
grep -qx 'VERSION_ID="12"' /etc/os-release
cd /opt/mily-os
test "$(pwd -P)" = /opt/mily-os
test "$(stat -c %u .)" = 0
test -z "$(find . -maxdepth 0 -perm /022 -print)"
echo "{info['baseInventory']}  e025/SHA256SUMS" | sha256sum --strict -c - >/dev/null
dest=/opt/mily-os/{info['releaseId']}
"""
    if action=='upload':
        key=base64.b64encode((HERE/'test-signing-public.pem').read_bytes()).decode()
        sig=base64.b64encode((HERE/(ARCHIVE+'.sig')).read_bytes()).decode()
        code+=f"""tmp=$(mktemp -d /opt/mily-os/.e030b.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
cat > input.tar.gz
echo "{info['sha256']}  input.tar.gz" | sha256sum --strict -c - >/dev/null
echo '{key}' | base64 -d > pub
echo '{sig}' | base64 -d > sig
test "$(openssl pkey -pubin -in pub -outform DER | sha256sum | cut -d' ' -f1)" = {PIN}
openssl pkeyutl -verify -pubin -inkey pub -rawin -in input.tar.gz -sigfile sig >/dev/null
if [[ ! -e "$dest" && ! -L "$dest" ]]; then
  umask 022
  tar --no-same-owner -xzf input.tar.gz
  mv -T -n E030B "$dest"
  umask 077
fi
"""
    code+=fr"""cd "$dest"
test "$(pwd -P)" = "$dest"
test "$(stat -c %u:%a .)" = 0:755
test -z "$(find . \( ! -user root -o -perm /022 -o -type l -o ! \( -type f -o -type d \) -o \( -type f -links +1 \) \) -print -quit)"
echo "{info['inventory']}  SHA256SUMS" | sha256sum --strict -c - >/dev/null
test "$(openssl pkey -pubin -in test-signing-public.pem -outform DER | sha256sum | cut -d' ' -f1)" = {PIN}
openssl pkeyutl -verify -pubin -inkey test-signing-public.pem -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig >/dev/null
"""
    if action in ('rollback','recover'):
        # Allow recovery even if a candidate application asset has been lost.
        code+="""for f in upgrade.py index.json; do
  awk -v name="$f" '$2==name' SHA256SUMS | sha256sum --strict -c - >/dev/null
done
"""
    else:
        code+="""
sha256sum --strict -c SHA256SUMS >/dev/null
test "$(find . -type f | wc -l)" -eq $(($(wc -l < SHA256SUMS)+2))
"""
    if action=='upload':
        return code+'echo "Verified E030-B at $dest"\n'
    return code+'exec /usr/bin/python3 -I -B ./upgrade.py '+action+'\n'


def main(argv):
    if len(argv)!=1 or argv[0] not in ACTIONS:
        sys.exit('Use bash field.sh '+' | '.join(ACTIONS))
    action=argv[0]
    info,host=verified()
    if action=='verify':
        print('Verified E030-B offline',info['releaseId'],info['sha256'])
        return
    cmd=['ssh','-T','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
         '-o','ConnectTimeout=12','-o','ServerAliveInterval=15','root@'+host,
         '/bin/bash -c '+shlex.quote(remote(action,info))]
    print('E030-B',host,action,flush=True)
    payload=(HERE/ARCHIVE).read_bytes() if action=='upload' else b''
    sp.run(cmd,input=payload,check=True)


if __name__=='__main__':
    try:
        main(sys.argv[1:])
    except (ValueError,KeyError,OSError,sp.SubprocessError) as exc:
        sys.exit('E030-B stopped. Check status before retrying. '+type(exc).__name__)
