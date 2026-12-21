"""Inspect release archives as data. Signatures and trust pins are checked by peer.mjs."""
import base64
import hashlib
import io
import json
from pathlib import Path
import runpy
import stat
import sys
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[3]
PARTS = runpy.run_path(str(ROOT/'scripts/release/e039/read-deb.py'))['parts']
SENDER = ROOT.parent/'vite-ai-site/output/deploy'
BASE = './usr/lib/viteai-e039/'
SYSTEMD = './usr/lib/systemd/system/viteai-e039.'
MAX = 8 * 1024 * 1024


def require(ok):
    if not ok:
        raise ValueError('delivery inventory does not match pinned pair')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def bounded(file):
    st = file.lstat()
    require(file.resolve(strict=True)==file and stat.S_ISREG(st.st_mode) and st.st_nlink==1 and 0<st.st_size<=MAX)
    return file.read_bytes()


def match_zip(folder, names):
    raw = bounded(folder.parent/(folder.name+'.zip'))
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        require(len(z.infolist())==len(names))
        expected = {folder.name+'/'+n:n for n in names}
        require(sum(f.file_size for f in z.infolist())<=MAX)
        contents = {}
        for f in z.infolist():
            require(f.filename in expected and not f.is_dir() and f.orig_filename==f.filename
                    and stat.S_IFMT(f.external_attr >> 16) in (0,stat.S_IFREG))
            name = expected.pop(f.filename)
            data = z.read(f)
            require(data==bounded(folder/name))
            contents[name] = data
        require(not expected)
    return sha(raw),contents


def files(raw):
    result = {}
    total = 0
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as archive:
        for member in archive:
            name = member.name
            require(name and name not in result and not name.startswith('/') and '..' not in name.split('/')
                    and (member.isfile() or member.isdir()))
            total += member.size
            require(total<=32*1024*1024 and len(result)<2048)
            value = archive.extractfile(member).read() if member.isfile() else None
            result[name] = (member.mode,member.uid,member.gid,value)
    return result


def deb(raw):
    sections = PARTS(raw)
    result = files(sections['control.tar.gz'])
    data = files(sections['data.tar.gz'])
    require(not result.keys() & data.keys())
    result.update(data)
    return result


def compare(old,new,test_pin,prod_pin):
    require(old.keys()==new.keys() and sum(row[3] is not None for row in new.values())==13)
    changed = set()
    for name,row in new.items():
        require(row[:3]==old[name][:3] and row[1:3]==(0,0))
        if row[3]!=old[name][3]:
            changed.add(name)
    require(changed=={'./control',BASE+'operator.pem',BASE+'binding.py'})
    def value(name):
        return new[name][3]
    require(value('./control')==old['./control'][3].replace(b'Version: 1.8.0-1\n',b'Version: 1.8.1-1\n')
            and b'Package: viteai-e039\n' in value('./control') and b'Architecture: amd64\n' in value('./control'))
    require(sha(value(BASE+'operator.pem'))==prod_pin!=test_pin==sha(old[BASE+'operator.pem'][3]))
    require(value(BASE+'binding.py')==old[BASE+'binding.py'][3].replace(test_pin.encode(),prod_pin.encode()))
    for *_,body in new.values():
        if body:
            require(test_pin.encode() not in body and old[BASE+'operator.pem'][3] not in body)
    marker = b'ConditionPathExists=/etc/viteai-e039/confirmed'
    require(marker in value(SYSTEMD+'service') and marker in value(SYSTEMD+'timer')
            and b'OnUnitInactiveSec=300s' in value(SYSTEMD+'timer'))
    return sorted(Path(name).name for name in changed)


def main(pins):
    folder = SENDER/'viteai-e039-v1.8.1'
    sums = bounded(folder/'SHA256SUMS')
    require(sha(sums)==pins['senderInventory'])
    mapping = {line[66:]:line[:64] for line in sums.decode().splitlines()}
    sender_hash,shipment = match_zip(folder,set(mapping)|{'SHA256SUMS','SHA256SUMS.sig'})
    require(all(sha(shipment[n])==v for n,v in mapping.items()))
    previous = bounded(SENDER/'viteai-e039-v1.8/viteai-e039_1.8.0-1_amd64.deb')
    current = shipment['viteai-e039_1.8.1-1_amd64.deb']
    require(sha(previous)==pins['oldDeb'] and sha(current)==pins['deb'])
    before,after = deb(previous),deb(current)
    changed = compare(before,after,pins['test'],pins['production'])
    manifest = after[BASE+'manifest.json'][3]
    require(manifest==shipment['manifest.json']==bounded(ROOT/'docs/integration/e039/manifest.json')
            and sha(manifest)==pins['manifest'])
    receiver = ROOT/'artifacts/e045-platform'
    idx = json.loads(bounded(receiver/'release-index.json'))
    name = idx['archive']
    kit_hash,kit = match_zip(receiver,{'release-index.json','release-index.json.sig','test-signing-public.pem',
                                      'VPS_E045.md',name,name+'.sig',*idx['operator']})
    require(sha(kit[name])==pins['receiver'] and sha(kit['release-index.json'])==pins['index'])
    for path,digest in idx['operator'].items():
        require(sha(kit[path])==digest)
    tree = {k:v[3] for k,v in files(kit[name]).items() if v[3] is not None}
    inventory = tree.pop('E045/SHA256SUMS')
    signature = tree.pop('E045/SHA256SUMS.sig')
    require(sha(inventory)==idx['inventory'] and len(signature)==64 and
            tree['E045/test-signing-public.pem']==kit['test-signing-public.pem'])
    expected = {'E045/'+line[66:]:line[:64] for line in inventory.decode().splitlines()}
    require({k:sha(v) for k,v in tree.items()}==expected)
    app = json.loads(tree['E045/app/release.json'])
    require(sha(tree['E045/app/release.json'])==idx['application'] and
            app['platformRelease']['releaseId']==idx['releaseId'] and app['webBuild']['environment']=='dual'
            and app['webBuild']['productionOperatorKey']==pins['production']
            and app['webBuild']['operatorKey']==pins['test'])
    require(json.loads(tree['E045/index.json'])=={k:v for k,v in idx.items()
            if k not in ('archive','sha256','inventory','operator')})
    pub = after[BASE+'operator.pem'][3].replace(b'\n',b'\\n')
    require(all(pub in f for f in [tree['E045/app/server.mjs'],tree['E045/pilot.mjs'],kit['owner.mjs']]))
    return dict(_sums=base64.b64encode(inventory).decode(),_signature=base64.b64encode(signature).decode(),
                senderZipSha256=sender_hash,receiverZipSha256=kit_hash,receiverFiles=len(tree),
                senderDebFiles=13,changed=changed,permissionsUnchanged=True,
                testIssuerExcluded=True,receiverKeyMatched=True,manifestMatched=True)


if __name__=='__main__':
    print(json.dumps(main(json.loads(sys.stdin.buffer.read(4096)))))
