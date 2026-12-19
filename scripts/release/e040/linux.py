"""Exercise both verified archives locally. No network inside any workload."""
import importlib.util
import subprocess as sp
import sys
from pathlib import Path

spec=importlib.util.spec_from_file_location('kit',Path(__file__).with_name('pack.py'))
kit=importlib.util.module_from_spec(spec)
spec.loader.exec_module(kit)

vm=r"""
import json,os,subprocess as sp,sys,tarfile,tempfile,select
from pathlib import Path
role=sys.argv[1]
payload=sys.stdin.buffer.read()
def run(*args,**kw):
    return sp.run(args,check=True,timeout=90,**kw)

assert Path('/run/systemd/system').is_dir()
smoke='deploy/e040/probe-check.mjs' if role=='observer' else 'deploy/e041/offline.mjs'
run('docker','run','--pull=never','--platform=linux/amd64','--network=none','--rm','-i',
    'mily-test-debian:12-amd64','/bin/sh','-ec',
    'mkdir -p /tmp/exact && cd /tmp/exact && tar -xzf - && sha256sum --quiet -c FILES.sha256 && '
    'bin/node -p "process.version+process.arch" && bin/node '+smoke,input=payload)
with tempfile.TemporaryDirectory(prefix='mily-offline-') as name:
    d=Path(name)
    d.chmod(0o755)
    package=d/'package'
    package.mkdir()
    import io
    with tarfile.open(fileobj=io.BytesIO(payload),mode='r:gz') as tar:
        tar.extractall(package,filter='data')
    # systemd on the arm64 guest uses its native Node 24 for a separate unit check.
    container=sp.check_output(['docker','create','--pull=never','--network=none','node:24.19.0-bookworm-slim'],text=True).strip()
    try:
        run('docker','cp',container+':/usr/local/bin/node',package/'bin/node')
    finally:
        run('docker','rm',container,stdout=sp.DEVNULL)
    (package/'bin/node').chmod(0o755)
    (d/'hosts').write_text('127.0.0.1 localhost mily.midimily.com\n')
    base='/opt/mily-e040b' if role=='observer' else '/opt/mily-e041a'
    state='/var/lib/'+('mily-observer' if role=='observer' else 'mily-analysis')
    code=r'''
from pathlib import Path
import os,subprocess as sp,sys,json,select
assert {p.name for p in Path('/sys/class/net').iterdir()}=={'lo'} and os.getuid()!=0
base=Path(sys.argv[1])
node=base/'bin/node'
def call(file,*args,expected=0):
    p=sp.run([node,base/file,*args],text=True,capture_output=True,timeout=12)
    if p.returncode!=expected: raise RuntimeError([p.returncode,p.stderr])
    return json.loads(p.stdout) if p.stdout else None
if sys.argv[2]=='observer':
    sp.run(['systemd-analyze','verify','--man=no',base/'deploy/e040/mily-observer.service'],check=True)
    cmd='scripts/platform-observer.mjs'
    p=sp.Popen([node,base/cmd,'resident-watch'],stdout=sp.PIPE,text=True)
    try:
        assert select.select([p.stdout],[],[],18)[0]
        report=json.loads(p.stdout.readline())
        assert report['reachability']=='suspect' and report['reason']=='https_failed'
        health=call(cmd,'resident-health',expected=2)
        assert health['issues']==['entry_suspect'] and health['notifications'] is None
    finally:
        if p.poll() is None:p.terminate()
        assert p.wait(timeout=12)==0
    channels=call('scripts/platform-channels.mjs')
    assert channels['external'] is False and channels['sameIncident']
    print(json.dumps(dict(unit='watch-only',isolated=True,health=health['issues'],loopback=channels)))
else:
    cmd='deploy/e041/trial.mjs'
    os.environ['USER']='mily-analysis'
    assert call(cmd,'initialize-new-ledger')['calls']==0
    call(cmd,'initialize-new-ledger',expected=2)
    plan=call(cmd,'prepare','fixture-2026-01-01','500','1000','1000000000')
    assert call(cmd,'review',plan['trialId'])==plan
    call(cmd,'send-once',plan['trialId'],'0'*64,expected=2)
    assert call(cmd,'receipt',plan['trialId'])['state']=='not_reserved'
    assert call(cmd,'budget')['calls']==0
    print(json.dumps(dict(unit='trial',isolated=True,approvalMismatch='denied',calls=0)))
'''
    props=['User=nobody','PrivateNetwork=yes','PrivateTmp=yes','ProtectHome=yes','ProtectSystem=strict',
           'NoNewPrivileges=yes','TasksMax=32','RuntimeMaxSec=65','MemoryMax=128M','CPUQuota=30%',
           'TemporaryFileSystem='+state+':rw,mode=0700,uid=65534,gid=65534',
           'BindReadOnlyPaths='+str(package)+':'+base+' '+str(d/'hosts')+':/etc/hosts']
    args=['sudo','-n','systemd-run','--quiet','--pipe','--wait','--collect']
    for prop in props:args+=['-p',prop]
    run(*args,'/usr/bin/python3','-I','-B','-c',code,base,role)
"""

if not __debug__ or len(sys.argv)!=3:
    sys.exit('Usage: linux.py OBSERVER_DIR TRIAL_DIR')
for role,path in zip(['observer','trial'],sys.argv[1:]):
    folder=Path(path).resolve()
    kit.verify(folder,role)
    payload=(folder/(kit.KITS[role][0]+'.tar.gz')).read_bytes()
    p=sp.run(['colima','ssh','--profile','mily-os-p0','--','/usr/bin/python3','-I','-B','-c',vm,role],
             input=payload,timeout=160)
    if p.returncode:sys.exit(p.returncode)
