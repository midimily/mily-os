"""Make a private Mac operator zip. Only explicitly listed public inputs and host mapping are included."""
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tempfile
import zipfile

here=Path(__file__).resolve().parent
root=here.parents[2]
spec=importlib.util.spec_from_file_location('field',here/'field.py')
field=importlib.util.module_from_spec(spec)
spec.loader.exec_module(field)
os.umask(0o077)
folder=Path(sys.argv[1]).resolve()
target=folder.with_suffix('.zip')
sp.run(['bash',folder/'field.sh','verify'],check=True)
targets=json.loads((folder/'hosts.json').read_bytes())
files=['release-index.json','release-index.json.sig','test-signing-public.pem','hosts.json','field.sh','field.py']
for role in ('B','A'):
    item,_=field.verified(role,folder)
    files.extend([item['archive'],item['archive']+'.sig'])
docs=['VPS_E029_RUNBOOK.md','VPS_E029_B.md','VPS_E029_A.md']
record='P0_E029_RELEASE_2026-12-16.md'
for doc in [*docs,record]:
    text=(root/'docs'/('acceptance' if doc==record else 'releases')/doc).read_text()
    text=text.replace('../acceptance/'+record,record).replace('../releases/VPS_E029','VPS_E029')
    text=text.replace('[前期副本演练](P0_E029_2026-12-16.md)','前期记录见项目仓库 docs/acceptance/')
    title,body=text.split('\n',1)
    text=title+'\n\n**本机专用**　平台 B（Debian 12）`'+targets['B']+'`　业务 A（Debian 13）`'+targets['A']+'`。仅在 Mac 运行 field.sh。若使用解压副本，先进入该副本的 e029-vps 目录。\n'+body
    for chunk in re.findall(r'```bash\n(.*?)\n```',text,re.S):
        sp.run(['bash','-n'],input=chunk,text=True,check=True)
    with (folder/doc).open('x') as out:
        out.write(text)
    files.append(doc)
with zipfile.ZipFile(target,'x',compression=zipfile.ZIP_STORED) as archive:
    for name in files:
        archive.write(folder/name,'e029-vps/'+name)
with tempfile.TemporaryDirectory() as temp, zipfile.ZipFile(target) as archive:
    assert not archive.testzip()
    archive.extractall(temp)
    extracted=Path(temp)/'e029-vps'
    for doc in [*docs,record]:
        for link in re.findall(r'\]\(([^)# ]+)',(extracted/doc).read_text()):
            if not link.startswith('https://'):
                assert (extracted/link).is_file(),link
    sp.run(['bash',extracted/'field.sh','verify'],check=True)
print(target,'bytes',target.stat().st_size,'files',len(files))
