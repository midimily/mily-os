"""Download fixed public OCI amd64 bases through host networking; verify every digest before Docker import."""
import urllib.request, json, hashlib, gzip, shutil, tarfile, pathlib
BASE = pathlib.Path('.local/release-runtime/images')
BASE.mkdir(parents=True, exist_ok=True)
IMAGES = {'12': 'sha256:e5a8dee7bc1e6a215d224a7ef8206f7e77271bc3cabd5febf2beafac0674f174', '13': 'sha256:db4f733c26868756bae92ac764d7e99bf31809ce7db886ed525960fe7d544601'}
class Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        out = super().redirect_request(req, fp, code, msg, headers, newurl)
        if out: out.remove_header('Authorization')
        return out
opener = urllib.request.build_opener(Redirect())
def get(url, headers=None): return opener.open(urllib.request.Request(url, headers=headers or {}), timeout=60)
token = json.load(get('https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/node:pull'))['token']
def headers(): return {'Authorization':'Bearer '+token,'Accept':'application/vnd.oci.image.manifest.v1+json'}
def digest(p):
    h=hashlib.sha256()
    with open(p,'rb') as f:
        for b in iter(lambda:f.read(1048576),b''): h.update(b)
    return 'sha256:'+h.hexdigest()
def download(ref, kind, dest):
    if dest.exists(): assert digest(dest)==ref; return
    with get('https://registry-1.docker.io/v2/library/node/'+kind+'/'+ref,headers()) as source, open(str(dest)+'.partial','wb') as out: shutil.copyfileobj(source,out)
    assert digest(str(dest)+'.partial')==ref
    pathlib.Path(str(dest)+'.partial').rename(dest)
for version, ref in IMAGES.items():
    dest=BASE/('debian'+version);dest.mkdir(exist_ok=True)
    manifest_path=dest/'oci-manifest.json';download(ref,'manifests',manifest_path);manifest=json.load(open(manifest_path))
    config=dest/(manifest['config']['digest'][7:]+'.json');download(manifest['config']['digest'],'blobs',config);c=json.load(open(config));assert c['architecture']=='amd64' and c['os']=='linux'
    layers=[]
    for n,layer in enumerate(manifest['layers']):
        compressed=BASE/(layer['digest'][7:]+'.gz');download(layer['digest'],'blobs',compressed);out=dest/(layer['digest'][7:]+'.tar')
        if not out.exists():
            with gzip.open(compressed,'rb') as src,open(out,'wb') as f:shutil.copyfileobj(src,f)
        assert digest(out)==c['rootfs']['diff_ids'][n];layers.append(out.name)
    tag='mily-test-debian:'+version+'-amd64'
    (dest/'manifest.json').write_text(json.dumps([{'Config':config.name,'RepoTags':[tag],'Layers':layers}]))
    archive=BASE/('debian'+version+'-amd64.tar')
    with tarfile.open(archive,'w') as tar:
        for name in [config.name,'manifest.json',*layers]:tar.add(dest/name,arcname=name,recursive=False)
    (dest/'source.json').write_text(json.dumps({'repository':'docker.io/library/node','manifestDigest':ref,'tag':tag,'configDigest':manifest['config']['digest'],'archiveSha256':digest(archive)},indent=2)+'\n')
    print(json.dumps({'version':version,'archive':str(archive),'sha256':digest(archive)}),flush=True)
