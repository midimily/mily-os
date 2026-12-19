"""Human-run Mac launcher: verify locally, install only if absent and hand tty to B."""
import base64
from contextlib import contextmanager
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import subprocess as sp
import sys
import tarfile
import tempfile

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[2]
HOST='root@64.176.43.239'
SHA='541eed5a9235cd8408efb8299afba29da9c1ea16dfae857195dc88dea222df09'
FOLDER=ROOT/'artifacts'/('e041a-trial-'+SHA[:12])
ARCHIVE='e041a-trial.tar.gz'


def verify():
    spec=importlib.util.spec_from_file_location('kits',HERE.parent/'e040/pack.py')
    kits=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(kits)
    kits.verify(FOLDER,'trial')
    if (FOLDER/'SHA256SUMS').read_bytes()!=(SHA+'  '+ARCHIVE+'\n').encode():
        raise ValueError('wrong_version')
    with tarfile.open(FOLDER/ARCHIVE,'r:gz') as tar:
        manifest=hashlib.sha256(tar.extractfile('FILES.sha256').read()).hexdigest()
        unpacked=sum(m.size for m in tar)
    meta=dict(manifest=manifest,pin=kits.PIN,sha256=SHA,size=(FOLDER/ARCHIVE).stat().st_size,unpacked=unpacked)
    for name in ('SHA256SUMS','SHA256SUMS.sig','test-signing-public.pem'):
        meta[name]=base64.b64encode((FOLDER/name).read_bytes()).decode()
    return base64.b64encode(json.dumps(meta).encode()).decode()


@contextmanager
def session():
    with tempfile.TemporaryDirectory(prefix='mily41-',dir='/tmp') as d:
        cmd=['ssh','-S',d+'/mux','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
             '-o','ClearAllForwardings=yes','-o','ForwardAgent=no','-o','ForwardX11=no',
             '-o','ConnectTimeout=12','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3']
        try:
            sp.run([*cmd,'-M','-fN','-o','ControlPersist=90',HOST],check=True)
            yield [*cmd,'-o','BatchMode=yes']
        finally:
            sp.run([*cmd,'-O','exit',HOST],stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=8)


def remote(cmd, meta, action, *args):
    source=(HERE/'remote.py').read_text()
    script=shlex.join(['/usr/bin/python3','-I','-B','-c',source,action,meta,*args])
    ssh=[*cmd,'-tt' if action=='first' else '-T',HOST,script]
    if action=='inspect':
        return json.loads(sp.check_output(ssh,stdin=sp.DEVNULL,timeout=45))
    if action=='stage':
        with (FOLDER/ARCHIVE).open('rb') as stream:
            sp.run(ssh,stdin=stream,check=True,timeout=600)
    else:
        # Direct terminal handoff. Never pipe prompts or key input through Python.
        sp.run(ssh,check=True,stdin=None if action=='first' else sp.DEVNULL)


def main(args):
    if not (args in (['verify'],['limit'],['check'],['run'],['status']) or
            len(args)==2 and args[0]=='receipt' and re.fullmatch('[0-9a-f]{32}',args[1])):
        sys.exit('Usage: pnpm --silent platform:e041:first verify|limit|check|run|status|receipt TRIAL_ID')
    os.umask(0o077)
    homebrew='/opt/homebrew/opt/openssl@3/bin'
    if Path(homebrew+'/openssl').is_file():
        os.environ['PATH']=homebrew+':'+os.environ['PATH']
    meta=verify()
    if args==['verify']:
        return
    if args==['run'] and not (sys.stdin.isatty() and sys.stdout.isatty()):
        sys.exit('Run directly in an interactive terminal. No pipes or redirected input.')
    print('E041-A R3 · B 64.176.43.239 ·',args[0],flush=True)
    with session() as cmd:
        if args==['limit']:
            with tarfile.open(FOLDER/ARCHIVE,'r:gz') as tar:
                files=[base64.b64encode(tar.extractfile(f).read()).decode()
                       for f in ('FILES.sha256','p0/analysis/cost.mjs')]
            return remote(cmd,meta,'limit',*files)
        if args[0] in ('status','receipt'):
            return remote(cmd,meta,*args)
        info=remote(cmd,meta,'inspect')
        if info.get('role')!='B' or info.get('platform')!='active' or info.get('installation') not in ('absent','installed','no_ledger'):
            raise ValueError('host_mismatch')
        print(json.dumps(info),flush=True)
        if args==['check']:
            return
        if info['installation']=='absent':
            print('首次安装 · 上传约 42 MiB 到 B，核验签名，不重启平台。',flush=True)
            remote(cmd,meta,'stage')
        remote(cmd,meta,'first')


if __name__=='__main__':
    try:
        main(sys.argv[1:])
    except (Exception,KeyboardInterrupt):
        sys.exit('已停止。若已开始试验，先用 status 和 receipt 核对，不重复发送。')
