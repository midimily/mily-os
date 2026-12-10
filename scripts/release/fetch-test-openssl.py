"""Public Debian packages used only in disposable integration images."""
import urllib.request,lzma,hashlib,json,pathlib
base=pathlib.Path('.local/release-runtime/debian-deps')
for suite in ['bookworm','trixie']:
    dest=base/suite;dest.mkdir(parents=True,exist_ok=True)
    data=urllib.request.urlopen('https://deb.debian.org/debian/dists/'+suite+'/main/binary-amd64/Packages.xz',timeout=60).read()
    selected=[]
    for para in lzma.decompress(data).decode().split('\n\n'):
        fields=dict(line.split(': ',1) for line in para.splitlines() if ': ' in line and not line.startswith(' '))
        if fields.get('Package') not in ['openssl','libssl3','libssl3t64','openssl-provider-legacy','ca-certificates']:continue
        name=fields['Filename'];content=urllib.request.urlopen('https://deb.debian.org/debian/'+name,timeout=60).read()
        assert hashlib.sha256(content).hexdigest()==fields['SHA256']
        (dest/pathlib.Path(name).name).write_bytes(content)
        selected.append({k:fields[k] for k in ['Package','Version','Filename','SHA256']})
    assert any(x['Package']=='openssl' for x in selected)
    (dest/'source.json').write_text(json.dumps(selected,indent=2))
    print(suite,[(x['Package'],x['Version']) for x in selected],flush=True)
