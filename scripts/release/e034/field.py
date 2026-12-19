"""Mac-only, signed, fixed-target E042 operator."""
import base64
import hashlib
import http.client
import os
import secrets
import json
from pathlib import Path
import re
import shlex
import shutil
import subprocess as sp
import sys

HERE=Path(__file__).resolve().parent
ARCHIVE='mily-os-platform_0.1.0-alpha.1-test.e042_debian12_amd64.tar.gz'
PIN='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
OPENSSL='/opt/homebrew/opt/openssl@3/bin/openssl'
if not Path(OPENSSL).is_file():
    OPENSSL=shutil.which('openssl')
ACTIONS=('verify','limit','usage-status','upload','preview','apply','status','rollback','recover','publish','trends','backup','cold-seal','cold-check','restore-check','authorize-test','rotate-test','disable-test','review-test','approve-test')


def require(ok):
    if not ok:
        raise ValueError('Invalid E042 input or signature')


def verified():
    key=HERE/'test-signing-public.pem'
    der=sp.check_output([OPENSSL,'pkey','-pubin','-in',key,'-outform','DER'])
    require(hashlib.sha256(der).hexdigest()==PIN)
    for name in ['release-index.json',ARCHIVE]:
        sp.run([OPENSSL,'pkeyutl','-verify','-pubin','-inkey',key,'-rawin','-in',HERE/name,
                '-sigfile',HERE/(name+'.sig')],check=True,stdout=sp.DEVNULL)
    info=json.loads((HERE/'release-index.json').read_bytes())
    require(info['archive']==ARCHIVE and info['role']=='platform' and info['version']=='0.1.0-alpha.1-test.e042'
            and info['from']=='e038-d7ab1f6d10314276799f3974'
            and info['baseInventory']=='d82e8271148524a2d5c4ca9f63534b80bcd832a4f750e9e7807ea22b1bc4dc09'
            and re.fullmatch('[0-9a-f]{64}',info['operatorKey']) and info['productionReady'] is False
            and re.fullmatch('e042-[a-f0-9]{24}',info['releaseId']) and re.fullmatch('[a-f0-9]{64}',info['inventory'])
            and set(info['operator'])=={'field.sh','field.py','hosts.json','issue.mjs','limit.py','patch.json'})
    for name,h in {ARCHIVE:info['sha256'],**info['operator']}.items():
        require(hashlib.sha256((HERE/name).read_bytes()).hexdigest()==h)
    hosts=json.loads((HERE/'hosts.json').read_bytes())
    require(hosts=={'B':'64.176.43.239'})
    return info,hosts['B']


def remote(action,info,tx=None):
    require(action in ACTIONS[1:] and ((action in ('restore-check','cold-seal') and re.fullmatch('[0-9a-f]{32}',tx or ''))
            or (action=='cold-check' and re.fullmatch('[0-9a-f]{32} [0-9a-f]{64}',tx or ''))
            or (action not in ('cold-seal','cold-check','restore-check') and tx is None)))
    if action=='limit':
        patch=json.loads((HERE/'patch.json').read_bytes())
        require(len(patch)==3 and all(isinstance(arg,str) for arg in patch))
        return shlex.join(['/usr/bin/python3','-I','-B','-c',(HERE/'limit.py').read_text(),'limit',*patch])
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
    if action in ('upload','publish'):
        key=base64.b64encode((HERE/'test-signing-public.pem').read_bytes()).decode()
        sig=base64.b64encode((HERE/(ARCHIVE+'.sig')).read_bytes()).decode()
        code+=f"""(
tmp=$(mktemp -d /opt/mily-os/.e042.XXXXXXXX)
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
  mv -T -n E042 "$dest"
  umask 077
fi
)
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
        code+="""for f in upgrade.py core.py index.json mily-ai-usage.timer mily-ai-usage.service; do
  awk -v name="$f" '$2==name' SHA256SUMS | sha256sum --strict -c - >/dev/null
done
"""
    else:
        code+="""
