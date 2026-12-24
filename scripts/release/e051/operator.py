"""Shared entrance upgrades. Reuse the existing operator's manually authenticated SSH connection."""
from pathlib import Path
import hashlib
import json
import os
import runpy
import shlex
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[3]
KIT = ROOT/'artifacts/e051-platform'
RELEASE = 'e051-38d5cdee57a6f7c53ecb15e8'
ARCHIVE = 'c5176f6e746600206d5867d277983e8bbbdca1838a968bf603dec540fb3da58d'
FIELD = 'e42c2b2c5a200f363312989a9de58ab012d8317bcba9c22320f479c25297e040'
if sys.argv[1:2]==['--e052']:
    sys.argv.pop(1)
    KIT = ROOT/'artifacts/e052-platform'
    RELEASE = 'e052-dd73fcf5b2560eb87f86cb22'
    ARCHIVE = '0d3b785cfd9fcffa2d65edbaca35ab51e631eea719f82babd0c4d43d3c7de9e9'
    FIELD = 'e204a6a316346513d1d91ec3fd4ba3d6cba02210da85ffcbc846ba91212ec9c1'
base = runpy.run_path(str(ROOT/'scripts/release/e050/operator.py'))
require = base['require']


def verified():
    require(hashlib.sha256((KIT/'field.py').read_bytes()).hexdigest()==FIELD)
    field = runpy.run_path(str(KIT/'field.py'))
    info, host = field['verified']()
    require(info['releaseId']==RELEASE and info['sha256']==ARCHIVE)
    return field, info, host


def preflight():
    return r"""
systemctl is-active --quiet mily-beta.service
runuser -u mily-platform -- python3 -I -B - <<'CHECK'
import hashlib, sqlite3, ssl, http.client
db=sqlite3.connect('file:/srv/mily-platform-e025/instance/identity.sqlite?mode=ro',uri=True)
if db.execute('SELECT count(*) FROM users WHERE subject IN (?,?,?)',('manager','developer','reviewer')).fetchone()[0]:
    raise SystemExit('Conflicting platform identities')
db.close()
CHECK
runuser -u mily-beta -- curl -q --noproxy '*' -4fsS --max-time 8 --cacert /srv/mily-beta/data/instance/tls-cert.pem https://localhost:18447/ | {
  test "$(sha256sum | cut -d' ' -f1)" = 6e0f461fd1080263e4c4f740fe61bb22bd78ed8ad815f624c36d0ab3a06f20f6
}
"""


def operate(action):
    require(action in ('preview','publish','status','rollback'))
    field, info, host = verified()
    ssh = runpy.run_path(str(ROOT/'scripts/release/beta/publish.py'))['connection']()
    require(ssh[-1]=='root@'+host)
    prefix = 'set -euo pipefail\nexport PATH=/usr/sbin:/usr/bin:/sbin:/bin\n'
    body = None
    if action in ('preview','publish'):
        body = (KIT/info['archive']).read_bytes()
        require(hashlib.sha256(body).hexdigest()==ARCHIVE)
        if action=='preview':
            # Upload and preview need separate inputs. Never feed an archive to the shell.
            upload = field['remote']('upload',info)
            subprocess.run([*ssh,'/bin/bash -c '+shlex.quote(upload)],input=body,check=True,timeout=180)
            body = None
        prefix += preflight()
    code = prefix + field['remote'](action,info)
    proc = subprocess.run([*ssh,'/bin/bash -c '+shlex.quote(code)],input=body,stdout=subprocess.PIPE,timeout=300)
    rows = [json.loads(line) for line in proc.stdout.splitlines() if line.startswith(b'{')]
    for row in rows:
        safe = {k:row[k] for k in ('activeRelease','pageDigestVerified','phase','backupVerified','admitted',
                                  'changed','selected','recovered','requiresBriefStop') if k in row}
        if safe:
            print(json.dumps(safe),flush=True)
    require(proc.returncode==0)
    if action=='preview':
        require(any(r.get('admitted') and r['target']==RELEASE for r in rows))
    elif action in ('publish','status'):
        data = base['project'](rows,time.time_ns()//1000000,RELEASE)
        if action=='status':
            data.pop('backupVerified',None)
        dest=ROOT/'.local'/RELEASE.split('-')[0]
        dest.mkdir(exist_ok=True,mode=0o700)
        with (dest/('status-'+str(data['observedAt'])+'.json')).open('x') as f:
            json.dump(data,f)
        print(json.dumps({k:data[k] for k in ('release','testState','state','backupVerified','usageReadable','aiTimer') if k in data}))


if __name__=='__main__':
    os.umask(0o077)
    try:
        require(len(sys.argv)==2)
        operate(sys.argv[1])
    except Exception as error:
        sys.exit(RELEASE+' '+type(error).__name__+'，请先核对状态，勿重复切换。')
