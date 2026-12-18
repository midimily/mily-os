"""Exercise the actual application selection code on a throwaway unit in the dedicated VM."""
from pathlib import Path
import subprocess as sp

root=Path(__file__).resolve().parents[3]
src=(root/'deploy/e030b/upgrade.py').read_text().split("if __name__==")[0]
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
with tempfile.TemporaryDirectory(dir='/run',prefix='mily-overview-lab-') as temp:
    base=Path(temp)
    base.chmod(0o755)
    ROOT=base/'original'
    HERE=base/'new'
    SERVICE=base.name+'.service'
    UNIT=Path('/run/systemd/system')/SERVICE
    DROP=UNIT.parent/(SERVICE+'.d')/'30-mily-overview.conf'
    for folder,value in [(ROOT,'original'),(HERE,'candidate')]:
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
    def platform(old,idx,new):
        check_page('candidate' if new else 'original')
        if new and fail_candidate:
            raise RuntimeError('Simulated readiness failure')
    def worker(old,backup=False):
        pass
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
        check_page('original')
        for action in ['apply','apply','rollback','rollback']:
            change(old,{}, {}, action)
            check_page('candidate' if action=='apply' else 'original')
        old.run('systemctl','stop',SERVICE)
        select_release(True)
        change(old,{}, {},'recover')
        check_page('original')
        fail_candidate=True
        try:
            change(old,{}, {},'apply')
        except RuntimeError as error:
            assert str(error)=='Simulated readiness failure'
        else:
            raise RuntimeError('Missing refusal')
        assert not selection()
        check_page('original')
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
