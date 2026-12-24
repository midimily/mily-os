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
DUAL=False  # fixed by signed build
COMBINED=False  # fixed by signed build
ACCOUNT=False  # fixed by signed build
SCHEDULE=False  # fixed by signed build
DASHBOARD=False  # fixed by signed build
SHARED=False  # fixed by signed build
REALM_FIX=False  # fixed by signed build
WINDOW_ONLY=False  # fixed by the separate Mac window kit
EDITION='E052' if REALM_FIX else 'E051' if SHARED else 'E050' if DASHBOARD else 'E049' if SCHEDULE else 'E048' if ACCOUNT else 'E047' if COMBINED else 'E045' if DUAL else 'E042'
TAG=EDITION.lower()
ARCHIVE='mily-os-platform_0.1.0-alpha.1-test.'+TAG+'_debian12_amd64.tar.gz'
PIN='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
OPENSSL='/opt/homebrew/opt/openssl@3/bin/openssl'
if not Path(OPENSSL).is_file():
    OPENSSL=shutil.which('openssl')
ACTIONS=('verify','limit','usage-status','upload','preview','apply','status','rollback','recover','publish','trends','backup','cold-seal','cold-check','restore-check','authorize-test','rotate-test','disable-test','review-test','approve-test')
PILOT=('authorize-production','rotate-production','revoke-production') if DUAL else ()
ACTIONS+=PILOT
CYCLE=('ai-enable','ai-status','ai-stop') if SCHEDULE else ()
ACTIONS+=CYCLE


def require(ok):
    if not ok:
        raise ValueError('Invalid '+EDITION+' input or signature')


def verified():
    key=HERE/'test-signing-public.pem'
    der=sp.check_output([OPENSSL,'pkey','-pubin','-in',key,'-outform','DER'])
    require(hashlib.sha256(der).hexdigest()==PIN)
    for name in ['release-index.json',ARCHIVE]:
        sp.run([OPENSSL,'pkeyutl','-verify','-pubin','-inkey',key,'-rawin','-in',HERE/name,
                '-sigfile',HERE/(name+'.sig')],check=True,stdout=sp.DEVNULL)
    info=json.loads((HERE/'release-index.json').read_bytes())
    if WINDOW_ONLY:
        require(DUAL and info.get('firstWindowMinutes')==30 and
                info['releaseId']=='e045-df40dd6ab274bb70ce35dc7b' and
                info['sha256']=='6cd00e2c43c228fefa5ebc974c87f2072420a07ef5d18ec7751aa82dbea51cc7' and
                hashlib.sha256((HERE/'E045_FIRST_WINDOW.md').read_bytes()).hexdigest()==info['windowGuideSha256'])
    if DUAL:
        require(info['productionOperatorKey']=='172c2adc4cbbf732bb8661c06f9ea0e9331dd581bf436ee4e570e1cf82f05d77'
                and info['productionOperatorKey']!=info['operatorKey'] and info['productionDefault']=='off'
                and info['productionManifest']=='38559f7201f59fcd869ada8ca2f63d9fea5458dd483d36f7b3c178cffebcd66e')
    require(info['archive']==ARCHIVE and info['role']=='platform' and info['version']=='0.1.0-alpha.1-test.'+TAG
            and info['from']==('e051-38d5cdee57a6f7c53ecb15e8' if REALM_FIX else 'e050-c6ef1ebff0667346cead9d03' if SHARED else 'e049-8991974bfd505950d7657794' if DASHBOARD else 'e048-fe5c42ec7f1aa9ae3a5bf0b8' if SCHEDULE else 'e047-08cae2ee82922ed28e1018b5' if ACCOUNT else 'e045-df40dd6ab274bb70ce35dc7b' if COMBINED else 'e042-90577ec204895ece92b71553' if DUAL else 'e038-d7ab1f6d10314276799f3974')
            and info['baseInventory']=='d82e8271148524a2d5c4ca9f63534b80bcd832a4f750e9e7807ea22b1bc4dc09'
            and re.fullmatch('[0-9a-f]{64}',info['operatorKey']) and info['productionReady'] is False
            and re.fullmatch(TAG+'-[a-f0-9]{24}',info['releaseId']) and re.fullmatch('[a-f0-9]{64}',info['inventory'])
            and set(info['operator'])=={'field.sh','field.py','hosts.json','issue.mjs','limit.py','patch.json'}|({'owner.mjs'} if DUAL else set())|({'window.mjs'} if COMBINED else set()))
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
tmp=$(mktemp -d /opt/mily-os/.{TAG}.XXXXXXXX)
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
  mv -T -n {EDITION} "$dest"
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
        files='upgrade.py core.py index.json mily-ai-usage.timer mily-ai-usage.service'
        if DUAL:
            files+=' worker.py instance.py pilot.mjs'
        code+='for f in '+files+"""; do
  awk -v name="$f" '$2==name' SHA256SUMS | sha256sum --strict -c - >/dev/null
done
"""
    else:
        code+="""
sha256sum --strict -c SHA256SUMS >/dev/null
test "$(find . -type f | wc -l)" -eq $(($(wc -l < SHA256SUMS)+2))
"""
    if action in CYCLE:
        return code+'exec /usr/bin/python3 -I -B ./manage.py '+action+'\n'
    if action=='upload':
        return code+'echo "Verified '+EDITION+' at $dest"\n'
    if DASHBOARD and action=='publish':
        code+='/usr/bin/python3 -I -B ./upgrade.py apply\n/usr/bin/python3 -I -B ./upgrade.py status\n'
        code+='/usr/bin/python3 -I -B ./upgrade.py usage-status\n'
        return code+'exec /usr/bin/python3 -I -B ./manage.py ai-status\n'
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


