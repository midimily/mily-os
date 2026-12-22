"""Authenticate the two vite-ai v1.9.0 deliveries without invoking a peer script."""
import hashlib
import io
import json
from pathlib import Path
import runpy
import subprocess as sp
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[3]
BASE = ROOT.parent/'vite-ai-site/output/deploy'
NAME = 'viteai-e049-v1.9'
DEB = 'viteai-e049_1.9.0-1_amd64.deb'
RELEASE = 'e049-8991974bfd505950d7657794'
MANIFEST = '88633ab1126a4d270aea89f27374b2e5f6d10901a1b3c1316f6fc674de996eb7'
APPROVER = '172c2adc4cbbf732bb8661c06f9ea0e9331dd581bf436ee4e570e1cf82f05d77'
PINS = {NAME:'314d47214d0ad81c0e82a3717669ee84b2364f97d1b7b93e29505e1b68e3e27c',
        NAME+'-request':'73178e800b9c877f771f689f80e48b448e64d3ae9aedac24095dd65dbeb29e2d',
        DEB:'5a74b5b081b069a8376ea15f156f13c696bb09ce6c7ece68f2d1402bf759c829'}
COMMON = set('AUTHORIZATION.md PERFORMANCE.md bot-delivery.sample.json manifest.json mysql-results.json results.json test-public.pem'.split())
TRUST = runpy.run_path(str(ROOT/'scripts/release/e039/peer_kit.py'))
read = TRUST['private_file']
require = TRUST['require']
sha = lambda b: hashlib.sha256(b).hexdigest()


def signed(base, name, expected):
    raw = read(base/(name+'.zip'))
    require(sha(raw)==PINS[name])
    files = {}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        for item in z.infolist():
            leaf = Path(item.filename).name
            require(item.filename==name+'/'+leaf and leaf not in files and 0<item.file_size<=131072)
            files[leaf] = z.read(item)
            require(files[leaf]==read(base/name/leaf))
    require(set(files)==expected|{'field.sh','SHA256SUMS','SHA256SUMS.sig'})
    ssl = Path('/opt/homebrew/opt/openssl@3/bin/openssl')
    if not ssl.is_file():
        ssl = 'openssl'
    with tempfile.TemporaryDirectory() as d:
        for f in ('test-public.pem','SHA256SUMS','SHA256SUMS.sig'):
            (Path(d)/f).write_bytes(files[f])
        der = sp.check_output([ssl,'pkey','-pubin','-in','test-public.pem','-outform','DER'],cwd=d)
        require(sha(der)==TRUST['PUBLIC_DER'])
        sp.run([ssl,'pkeyutl','-verify','-pubin','-inkey','test-public.pem','-rawin',
                '-in','SHA256SUMS','-sigfile','SHA256SUMS.sig'],check=True,cwd=d,stdout=sp.DEVNULL)
    require(files['SHA256SUMS']==''.join(sha(files[f])+'  '+f+'\n' for f in sorted(expected|{'field.sh'})).encode())
    return files


def members(blob):
    files = {}
    with tarfile.open(fileobj=io.BytesIO(blob),mode='r:gz') as t:
        for entry in t:
            require(entry.name.startswith('./') and '..' not in entry.name.split('/'))
            if entry.isdir():
                continue
            require(entry.isfile() and entry.name not in files and 0<entry.size<=131072)
            files[entry.name]=t.extractfile(entry).read()
    return files


def verify(base=BASE):
    request = signed(base,NAME+'-request',COMMON|{'RELEASE.sha256'})
    sender = signed(base,NAME,COMMON|{DEB,'grants.sql','index.sql','window.sql','RUNBOOK.md'})
    require(all(sender[f]==request[f] for f in COMMON))
    require(request['RELEASE.sha256']==(PINS[NAME]+'  '+NAME+'.zip\n'+PINS[DEB]+'  '+DEB+'\n').encode())
    require(sha(sender[DEB])==PINS[DEB] and sha(sender['manifest.json'])==MANIFEST)
    sections=runpy.run_path(str(ROOT/'scripts/release/e039/read-deb.py'))['parts'](sender[DEB])
    control=members(sections['control.tar.gz'])
    require(set(control)=={'./control','./postinst','./prerm'} and
            control['./control'].startswith(b'Package: viteai-e049\nVersion: 1.9.0-1\nArchitecture: amd64\n'))
    data=members(sections['data.tar.gz'])
    home='./usr/lib/viteai-e049/'
    require(sha(data[home+'operator.pem'])==APPROVER==sha(read(ROOT/'.local/e045-owner/operator.pem')))
    require(data[home+'window.sql']==sender['window.sql'])
    kit={path[len(home+'kit/'):]:content for path,content in data.items() if path.startswith(home+'kit/')}
    require(len(kit)==11 and all((ROOT/f).read_bytes()==blob for f,blob in kit.items()))
    for f in ('manifest.json','bot-delivery.sample.json'):
        require(kit['docs/integration/e049/'+f]==sender[f])
    require(b"scope='all-production-enterprises'" in data[home+'source.mjs'])
    require(b'*:00/5:47 UTC' in data['./usr/lib/systemd/system/viteai-e049.timer'])
    results=json.loads(sender['results.json'])
    require(results['releaseId']==RELEASE and results['debSHA256']==PINS[DEB] and
            results['synthetic'] is True and results['externalRequests']==0 and results['productionGrant'] is False and
            results['acks']==['stored','duplicate','stored'] and all(results[k] is True for k in
            ('oldTokenRejected','revokeHalted','wechatStoredBeforeAndAfter','identicalReplay','pressureAndPoolGuard')))
    sql=json.loads(sender['mysql-results.json'])
    require([item['tenants'] for item in sql]==[2,10])
    for item in sql:
        require(item['synthetic'] and item['singleConnection'] and item['missingIndexRefused']
                and item['crossTenantRejected'] and item['duplicatesRejected'] and item['denials']==3
                and ['bot_monitor_deliveries','range','bot_monitor_deliveries_created_at_idx'] in item['plan']
                and all([name,'eq_ref','PRIMARY'] in item['plan'] for name in ('r','g'))
                and item['counts']==[dict(sent=2,failed=2,unknown=7),dict(sent=0,failed=0,unknown=0)])
    return dict(release=RELEASE,scope='vite-ai/production',tenants='all-production-enterprises',
                resource='wecom-bot-notify',manifestSha256=MANIFEST,sender='1.9.0',debSha256=PINS[DEB],
                matchingKitFiles=len(kit),expectedPoints=288,maxDailyPoints=320,signatures=2,
                isolatedP95Ms=[x['timings']['normal']['p95ms'] for x in sql],
                liveSource='not_checked',grantIssued=False,reported=False)


if __name__=='__main__':
    print(json.dumps(verify()))
