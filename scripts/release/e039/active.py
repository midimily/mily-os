"""Human operator on Mac. Export only an authenticated, known test active object."""
from contextlib import redirect_stdout
from getpass import getpass
import hashlib
from io import StringIO
import json
import os
from pathlib import Path
import re
import sys
import warnings

sys.path.insert(0,str(Path(__file__).resolve().parent))
import observe
from observe import KNOWN, ROOT, require, unique, verified_operator

BASE = KNOWN['1.1.0']
INITIAL = hashlib.sha256(('mily.midimily.com:8447/e034/vite-ai-test-e034/'+BASE).encode()).hexdigest()


def project(output, receipt, version):
    require(len(output)<=8192)
    body=json.loads(output, object_pairs_hook=unique)
    require(set(body)=={'active','authenticatedPlan','reported','receipt'} and body['receipt']==receipt
            and body['authenticatedPlan'] is True and body['reported'] is False)
    active=body['active']
    plan=active['plan_revision']
    require(re.fullmatch('[0-9a-f]{64}',plan) and plan!='0'*64 and receipt not in plan)
    require(version in KNOWN and (version=='1.1.0' or plan!=INITIAL))
    expected=dict(format=1,project_key='vite-ai',environment='test',state='active',revision=version,
                  manifest_sha256=KNOWN[version],base_sha256=None if version=='1.1.0' else BASE,
                  plan_revision=plan,reason=None)
    require(type(active['format']) is int and active==expected)
    return expected


def export(version, receipt, field, info, directory):
    require(version in KNOWN and re.fullmatch('[a-f0-9]{32}',receipt))
    # The old operator prints a private locator alongside the public object.
    # Keep the wrapper in RAM and discard it even when the probe fails.
    with StringIO() as buf, redirect_stdout(buf):
        field.probe(info,receipt)
        active=project(buf.getvalue(),receipt,version)
    raw=(json.dumps(active,indent=2)+'\n').encode()
    sha=hashlib.sha256(raw).hexdigest()
    require(directory.resolve()==directory)
    directory.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(directory.stat().st_uid==os.getuid() and not directory.stat().st_mode & 0o077)
    label='before' if version=='1.1.0' else 'after'
    path=directory/f'active-{label}-{sha[:12]}.json'
    try:
        with path.open('xb') as file:
            file.write(raw)
    except FileExistsError:
        require(path.resolve()==path and path.is_file() and path.stat().st_uid==os.getuid()
                and not path.stat().st_mode & 0o077 and path.stat().st_nlink==1
                and path.stat().st_size==len(raw) and path.read_bytes()==raw)
    print(json.dumps(dict(file=str(path),sha256=sha,revision=version,reported=False)),file=sys.stderr)
    print(raw.decode(),end='')
    return path


def main(args):
    diagnosis=args[:1]==['--e042']
    if diagnosis:
        args=args[1:]
    if len(args)!=1 or args[0] not in KNOWN or not sys.stdin.isatty():
        sys.exit('在 Mac 终端指定测试版本 1.1.0 或 1.2.0，私有编号只在隐藏提示中输入。')
    if diagnosis:
        observe.select_diagnosis_release()
    field,info=verified_operator()
    require(info['releaseId']==(observe.DIAGNOSIS_RELEASE if diagnosis else observe.PILOT_RELEASE))
    with warnings.catch_warnings():
        warnings.simplefilter('error')
        receipt=getpass('请输入本机的 32 位私有回执编号（不回显） ')
    export(args[0],receipt,field,info,ROOT/'artifacts'/('e044-test-active' if diagnosis else 'e039-test-active'))


if __name__=='__main__':
    os.umask(0o077)
    try:
        main(sys.argv[1:])
    except Exception:
        sys.exit('未导出新回执。请核对对应版本签名包、本机编号、测试授权、版本与 HTTPS。')
