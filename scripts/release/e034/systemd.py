"""Exercise the actual application selection code on a throwaway unit in the dedicated VM."""
from pathlib import Path
import subprocess as sp

root=Path(__file__).resolve().parents[3]
import sys
folder=Path(sys.argv[1]).resolve()/'E042'
if (folder/'upgrade.py').read_bytes()!=(root/'deploy/e034/upgrade.py').read_bytes() or \
   (folder/'core.py').read_bytes()!=(root/'deploy/e030b/upgrade.py').read_bytes():
    sys.exit('Verify the original E042 tooling first')
src="""import tempfile, os, subprocess, time
from pathlib import Path
stage=tempfile.TemporaryDirectory(dir='/run',prefix='e034-source-')
__file__=str(Path(stage.name)/'upgrade.py')
Path(stage.name,'core.py').write_text("""+repr((folder/'core.py').read_text())+""")
"""+(folder/'upgrade.py').read_text().split("if __name__==")[0]
fixture=r'''
import time

assert os.getuid()==0 and Path('/run/systemd/system').is_dir()
class System:
    USER='nobody'
    def run(self,*args):
        subprocess.run(args,check=True,timeout=30)
    def show(self,unit,*keys):
        info=subprocess.check_output(['systemctl','show','--all',unit,'--property='+','.join(keys)],text=True)
        return dict(line.split('=',1) for line in info.splitlines())
    def free(self,port):
        pass

os.umask(0o077)
old=System()
with tempfile.TemporaryDirectory(dir='/run',prefix='mily-e034-lab-') as temp:
    base=Path(temp)
    base.chmod(0o755)
    ROOT=base/'original'
    HERE=base/'new'
    SERVICE=base.name+'.service'
    UNIT=Path('/run/systemd/system')/SERVICE
    DROP=UNIT.parent/(SERVICE+'.d')/'30-mily-overview.conf'
    PREVIOUS=base/'previous'
    E041=base/'usage-release'
    core.DROP,core.SERVICE,core.UNIT=DROP,SERVICE,UNIT
    DROP.parent.mkdir(mode=0o755)
    DROP.parent.chmod(0o755)
    DROP.write_text(mount(PREVIOUS))
    DROP.chmod(0o644)
    for folder,value in [(ROOT,'original'),(PREVIOUS,'previous'),(E041,'usage-release'),(HERE,'candidate')]:
        for d in [folder,folder/'app']:
            d.mkdir()
            d.chmod(0o755)
        (folder/'app/page').write_text(value)
        (folder/'app/page').chmod(0o644)
    (base/'output').mkdir()
    os.chown(base/'output',65534,65534)
    def check_page(expected):
        for _ in range(50):
            page=base/'output/version'
            if page.is_file() and page.read_text()==expected:
                break
            time.sleep(.1)
        else:
            raise RuntimeError('Application mount mismatch')
        assert (ROOT/'app/page').read_text()=='original'
        pid=old.show(SERVICE,'MainPID')['MainPID']
        if expected=='candidate':
            mounts=Path('/proc',pid,'mountinfo').read_text().splitlines()
            assert any(m.split()[4]==str(ROOT/'app') and 'ro' in m.split()[5].split(',') for m in mounts)
    fail_candidate=False
    def platform(old,folder,*,fresh=False):
        new=folder==HERE
        check_page('candidate' if new else 'usage-release' if folder==E041 else 'previous')
        if new and fail_candidate:
            raise RuntimeError('Simulated readiness failure')
    def worker(old,action,**kw):
        return {'test':'absent','backupVerified':True,'changed':False}
    core.worker=lambda old:None
    retention=lambda old:None
    check_test=lambda old,expected=None:None
    old.preflight=lambda:None
    try:
        with UNIT.open('x') as f:
            f.write('[Service]\nType=exec\nUser=nobody\nGroup=nogroup\nProtectSystem=strict\nNoNewPrivileges=yes\n'
                    'MemoryHigh=512M\nMemoryMax=512M\nMemorySwapMax=512M\nTasksMax=256\nCPUQuota=100%\n'
                    'ReadWritePaths='+str(base/'output')+'\nExecStart=/bin/sh -ec "cat '+str(ROOT/'app/page')+
                    ' > '+str(base/'output/version')+' ; exec sleep 120"\n')
        UNIT.chmod(0o644)
        old.run('systemctl','daemon-reload')
        old.run('systemctl','start',SERVICE)
        check_page('previous')
        for action in ['apply','apply','rollback','rollback']:
            change(old,action)
            check_page('candidate' if action=='apply' else 'previous')
        old.run('systemctl','stop',SERVICE)
        select(HERE)
        change(old,'recover')
        check_page('previous')
        fail_candidate=True
        try:
            change(old,'apply')
        except RuntimeError as error:
            assert str(error)=='Simulated readiness failure'
        else:
            raise RuntimeError('Missing refusal')
        assert selection()==PREVIOUS
        check_page('previous')
        old.run('systemctl','stop',SERVICE)
        select(E041)
        old.run('systemctl','daemon-reload')
        old.run('systemctl','start',SERVICE)
        try:
            change(old,'apply')
        except RuntimeError as error:
            assert str(error)=='Simulated readiness failure'
        else:
            raise RuntimeError('Missing early return to E041')
        assert selection()==E041
        check_page('usage-release')
        fail_candidate=False
        change(old,'apply')
        check_page('candidate')
        change(old,'rollback')
        check_page('previous')
        print('PASS E041 failed activation returns to E041, E041 upgrade and E038 manual rollback')
        print('PASS temporary systemd read-only overlay, repeated apply/rollback and interrupted reload recovery')
    finally:
        subprocess.run(['systemctl','stop',SERVICE],timeout=25)
        DROP.unlink(missing_ok=True)
        if DROP.parent.exists():
            DROP.parent.rmdir()
        UNIT.unlink(missing_ok=True)
        old.run('systemctl','daemon-reload')
'''
sp.run(['colima','ssh','--profile','mily-os-p0','--','sudo','-n','/usr/bin/python3','-I','-B','-'],
       input=src+fixture,text=True,check=True,timeout=150)
