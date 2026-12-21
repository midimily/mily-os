"""Offline verification of the delivered Mac operator and the exact archive. No service operations."""
from hashlib import sha256
from pathlib import Path
import importlib.util
import json
import subprocess
import sys
import tarfile
import tempfile
import zipfile

sys.path.insert(0,str(Path(__file__).resolve().parent))
import field
from field import require

def boundaries(upgrade):
    check=upgrade.check_window
    op='authorize-production'
    first={'production':'absent'}
    renewal='rotate-production'
    start=1797841600000
    expired=dict(production='expired',generation=1,issuedAt=start,committedAt=start+1,
                 lastReceivedMs=start+2000,expiresAt=start+1800000)
    def grant(ms):
        return json.dumps(dict(approval=dict(issuedAt=start,expiresAt=start+ms)))
    short,long=grant(1800000),grant(30*86400000)
    check(op,first,short)
    check(renewal,expired,long)
    check('revoke-production',expired,b'')
    for args in [(op,first,long),(op,expired,short),(renewal,expired,short),
                 (renewal,dict(expired,production='configured'),long),
                 *((renewal,dict(expired,lastReceivedMs=t),long) for t in (None,start,start+1800000))]:
        try:
            check(*args)
        except RuntimeError:
            continue
        raise AssertionError('accepted an unsafe window transition')


def main():
    operator,info=field.select(field.CANDIDATE)
    require(info['from']==field.ORIGINAL and info['productionDefault']=='off' and info['capacityValidated'] is False)
    require(operator.COMBINED and not operator.WINDOW_ONLY)
    archive=operator.HERE/operator.ARCHIVE
    # Authenticate the exact files that will be executed, including core.py.
    with tempfile.TemporaryDirectory() as tmp, tarfile.open(archive) as tar:
        folder=Path(tmp)
        for name,digest in info['tooling'].items():
            require(Path(name).name==name)
            raw=tar.extractfile('E047/'+name).read()
            require(sha256(raw).hexdigest()==digest)
            if name in ('upgrade.py','core.py'):
                (folder/name).write_bytes(raw)
        spec=importlib.util.spec_from_file_location('upgrade',folder/'upgrade.py')
        upgrade=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(upgrade)
        require(upgrade.COMBINED and upgrade.DUAL and upgrade.PREVIOUS.name==field.ORIGINAL)
        _,prior=field.select(field.ORIGINAL)
        require(prior['inventory']==upgrade.PRIOR_SUMS)
        for key in ('operatorKey','productionOperatorKey','productionManifest','manifest','plan','origin'):
            require(info[key]==prior[key])
        boundaries(upgrade)
    command=field.read_request()
    require(field.CANDIDATE in command and field.ORIGINAL in command)
    subprocess.run(['/bin/bash','--noprofile','--norc','-n'],input=command,text=True,check=True)
    kit=operator.HERE.with_suffix('.zip')
    manual='VPS_E047.md'
    with zipfile.ZipFile(kit) as z:
        names={*info['operator'],operator.ARCHIVE,operator.ARCHIVE+'.sig','release-index.json',
               'release-index.json.sig','test-signing-public.pem',manual}
        require(len(z.infolist())==len(names))
        for name in names:
            content=z.read('e047-platform/'+name)
            require(content==(operator.HERE/name).read_bytes())
            if name==manual:
                require(info['releaseId'].encode() in content and info['sha256'].encode() in content)
    print(json.dumps(dict(release=info['releaseId'],file=kit.name,zipSha256=sha256(kit.read_bytes()).hexdigest(),
                          upgradeFrom=info['from'],firstWindowMinutes=30,negativeCases=7,verified=True,
                          productionReady=False,grantIssued=False,network=False,decision='hold')))

if __name__=='__main__':
    main()
