"""Offline only. Verify Mac operator ZIP and syntax-check generated scripts without running them."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'e044'))
import archives
from archives import observe, require

KIT_SHA = '2e2b13a3f2c6c6ab65a4a16211ca6ec986f54424a33166676d011efb48dab420'
TAR_SHA = '6cd00e2c43c228fefa5ebc974c87f2072420a07ef5d18ec7751aa82dbea51cc7'


def syntax(code):
    subprocess.run(['/bin/bash','--noprofile','--norc','-n'],input=code,text=True,check=True,
                   env={'PATH':'/usr/bin:/bin'},timeout=5)


def main():
    require(len(sys.argv)==1)
    observe.select_receiver_release()
    archive = observe.BUNDLE.with_suffix('.zip')
    require(archive.resolve(strict=True)==archive and archive.is_file() and archive.stat().st_size<8388608)
    raw = archive.read_bytes()
    require(hashlib.sha256(raw).hexdigest()==KIT_SHA)
    import io
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(io.BytesIO(raw)) as bundle:
        # Only the exact reviewed archive, and only in a temporary directory.
        bundle.extractall(tmp)
        observe.BUNDLE = Path(tmp).resolve()/'e045-platform'
        field,info = observe.verified_operator()
        require(info['sha256']==TAR_SHA and info['productionDefault']=='off' and not info['productionReady'])
        syntax((observe.BUNDLE/'field.sh').read_text())
        for action in field.ACTIONS[1:]:
            tx = None
            if action in ('restore-check','cold-seal','cold-check'):
                tx = '0'*32
                if action=='cold-check':
                    tx += ' '+'1'*64
            syntax(field.remote(action,info,tx))
        syntax(archives.command())
        print(json.dumps(dict(release=info['releaseId'], fromRelease=info['from'], operatorZipSha256=KIT_SHA,
                              verified=True, generatedScripts=len(field.ACTIONS)-1, observationSyntax=True,
                              productionDefault=info['productionDefault'], vpsContacted=False, grantIssued=False)))


if __name__=='__main__':
    main()
