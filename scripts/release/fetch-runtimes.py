"""Download pinned public runtime inputs. Never reads credentials or deploys."""
import json,pathlib,urllib.request,hashlib,base64,os
root=pathlib.Path('.local/release-runtime');root.mkdir(parents=True,exist_ok=True)
def fetch(url,path,expected,algorithm):
    data=path.read_bytes() if path.exists() else urllib.request.urlopen(url,timeout=90).read()
    digest=hashlib.new(algorithm,data).digest()
    actual=base64.b64encode(digest).decode() if algorithm=='sha512' else digest.hex()
    if actual!=expected:raise ValueError('Pinned input hash mismatch: '+path.name)
    if not path.exists():
        with path.open('xb') as f:f.write(data)
    print(path.name,'verified',len(data),'bytes',flush=True)
for name,pin in json.load(open('config/test-kit-runtimes.json')).items():
    fetch(pin['url'],root/(name+'.tgz'),pin['integrity'].removeprefix('sha512-'),'sha512')
    if 'licenseUrl' in pin:fetch(pin['licenseUrl'],root/(name+'-LICENSE'),pin['licenseSha256'],'sha256')
