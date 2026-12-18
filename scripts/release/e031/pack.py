"""Validate and zip a tested E031 kit. No host data enters source control."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tarfile
import tempfile
import zipfile

os.umask(0o077)
kit=Path(sys.argv[1]).resolve()
project=Path(__file__).resolve().parents[3]
spec=importlib.util.spec_from_file_location('field',kit/'field.py')
field=importlib.util.module_from_spec(spec)
spec.loader.exec_module(field)
info,hosts=field.verified()
for role in ('A','B'):
    for action in (*field.OPS,*(['ready'] if role=='B' else [])):
        cmd,payload=field.remote(info,role,action)
        sp.run(['bash','-n'],input=cmd,text=True,check=True)
        assert bool(payload)==(action in ('check','enable'))
    with tarfile.open(kit/f'E031-{role}.tar.gz') as tar:
        prefix='E031-'+role+'/'
        inventory=tar.extractfile(prefix+'SHA256SUMS').read()
        assert hashlib.sha256(inventory).hexdigest()==info['inventories'][role]
        expected={k:v for v,k in (row.split('  ') for row in inventory.decode().splitlines())}
        for item in tar:
            if item.isdir():
                continue
            assert item.isfile() and item.name.startswith(prefix) and '..' not in Path(item.name).parts
            name=item.name[len(prefix):]
            if name=='SHA256SUMS':
                continue
            data=tar.extractfile(item).read()
            assert hashlib.sha256(data).hexdigest()==expected.pop(name) and b'PRIVATE KEY-----' not in data
            if name.endswith('.sh'):
                sp.run(['bash','-n'],input=data,check=True)
        assert not expected
manual=(project/'docs/releases/VPS_E031_CONTINUOUS.md').read_text()
for block in re.findall(r'```bash\n(.*?)\n```',manual,re.S):
    sp.run(['bash','-n'],input=block,text=True,check=True)
manual=re.sub(r'\[([^]]+)\]\((?!https://)[^)]+\)',r'\1（见项目文档）',manual)
note=f"Mac 操作包 · B 监控平台 {hosts['B']} · A 微搭AI {hosts['A']}。\n\n"
out=kit.with_suffix('.zip')
files=[*info['hashes'],'release-index.json','release-index.json.sig','test-signing-public.pem',
       'E031-A.tar.gz.sig','E031-B.tar.gz.sig']
with zipfile.ZipFile(out,'x',compression=zipfile.ZIP_DEFLATED) as z:
    for file in files:
        z.write(kit/file,kit.name+'/'+file)
    z.writestr(kit.name+'/VPS_E031_CONTINUOUS.md',note+manual)
with tempfile.TemporaryDirectory() as tmp,zipfile.ZipFile(out) as z:
    assert not z.testzip()
    z.extractall(tmp)
    folder=Path(tmp)/kit.name
    cmd=['bash',folder/'field.sh','verify']
    sp.run(cmd,check=True)
    for name in ('hosts.json','E031-A.tar.gz','E031-B.tar.gz','release-index.json','E031-B.tar.gz.sig'):
        item=folder/name
        old=item.read_bytes()
        item.write_bytes(bytes([old[0]^1])+old[1:])
        assert sp.run(cmd,capture_output=True).returncode!=0
        item.write_bytes(old)
print(out.name,out.stat().st_size,hashlib.sha256(out.read_bytes()).hexdigest())
