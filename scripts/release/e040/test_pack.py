"""Verify builder artifacts and tamper refusals without opening any signing key."""
import importlib.util
from pathlib import Path
from shutil import copytree
import subprocess as sp
import sys
import tempfile

spec = importlib.util.spec_from_file_location('kit', Path(__file__).with_name('pack.py'))
kit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kit)


def refused(folder, role):
    try:
        kit.verify(folder,role)
    except (OSError,ValueError,sp.CalledProcessError):
        return
    raise AssertionError('expected rejection')


def check(role, source):
    label = kit.KITS[role][0]
    kit.verify(source,role)
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)/'copy'
        copytree(source,folder)
        refused(folder,'observer' if role=='trial' else 'trial')
        extra = folder/'unexpected'
        extra.write_text('untrusted')
        refused(folder,role)
        extra.unlink()
        for name in (label+'.tar.gz','SHA256SUMS','SHA256SUMS.sig'):
            with (folder/name).open('r+b') as f:
                first = f.read(1)
                f.seek(0)
                f.write(bytes([first[0]^1]))
                f.flush()
                refused(folder,role)
                f.seek(0)
                f.write(first)
        pub=folder/'test-signing-public.pem'
        pub.unlink()
        pub.symlink_to(source/pub.name)
        refused(folder,role)
        print(role,'PASS 6 refusals')


if __name__=='__main__':
    if len(sys.argv)!=3:
        sys.exit('Usage: test_pack.py OBSERVER_DIR TRIAL_DIR')
    for role,location in zip(('observer','trial'),sys.argv[1:]):
        check(role,Path(location).resolve())
