"""Assemble a Mac-only operator zip. The B-side probe is sent on stdin, no credentials are copied."""
from pathlib import Path
import importlib.util
import os
import re
import subprocess as sp
import sys
import tempfile
import zipfile

os.umask(0o077)
root=Path(__file__).resolve().parents[3]
folder=Path(sys.argv[1]).resolve()
target=folder.with_suffix('.zip')
spec=importlib.util.spec_from_file_location('field',folder/'field.py')
field=importlib.util.module_from_spec(spec)
spec.loader.exec_module(field)
info,hosts=field.verified()
files=['test-signing-public.pem','release-index.json','release-index.json.sig',*info['hashes']]
for action in ['capacity','start','storage','check','status','stop']:
    _,script,_=field.remote(info,action,'15')
    sp.run(['bash','-n'],input=script,text=True,check=True)
text=(root/'docs/releases/VPS_E030_PASSIVE.md').read_text()
for chunk in re.findall(r'\x60\x60\x60bash\n(.*?)\n\x60\x60\x60',text,re.S):
    sp.run(['bash','-n'],input=chunk,text=True,check=True)
text=re.sub(r'\[([^]]+)\]\((?!https://)[^)]+\)',r'\1（见项目文档）',text)
name='e030-passive-r2'
note=f"**仅限本机运维**　A 为 {hosts['A']}，B 为 {hosts['B']}。若使用解压副本，请在解压后的 {name} 目录运行命令。只在 Mac 使用，无需手工上传整个目录。\n\n"
with zipfile.ZipFile(target,'x',compression=zipfile.ZIP_DEFLATED) as z:
    for f in files:
        z.write(folder/f,name+'/'+f)
    z.writestr(name+'/VPS_E030_PASSIVE.md',note+text)
with tempfile.TemporaryDirectory() as tmp,zipfile.ZipFile(target) as z:
    if z.testzip():
        sys.exit('Operator zip corrupted')
    z.extractall(tmp)
    dest=Path(tmp)/name
    cmd=['bash',dest/'field.sh','verify']
    sp.run(cmd,check=True)
    for name in [field.ARCHIVE,'capacity.py','hosts.json']:
        path=dest/name
        original=path.read_bytes()
        path.write_bytes(original+b'!')
        if sp.run(cmd,capture_output=True).returncode==0:
            sys.exit('Tampered payload accepted')
        path.write_bytes(original)
print('PASS: shell syntax, extracted signature and three tamper refusals',target,target.stat().st_size)
