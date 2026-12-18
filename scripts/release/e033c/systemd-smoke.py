"""Test the observer inside a transient Linux namespace with NO external network."""
import io
from pathlib import Path
import subprocess as sp
import sys
import tarfile
from zipfile import ZipFile

# Only the development preview ZIP is copied. No live keys, host mounts or SSH to a VPS.
root=Path(__file__).resolve().parents[3]
package=Path(sys.argv[1]).resolve()
assert package.parent==root/'artifacts' and package.name.startswith('mily-os-e033c-ops-preview-')
files=io.BytesIO()
with ZipFile(package) as src,tarfile.open(mode='w',fileobj=files) as tar:
    for name in src.namelist():
        assert name.startswith('e033c-ops/') and '..' not in Path(name).parts
        data=src.read(name)
        item=tarfile.TarInfo(name)
        item.size=len(data)
        tar.addfile(item,io.BytesIO(data))
vm=r"""
import json,os,secrets,subprocess as sp,sys,tarfile,tempfile
from pathlib import Path
assert Path('/run/systemd/system').is_dir()
with tempfile.TemporaryDirectory(prefix='mily-observer-check-') as temp:
    d=Path(temp)
    with tarfile.open(mode='r|',fileobj=sys.stdin.buffer) as tar:
        tar.extractall(d,filter='data')
    d.chmod(0o755)
    ops=d/'e033c-ops'
    sp.run(['sha256sum','-c','SHA256SUMS'],cwd=ops,stdout=sp.DEVNULL,check=True)
    container=sp.check_output(['docker','create','--pull=never','--network=none','node:24.19.0-bookworm-slim'],text=True).strip()
    try:
        sp.run(['docker','cp',container+':/usr/local/bin/node',d/'node'],check=True)
    finally:
        sp.run(['docker','rm',container],check=True,stdout=sp.DEVNULL)
    (d/'node').chmod(0o755)
    (d/'hosts').write_text('127.0.0.1 localhost mily.midimily.com primary.invalid backup.invalid\n')
    (d/'channels').write_text(json.dumps({name:dict(origin='https://'+name+'.invalid',token=secrets.token_hex(24)) for name in ['primary','backup']}))
    (d/'channels').chmod(0o600)
    check=r'''
import json,subprocess as sp,select,os
from pathlib import Path
assert {p.name for p in Path('/sys/class/net').iterdir()}=={'lo'}
assert os.getuid()!=0
base='/opt/mily-observer/'
sp.run(['systemd-analyze','verify','--man=no',base+'deploy/e033c/mily-observer.service'],check=True)
path=Path('/run/credentials/mily-observer.service/channels')
assert path.is_file() and not os.access(path,os.W_OK)
node='/usr/bin/node'
version=sp.check_output([node,'--version'],text=True).strip()
p=sp.Popen([node,base+'scripts/platform-observer.mjs','resident'],stdout=sp.PIPE,text=True)
try:
    assert select.select([p.stdout],[],[],20)[0]
    row=json.loads(p.stdout.readline())
    assert row['observer']=='current' and row['reachability']=='suspect' and row['reason']=='https_failed'
    print(json.dumps(dict(node=version,isolated=True,service='resident',reason=row['reason'],notification=row['notification'])))
finally:
    if p.poll() is None: p.terminate()
    assert p.wait(timeout=10)==0
'''
    command=['sudo','-n','systemd-run','--quiet','--collect','--pipe','--wait','--unit=mily-observer.service',
       '-p','User=nobody','-p','PrivateTmp=yes','-p','PrivateNetwork=yes','-p','ProtectSystem=strict','-p','NoNewPrivileges=yes',
       '-p','MemoryMax=128M','-p','CPUQuota=10%','-p','TasksMax=32','-p','RuntimeMaxSec=50',
       '-p','LoadCredential=channels:'+str(d/'channels'),'-p','TemporaryFileSystem=/var/lib/mily-observer:rw,mode=0700,uid=65534,gid=65534',
       '-p','BindReadOnlyPaths='+str(d/'node')+':/usr/bin/node '+str(ops)+':/opt/mily-observer '+str(d/'hosts')+':/etc/hosts',
       '/usr/bin/python3','-I','-B','-c',check]
    sp.run(command,check=True,timeout=60)
"""
if not __debug__:
    raise SystemExit('Assertions required')
sp.run(['colima','ssh','--profile','mily-os-p0','--','/usr/bin/python3','-I','-B','-c',vm],
       input=files.getvalue(),check=True,timeout=100)