sha256sum --strict -c SHA256SUMS >/dev/null
test "$(find . -type f | wc -l)" -eq $(($(wc -l < SHA256SUMS)+2))
"""
    if action=='upload':
        return code+'echo "Verified E042 at $dest"\n'
    if action=='publish':
        return code+'''/usr/bin/python3 -I -B ./upgrade.py apply
/usr/bin/python3 -I -B ./upgrade.py status
/usr/bin/python3 -I -B ./upgrade.py usage-status
'''
    return code+'exec /usr/bin/python3 -I -B ./upgrade.py '+action+(' '+tx if tx else '')+'\n'


def owner_home():
    folder = HERE.parents[1]/'.local/e034-owner'
    require(HERE.parent.name=='artifacts' and folder.resolve(strict=True)==folder and
            folder.is_dir() and folder.stat().st_uid==os.getuid() and not folder.stat().st_mode & 0o077)
    return folder


def probe(info, receipt):
    require(re.fullmatch('[a-f0-9]{32}',receipt or ''))
    folder=owner_home()/receipt
    for path in [folder,folder/'receipt.json',folder/'collector-token']:
        require(path.resolve(strict=True)==path and path.stat().st_uid==os.getuid() and not path.stat().st_mode & 0o077)
    expected=json.loads((folder/'receipt.json').read_bytes())['approval']
    token=(folder/'collector-token').read_text()
    require(re.fullmatch('[a-f0-9]{64}',token) and expected['collectorDigest']==hashlib.sha256(token.encode()).hexdigest())
    conn=http.client.HTTPSConnection('mily.midimily.com',8447,timeout=12)
    try:
        conn.request('GET','/v2/plans/active',headers={'Authorization':'Bearer '+token})
        response=conn.getresponse()
        require(response.status==200)
        actual=json.loads(response.read(4097))
        require(actual['project_key']=='vite-ai' and actual['environment']=='test' and actual['state']=='active' and
                actual['plan_revision']==expected['planRevision'] and
                actual['manifest_sha256']==expected['manifestSha256'])
        print(json.dumps(dict(authenticatedPlan=True,reported=False,receipt=receipt,active=actual)))
    finally:
        conn.close()


def main(args):
    os.umask(0o077)
    if not args or args[0] not in (*ACTIONS,'probe-test') or len(args)!={'approve-test':3,'review-test':2,'restore-check':2,'cold-seal':2,'cold-check':3,'probe-test':2}.get(args[0],1):
        sys.exit('Use bash field.sh '+' | '.join(ACTIONS)+' | probe-test RECEIPT | review-test DRAFT | approve-test DRAFT REVIEW_ID')
    action=args[0]
    info,host=verified()
    if action=='verify':
        print('Verified E042 offline',info['releaseId'],info['sha256'])
        return
    if action=='probe-test':
        return probe(info,args[1])
    payload=b''
    if action in ('review-test','approve-test'):
        draft=Path(args[1]).absolute()
        require(draft.is_file() and not draft.is_symlink() and draft.stat().st_nlink==1 and 0<draft.stat().st_size<=131072)
        if action=='review-test':
            payload=draft.read_bytes()
        else:
            require(re.fullmatch('[a-f0-9]{64}',args[2]))
    if action in ('authorize-test','rotate-test','approve-test'):
        home=owner_home()
        receipt=secrets.token_hex(16)
        dest=home/receipt
        dest.mkdir(mode=0o700)
        decision=[draft,args[2]] if action=='approve-test' else []
        payload=sp.check_output(['node',HERE/'issue.mjs',home,dest,info['operatorKey'],*decision],timeout=20)
        require(0<len(payload)<=(135168 if action=='approve-test' else 4096))
        print('Private Mac receipt (pending until probe-test succeeds):',receipt,flush=True)
    elif action in ('upload','publish'):
        payload=(HERE/ARCHIVE).read_bytes()
    code=remote(action,info,' '.join(args[1:]) if action in ('restore-check','cold-seal','cold-check') else None)
    print('E042 B',host,action,flush=True)
    cmd=['ssh','-T','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
         '-o','ConnectTimeout=12','-o','ServerAliveInterval=15','root@'+host,
         '/bin/bash -c '+shlex.quote(code)]
    sp.run(cmd,input=payload,check=True)
    if action in ('authorize-test','rotate-test','approve-test'):
        print('Confirm the test plan with bash field.sh probe-test '+receipt,flush=True)


if __name__=='__main__':
    try:
        main(sys.argv[1:])
    except Exception as exc:
        sys.exit('E042 stopped. Check status before retrying. '+type(exc).__name__)
