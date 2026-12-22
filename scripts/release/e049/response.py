"""Make a historical, non-authorizing receipt from the attended E049 checks."""
import difflib
import json
import os
from pathlib import Path
import re
import sys
import zipfile

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from review import ROOT,RELEASE,MANIFEST,DEB,PINS,read,require,sha
from compat import ORIGINAL,PATCHED,checked


def project(confirmed,timer,compat,pair,registries):
    scope='vite-ai/production'
    issued=confirmed['issuedAt']
    expires=confirmed['expiresAt']
    require(type(issued) is int and type(expires) is int and issued>0 and expires-issued==30*86400000)
    require(confirmed['planReadback'] is True and confirmed['resource']=='wecom-bot-notify' and
            confirmed['scope']==scope and timer['issuedAt']==issued and timer['enabled'] is True)
    require(compat==dict(restore=False,original=ORIGINAL,installed=PATCHED))
    require(pair['scope']==scope and pair['metric']=='bot_delivery' and 1<=len(pair['windows'])<=2)
    receipts=[]
    for w in pair['windows']:
        require(w['current'] is True and set(w)=={'sequence','end','received','sent','failed','unknown','current'})
        require(all(type(v) is int and v>=0 for k,v in w.items() if k!='current'))
        count=w['sent']+w['failed']+w['unknown']
        require(count<=2000 and w['sequence']>0 and w['end']%300000==0 and
                issued<=w['end']-300000<w['end']<=w['received']<expires)
        if receipts:
            require(w['sequence']>receipts[-1]['sequence'] and w['end']>receipts[-1]['windowEnd'])
        window={k:v for k,v in w.items() if k!='sequence'}
        require(any(r['release']==RELEASE and r['bot'].get('issuedAt')==issued and
                    r['bot'].get('expiresAt')==expires and r['bot']['state']=='configured' and
                    r['bot'].get('window')==window and w['received']<=r['observedAt']<expires for r in registries))
        receipts.append(dict(sequence=w['sequence'],windowEnd=w['end'],received=w['received'],
                             samples=count,unknown=w['unknown']))
    last=registries[-1]
    bot=last['bot']
    require(last['release']==RELEASE and bot['state']=='configured' and bot['issuedAt']==issued and
            bot['expiresAt']==expires and type(last['observedAt']) is int and
            receipts[-1]['received']<=last['observedAt']<expires and
            type(bot['generation']) is int and bot['generation']>0 and
            type(bot['used']) is int and 0<=bot['used']<=320 and bot['remaining']==320-bot['used'])
    return dict(format=1,evidence='historical_observation_only',observedAt=last['observedAt'],
                release=RELEASE,scope=scope,installationId='vite-ai-production-e049',
                authorizedWriter='viteai-e049.timer',tenants='all-production-enterprises',
                resource='wecom-bot-notify',metric='bot_delivery',revision='1.0.0',manifestSha256=MANIFEST,
                registry='configured',generation=bot['generation'],planReadback=True,issuedAt=issued,
                expiresAt=expires,intervalSeconds=300,expectedDailyPoints=288,utcDayLimit=320,
                sender='1.9.0-1',debSha256=PINS[DEB],originalEntrySha256=ORIGINAL,localEntrySha256=PATCHED,
                matchedWindows=receipts,productionHealth='unknown')


def receipt(folder):
    def files(kind):
        paths=sorted(p for p in folder.glob(kind+'-*.json') if re.fullmatch(kind+r'-\d{13}\.json',p.name))
        require(paths)
        return paths
    def load(p):return json.loads(read(p))
    def latest(kind):return load(files(kind)[-1])
    return project(latest('confirmed'),latest('timer'),latest('compat'),latest('matched'),
                   [load(p) for p in files('registry')[-32:]])


def main():
    os.umask(0o077)
    require(len(sys.argv)==1)
    old,new,_,_=checked()
    report=receipt(ROOT/'.local/e049')
    payload=json.dumps(report,ensure_ascii=False,indent=2).encode()+b'\n'
    diff=''.join(difflib.unified_diff(old.decode().splitlines(True),new.decode().splitlines(True),
                'a/monitoring/e049/main.mjs','b/monitoring/e049/main.mjs')).encode()
    out=ROOT/'artifacts/e049-bot-response'
    out.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(out.resolve()==out and out.stat().st_uid==os.getuid() and not out.stat().st_mode&0o022)
    stem='vite-ai-e049-'+sha(payload)[:16]
    target=out/(stem+'.zip')
    content={'registration.json':payload,'credential-layout.diff':diff,
             'README.md':read(HERE/'response.md')}
    if not target.exists():
        with zipfile.ZipFile(target,'x',zipfile.ZIP_DEFLATED) as archive:
            for name,data in content.items():archive.writestr(name,data)
    with zipfile.ZipFile(target) as archive:
        require(archive.namelist()==list(content) and all(archive.read(k)==v for k,v in content.items()))
    print(json.dumps(dict(file=str(target.relative_to(ROOT)),sha256=sha(read(target)),
                          matched=len(report['matchedWindows']),actualGrant=False)))


if __name__=='__main__':main()
