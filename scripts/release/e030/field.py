"""Mac operator. Only a verified, bounded observation may start. No generic command interface."""
import hashlib
import ipaddress
import json
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import time

HERE=Path(__file__).resolve().parent
OPENSSL='/opt/homebrew/opt/openssl@3/bin/openssl'
if not Path(OPENSSL).is_file():
    OPENSSL=shutil.which('openssl')
PIN='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
ARCHIVE='mily-e030-passive.tar.gz'
UNIT='mily-e030-passive.service'

# The diagnostic can run even if /opt has no room to stage another package.
# Use the collector's available blocks and inode counts on the actual queue filesystem.
STORAGE=r"""set -euo pipefail
export LC_ALL=C
data=/srv/mily-collector-e029/private/current/data
[[ $(id -u) != 0 && $(realpath -e "$data") == "$data" ]]
for ((i=1; i<=$1; i++)); do
    if ((i>1)); then sleep 10; fi
    counts=$(stat -f -c '%a %S %d %c' -- "$data")
    awk -v counts="$counts" -v sample="$i" '
      $1=="full" && $2 ~ /^avg10=[0-9]+[.][0-9]+$/ { io=substr($2,7); found=1 }
      END {
        if (!found || io+0>100 || split(counts,n," ")!=4) exit 2
        for(j=1;j<=4;j++) if(n[j]!~/^[0-9]+$/) exit 2
        if(n[2]+0<=0 || n[4]+0<=0 || n[3]+0>n[4]+0) exit 2
        printf "{\"event\":\"storage_sample\",\"sample\":%d,\"availableMiB\":%.0f,\"inodeFreePercent\":%.2f,\"ioFullAvg10\":%.2f}\n",sample,int(n[1]*n[2]/1048576),int(n[3]*10000/n[4])/100,io
      }' /proc/pressure/io
done
"""


def require(ok):
    if not ok:
        raise ValueError('Invalid E030 input or signature')


def verified():
    key=HERE/'test-signing-public.pem'
    index=HERE/'release-index.json'
    der=subprocess.check_output([OPENSSL,'pkey','-pubin','-in',key,'-outform','DER'])
    require(hashlib.sha256(der).hexdigest()==PIN)
    subprocess.run([OPENSSL,'pkeyutl','-verify','-pubin','-inkey',key,'-rawin','-in',index,
                    '-sigfile',str(index)+'.sig'],check=True,stdout=subprocess.DEVNULL)
    info=json.loads(index.read_bytes())
    require(info['version']=='0.1.0-alpha.1-test.e030a.2' and info['productionReady'] is False)
    require(set(info['hashes'])=={ARCHIVE,'hosts.json','field.sh','field.py','capacity.py'})
    for name,digest in info['hashes'].items():
        require(hashlib.sha256((HERE/name).read_bytes()).hexdigest()==digest)
    hosts=json.loads((HERE/'hosts.json').read_bytes())
    require(set(hosts)=={'A','B'} and hosts['A']!=hosts['B'])
    return info,{k:str(ipaddress.IPv4Address(v)) for k,v in hosts.items()}


def remote(info,action,minutes=None):
    require(action in ('capacity','storage','check','start','status','stop'))
    role='B' if action=='capacity' else 'A'
    if action in ('start','capacity'):
        require(minutes in ('15','60','1440'))
    version,marker=('12','/opt/mily-os/e025') if role=='B' else ('13','/opt/viteai-product')
    head=f"""set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8
umask 077
[[ $EUID == 0 && $(uname -m) == x86_64 && -d {marker} ]]
grep -qx 'ID=debian' /etc/os-release
grep -qx 'VERSION_ID="{version}"' /etc/os-release
"""
    if action=='capacity':
        return role,head+f"""systemctl is-active --quiet mily-platform-e025.service
exec runuser -u mily-platform -- /usr/bin/python3 -I -B - {minutes}
""",(HERE/'capacity.py').read_bytes()
    if action=='status':
        return role,head+f"""systemctl show {UNIT} -p LoadState -p ActiveState -p SubState -p MainPID -p CPUUsageNSec -p MemoryCurrent -p MemoryPeak -p Result || true
journalctl -b -u {UNIT} --no-pager -n 12 -o short-iso
""",b''
    if action=='stop':
        return role,head+f"""if systemctl is-active --quiet {UNIT}; then systemctl stop {UNIT}; fi
if systemctl is-active --quiet {UNIT}; then exit 1; fi
echo 'E030 observation inactive. E029 configuration and queues retained.'
""",b''
    if action in ('storage','check'):
        samples='3' if action=='storage' else '1'
        head+=shlex.join(['runuser','-u','mily-collector','--','/usr/bin/env','-i','PATH=/usr/bin:/bin',
                          '/bin/bash','-c',STORAGE,'storage',samples])+'\n'
        if action=='storage':
            return role,head,b''
    digest=info['hashes'][ARCHIVE]
    dest='/opt/mily-e030-'+digest[:16]
    op=minutes if action=='start' else 'check'
    return role,head+fr"""dest={dest}
tmp=$(mktemp -d /opt/.e030.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
cat > "$tmp/input"
echo '{digest}  '"$tmp/input" | sha256sum --strict --status -c -
if [[ ! -e $dest && ! -L $dest ]]; then
    (umask 022; tar xzf "$tmp/input" --no-same-owner -C "$tmp")
    mv -nT "$tmp/E030" "$dest"
fi
cd "$dest"
[[ $(pwd -P) == "$dest" && $(stat -c '%u:%a' .) == 0:755 ]]
[[ -z $(find . \( ! -user root -o -perm /022 -o -type l \) -print -quit) ]]
echo '{info["manifest"]}  SHA256SUMS' | sha256sum --strict --status -c -
sha256sum --check --strict --status SHA256SUMS
/bin/bash deploy/e030/a.sh {op}
""",(HERE/ARCHIVE).read_bytes()


def main(args):
    info,hosts=verified()
    def ssh(action,minutes=None,deadline=None):
        role,code,payload=remote(info,action,minutes)
        if deadline:
            code=f'[[ $(date +%s) -le {deadline} ]] || exit 2\n'+code
        print('E030',role,hosts[role],action,minutes or '',flush=True)
        subprocess.run(['ssh','-T','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
                        '-o','ConnectTimeout=12','root@'+hosts[role],'/bin/bash -c '+shlex.quote(code)],
                       input=payload,check=True)
    if args==['verify']:
        print('Verified E030-A R2 offline',info['hashes'][ARCHIVE])
    elif len(args)==1 and args[0] in ('storage','check','status','stop'):
        ssh(args[0])
    elif len(args)==2 and args[0] in ('capacity','start') and args[1] in ('15','60','1440'):
        ssh('capacity',args[1])
        if args[0]=='start':
            ssh('start',args[1],int(time.time())+120)
    else:
        sys.exit('Usage: bash field.sh verify | storage | check | status | stop | capacity 15/60/1440 | start 15/60/1440')


if __name__=='__main__':
    try:
        main(sys.argv[1:])
    except subprocess.CalledProcessError as exc:
        if sys.argv[1:]==['check'] and exc.returncode==2:
            sys.exit('E030-A check stopped. Review preflight reasons or the storage read above. No trial started.')
        sys.exit('E030 operation failed (exit '+str(exc.returncode)+'). Check the output before retrying.')
    except Exception as exc:
        sys.exit('E030 stopped: '+type(exc).__name__+'. Check status before retrying.')