def pilot_id():
    import getpass
    require(sys.stdin.isatty())
    receipt=getpass.getpass('本机生产回执编号（不回显） > ')
    require(re.fullmatch('[a-f0-9]{32}',receipt))
    return receipt


def probe_production():
    receipt=pilot_id()
    folder=HERE.parents[1]/'.local/e045-owner'/receipt
    file=folder/'collector-token'
    for p in (folder.parent,folder,file):
        s=p.lstat()
        require(p.resolve(strict=True)==p and s.st_uid==os.getuid() and not s.st_mode&0o077 and
                (p.is_dir() if p!=file else p.is_file() and s.st_nlink==1 and s.st_size==64))
    token=file.read_text()
    require(re.fullmatch('[0-9a-f]{64}',token))
    conn=http.client.HTTPSConnection('mily.midimily.com',8447,timeout=12)
    try:
        conn.request('GET','/v2/plans/active',headers={'Authorization':'Bearer '+token})
        response=conn.getresponse()
        if response.status in (401,403):
            print(json.dumps(dict(authenticatedPlan=False,status=response.status,reported=False)))
            sys.exit(2)
        require(response.status==200)
        result=sp.check_output(['node',HERE/'owner.mjs','confirm',receipt],input=response.read(4097),timeout=20)
        print(result.decode())
    finally:
        conn.close()


def main(args):
    os.umask(0o077)
    window=WINDOW_ONLY
    if COMBINED:
        require(not WINDOW_ONLY and args[:1]!=['authorize-production'])
        if args==['window-30']:
            require(HERE.name==TAG+'-platform' and sys.stdin.isatty() and sys.stdout.isatty())
            args=['authorize-production']
            window=True
    if WINDOW_ONLY:
        require(len(args)==1 and args[0] in ('verify','status','probe-production','revoke-production','window-30'))
        if args==['window-30']:
            require(HERE.name=='e045-window' and sys.stdin.isatty() and sys.stdout.isatty())
            args=['authorize-production']
    if DUAL and args==['probe-production']:
        verified()
        return probe_production()
    if not args or args[0] not in (*ACTIONS,'probe-test') or len(args)!={'approve-test':3,'review-test':2,'restore-check':2,'cold-seal':2,'cold-check':3,'probe-test':2}.get(args[0],1):
        names=['window-30' if COMBINED and n=='authorize-production' else n for n in ACTIONS]
        sys.exit('Use bash field.sh '+' | '.join(names)+' | probe-test RECEIPT | review-test DRAFT | approve-test DRAFT REVIEW_ID')
    action=args[0]
    info,host=verified()
    if action=='verify':
        print('Verified',EDITION+'-C 30 min hold' if WINDOW_ONLY else EDITION,'offline',info['releaseId'],info['sha256'])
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
    elif action in PILOT:
        require(sys.stdin.isatty() and sys.stdout.isatty() and HERE.parent.name=='artifacts')
        if action=='revoke-production':
            require(input('仅撤销公众号生产读写身份，输入 REVOKE-E039 > ')=='REVOKE-E039')
        else:
            if window:
                print('仅限双方书面批准的公众号首批。签发起 30 分钟，mily-os 短暂停写。到期不会停 vite-ai 定时器。')
                print('须已核对 mily-os 收数、容量、恢复、test 和 vite-ai 的只读来源、自然负载、压力退让及停用人。')
                require(input('已有双方专项批准且已核对现场，输入 WINDOW-30 vite-ai/production > ')==
                        'WINDOW-30 vite-ai/production')
            else:
                print('仅限双方已批准且准入证据已核实的 E039 公众号单项，签发有效期 30 天，mily-os 将短暂停写。')
                require(input('确认双方已批准，输入 '+action+' vite-ai/production > ')==action+' vite-ai/production')
            receipt=secrets.token_hex(16)
            old=[pilot_id()] if action=='rotate-production' else []
            signer='window.mjs' if COMBINED and window else 'owner.mjs'
            payload=sp.check_output(['node',HERE/signer,action,receipt,*old],timeout=20)
            require(0<len(payload)<=4096)
            if window:
                approval=json.loads(payload)['approval']
                require(approval['expiresAt']-approval['issuedAt']==1800000)
                from datetime import datetime, timezone
                print('试运行授权到期 UTC',datetime.fromtimestamp(approval['expiresAt']/1000,timezone.utc).isoformat())
            print('仅本机保管待核对编号，probe-production 成功前勿交接',receipt,flush=True)
    elif action in ('upload','publish'):
        payload=(HERE/ARCHIVE).read_bytes()
    code=remote(action,info,' '.join(args[1:]) if action in ('restore-check','cold-seal','cold-check') else None)
    print(EDITION,'mily-os',host,'window-30' if window and action=='authorize-production' else action,flush=True)
    interactive=action=='ai-enable'
    if interactive:
        require(sys.stdin.isatty() and sys.stdout.isatty())
    cmd=['ssh','-tt' if interactive else '-T','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
         '-o','ConnectTimeout=12','-o','ServerAliveInterval=15','root@'+host,
         '/bin/bash -c '+shlex.quote(code)]
    sp.run(cmd,input=None if interactive else payload,check=True)
    if action in ('authorize-test','rotate-test','approve-test'):
        print('Confirm the test plan with bash field.sh probe-test '+receipt,flush=True)
    if action in PILOT:
        print('请用 bash field.sh probe-production 单独复核。撤权后旧身份应被拒。')


if __name__=='__main__':
    try:
        main(sys.argv[1:])
    except Exception as exc:
        sys.exit(EDITION+' stopped. Check status before retrying. '+type(exc).__name__)
