"""Local only. Package the allowlisted files and test the extracted verifier without VPS access."""
import os
from pathlib import Path
import runpy
import subprocess
import sys
from unittest.mock import patch
import zipfile


def require(ok):
    if not ok:
        raise ValueError('invalid window kit')


def main(source, output):
    os.umask(0o077)
    archive='mily-os-platform_0.1.0-alpha.1-test.e045_debian12_amd64.tar.gz'
    names={'release-index.json','release-index.json.sig','test-signing-public.pem','owner.mjs','hosts.json',
           'field.sh','field.py','patch.json','issue.mjs','limit.py','E045_FIRST_WINDOW.md',archive,archive+'.sig'}
    require(source.name=='e045-window' and source.parent.name.startswith('.build-window-') and
            source.resolve()==source and output==source.with_suffix('.zip'))
    require({p.name for p in source.iterdir()}==names)
    with zipfile.ZipFile(output,'x') as z:
        for name in sorted(names):
            path=source/name
            require(path.resolve()==path and path.is_file() and path.stat().st_nlink==1)
            info=zipfile.ZipInfo(source.name+'/'+name,(2026,12,21,0,0,0))
            info.external_attr=0o100600<<16
            z.writestr(info,path.read_bytes(),compress_type=zipfile.ZIP_DEFLATED)
    tmp=source.parent/'unpack'
    tmp.mkdir()
    with zipfile.ZipFile(output) as z:
        require(z.testzip() is None and set(z.namelist())=={source.name+'/'+n for n in names})
        z.extractall(tmp)
    folder=tmp/source.name
    def verify():
        return subprocess.run(['/bin/bash','field.sh','verify'],cwd=folder,stdin=subprocess.DEVNULL,
                              capture_output=True,timeout=5)
    result=verify()
    require(result.returncode==0 and b'30 min hold' in result.stdout)
    interface=runpy.run_path(str(folder/'field.py'))
    require(interface['DUAL'] is True and interface['WINDOW_ONLY'] is True)
    # No external process, interactive input or signing allowed in these negative cases.
    with patch('subprocess.Popen',side_effect=AssertionError), patch('sys.stdin.isatty',return_value=False):
        for args in (['authorize-production'],['rotate-production'],['authorize-test'],['window-30'],
                     ['window-30','60'],['publish'],['apply'],['upload'],['backup'],['probe-test','x']):
            try:
                interface['main'](args)
            except ValueError:
                continue
            raise ValueError('unexpected operator command')
    for name in ('owner.mjs','E045_FIRST_WINDOW.md','release-index.json'):
        path=folder/name
        original=path.read_bytes()
        path.write_bytes(original+b' ')
        require(verify().returncode!=0)
        path.write_bytes(original)


if __name__=='__main__':
    main(*(Path(s) for s in sys.argv[1:]))
