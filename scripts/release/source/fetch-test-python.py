"""Public Debian inputs for the disposable offline build-test image, not the shipped SDK."""
import pathlib, urllib.request, lzma, hashlib, json
names = set('libpython3.11-minimal python3.11-minimal python3-minimal libpython3.11-stdlib python3.11 libpython3-stdlib python3 libexpat1 media-types readline-common libreadline8 libsqlite3-0 libbz2-1.0 liblzma5 libffi8 libncursesw6 libnsl2 libtirpc3 libtirpc-common libdb5.3 libuuid1 libgssapi-krb5-2 libkrb5-3 libk5crypto3 libkrb5support0 libkeyutils1 libcom-err2'.split())
dest = pathlib.Path('.local/source-inputs/debian-python')
dest.mkdir(parents=True, exist_ok=True)
index = urllib.request.urlopen('https://deb.debian.org/debian/dists/bookworm/main/binary-amd64/Packages.xz',timeout=60).read()
found = []
for para in lzma.decompress(index).decode().split('\n\n'):
    f = dict(line.split(': ',1) for line in para.splitlines() if ': ' in line and not line.startswith(' '))
    if f.get('Package') not in names: continue
    p = dest / pathlib.Path(f['Filename']).name
    b = p.read_bytes() if p.exists() else urllib.request.urlopen('https://deb.debian.org/debian/'+f['Filename'],timeout=60).read()
    if hashlib.sha256(b).hexdigest()!=f['SHA256']: raise ValueError('Debian input hash mismatch')
    if not p.exists(): p.write_bytes(b)
    found.append({k:f[k] for k in ['Package','Version','Filename','SHA256']})
if {x['Package'] for x in found}!=names: raise ValueError('Incomplete Debian dependency inputs')
(dest/'source.json').write_text(json.dumps(found,indent=2)+'\n')
print('Verified',len(found),'Debian packages')
