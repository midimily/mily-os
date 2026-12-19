"""Verify the signed distribution before delivering the small Mac operator kit."""
from pathlib import Path
import hashlib
import importlib.util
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
    sp.run(['bash','-n'],input=field.remote(action,info,'0'*32+' '+'1'*64 if action=='cold-check' else '0'*32 if action in ('restore-check','cold-seal') else None),text=True,check=True)
docs=(root/'docs/releases/VPS_E042.md').read_text()
for block in re.findall(r'\x60\x60\x60bash\n(.*?)\n\x60\x60\x60',docs,re.S):
    sp.run(['bash','-n'],input=block,text=True,check=True)
if info['releaseId'] not in docs or info['sha256'] not in docs:
    sys.exit('Update the manual for this release')
docs=re.sub(r'\[([^]]+)\]\((?!https://)[^)]+\)',r'\1（见项目文档）',docs)
note=f"Mac 操作包 · 仅用于 B {host}。测试授权需原 Mac 私有目录。\n\n"
name='e042-platform'
target=folder.with_suffix('.zip')
files=['release-index.json','release-index.json.sig','test-signing-public.pem',
       *info['operator'],field.ARCHIVE,field.ARCHIVE+'.sig']
with tarfile.open(folder/field.ARCHIVE) as archive:
    sums=archive.extractfile('E042/SHA256SUMS').read()
    if hashlib.sha256(sums).hexdigest()!=info['inventory']:
        sys.exit('Inventory mismatch')
    inventory={line.split('  ')[1]:line.split('  ')[0] for line in sums.decode().splitlines()}
    for entry in archive:
        if entry.isdir():
            continue
        if not entry.isfile() or not entry.name.startswith('E042/') or '..' in Path(entry.name).parts:
            sys.exit('Unexpected file type or path')
        path=entry.name[len('E042/'):]
        if path not in ('SHA256SUMS','SHA256SUMS.sig'):
            data=archive.extractfile(entry).read()
            if inventory.pop(path)!=hashlib.sha256(data).hexdigest() or b'PRIVATE KEY-----' in data:
                sys.exit('Unexpected content')
    if inventory:
        sys.exit('Missing signed file')
with zipfile.ZipFile(target,'x',compression=zipfile.ZIP_DEFLATED) as z:
    for item in files:
        z.write(folder/item,name+'/'+item)
    z.writestr(name+'/VPS_E042.md',note+docs)
with tempfile.TemporaryDirectory() as tmp,zipfile.ZipFile(target) as z:
    if z.testzip():
        sys.exit('Corrupt archive')
    z.extractall(tmp)
    dest=Path(tmp)/name
    command=['bash',dest/'field.sh','verify']
    sp.run(command,check=True)
    if any(b'-----BEGIN PRIVATE KEY-----' in (dest/name).read_bytes() for name in files):
        sys.exit('Unexpected private key')
    for item in ['limit.py','patch.json','issue.mjs','hosts.json','release-index.json',field.ARCHIVE,field.ARCHIVE+'.sig']:
        file=dest/item
        original=file.read_bytes()
        file.write_bytes(bytes([original[0]^1])+original[1:])
        if sp.run(command,capture_output=True).returncode==0:
            sys.exit('Accepted modified '+item)
        file.write_bytes(original)
(folder/'VPS_E042.md').write_text(note+docs)
print('PASS shell syntax, inventory, signatures and seven tamper refusals')
print(target.name,target.stat().st_size,hashlib.sha256(target.read_bytes()).hexdigest())
