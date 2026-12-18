"""Verify the signed distribution before delivering the small Mac operator kit."""
from pathlib import Path
import hashlib
import importlib.util
import json
import os
import re
import subprocess as sp
import sys
import tarfile
import tempfile
import zipfile

os.umask(0o077)
root=Path(__file__).resolve().parents[3]
folder=Path(sys.argv[1]).resolve()
spec=importlib.util.spec_from_file_location('field',folder/'field.py')
field=importlib.util.module_from_spec(spec)
spec.loader.exec_module(field)
info,host=field.verified()
for action in field.ACTIONS[1:]:
    sp.run(['bash','-n'],input=field.remote(action,info),text=True,check=True)
docs=(root/'docs/releases/VPS_E030_OVERVIEW.md').read_text()
for block in re.findall(r'\x60\x60\x60bash\n(.*?)\n\x60\x60\x60',docs,re.S):
    sp.run(['bash','-n'],input=block,text=True,check=True)
if info['releaseId'] not in docs or info['sha256'] not in docs:
    sys.exit('Update the manual for this release')
docs=re.sub(r'\[([^]]+)\]\((?!https://)[^)]+\)',r'\1（见项目文档）',docs)
hosts=json.loads((folder/'hosts.json').read_bytes())
note=f"本机操作包 · B 平台 {host} · A 微搭AI {hosts['A']}。本目录的 field.sh 只操作 B。A 观察使用原 R2 包。\n\n"
name='e030-overview'
target=folder.with_suffix('.zip')
files=['release-index.json','release-index.json.sig','test-signing-public.pem',
       *info['operator'],field.ARCHIVE,field.ARCHIVE+'.sig']
with tarfile.open(folder/field.ARCHIVE) as archive:
    sums=archive.extractfile('E030B/SHA256SUMS').read()
    if hashlib.sha256(sums).hexdigest()!=info['inventory']:
        sys.exit('Inventory mismatch')
    inventory={line.split('  ')[1]:line.split('  ')[0] for line in sums.decode().splitlines()}
    for entry in archive:
        if entry.isdir():
            continue
        if not entry.isfile() or not entry.name.startswith('E030B/') or '..' in Path(entry.name).parts:
            sys.exit('Unexpected file type or path')
        path=entry.name[6:]
        if path not in ('SHA256SUMS','SHA256SUMS.sig'):
            data=archive.extractfile(entry).read()
            if inventory.pop(path)!=hashlib.sha256(data).hexdigest() or b'PRIVATE KEY-----' in data:
                sys.exit('Unexpected content')
    if inventory:
        sys.exit('Missing signed file')
with zipfile.ZipFile(target,'x',compression=zipfile.ZIP_DEFLATED) as z:
    for item in files:
        z.write(folder/item,name+'/'+item)
    z.writestr(name+'/VPS_E030_OVERVIEW.md',note+docs)
with tempfile.TemporaryDirectory() as tmp,zipfile.ZipFile(target) as z:
    if z.testzip():
        sys.exit('Corrupt archive')
    z.extractall(tmp)
    dest=Path(tmp)/name
    command=['bash',dest/'field.sh','verify']
    sp.run(command,check=True)
    for item in ['hosts.json','release-index.json',field.ARCHIVE,field.ARCHIVE+'.sig']:
        file=dest/item
        original=file.read_bytes()
        file.write_bytes(bytes([original[0]^1])+original[1:])
        if sp.run(command,capture_output=True).returncode==0:
            sys.exit('Accepted modified '+item)
        file.write_bytes(original)
print('PASS shell syntax, inventory, signatures and four tamper refusals')
print(target.name,target.stat().st_size,hashlib.sha256(target.read_bytes()).hexdigest())
