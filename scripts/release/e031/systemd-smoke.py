"""Exercise the package under temporary systemd units in the project VM, without external traffic."""
from pathlib import Path
import subprocess as sp
import sys
import tarfile

kit=Path(sys.argv[1]).resolve()
src={}
for role in ('A','B'):
    with tarfile.open(kit/('E031-'+role+'.tar.gz')) as tar:
        for entry in tar:
            if entry.isfile() and entry.name.endswith(('.service','.timer','manage.sh','rotate.py')):
                src[entry.name.split('/')[-1]]=tar.extractfile(entry).read().decode()
src['test.py']=Path(__file__).with_name('test_rotation.py').read_text()
script=r'''
from pathlib import Path
import os,subprocess as sp,tempfile,shutil
units=Path('/run/systemd/system')
def system(*args,**kw):
    return sp.run(['systemctl',*args],check=True,timeout=40,**kw)
with tempfile.TemporaryDirectory(dir='/run',prefix='mily-lab-') as tmp:
    d=Path(tmp)
    d.chmod(0o755)
    prefix=d.name
    names=[prefix+s for s in ('-passive.service','-rotate.timer','-rotate.service','-platform.service')]
    agent,timer,rotation,platform=names
    def rewrite(s):
        return (s.replace('mily-e031-passive.service',agent).replace('mily-e031-rotate.service',rotation)
            .replace('mily-e031-rotate.timer',timer).replace('mily-platform-e025.service',platform)
            .replace('units=/etc/systemd/system','units=/run/systemd/system')
            .replace('systemctl enable --now','systemctl --runtime enable --now')
            .replace('systemctl disable --now','systemctl --runtime disable --now')
            .replace('/srv/mily-platform-e025',tmp+'/store').replace('/srv/mily-collector-e029/private/current',tmp)
            .replace('/run/mily-e029-a.lock',tmp+'/a.lock').replace('/run/mily-platform-e025.lock',tmp+'/b.lock')
            .replace('/run/mily-e031-management.lock',tmp+'/m.lock')
            .replace('/opt/mily-e031-[ab]-[0-9a-f]{16}',tmp+'/[AB]')
            .replace('mily-platform','nobody').replace('mily-collector','nobody')
            .replace('--regid=nobody','--regid=nogroup').replace('$(id -gn "$user") == "$user"','$(id -gn "$user") == nogroup'))
    for role in ('A','B'):
        root=d/role
        root.mkdir()
        (root/'role').write_text(role)
        for k,v in src.items():
            (root/rewrite(k)).write_text(rewrite(v))
    (d/'A/launch.sh').write_text("""set -eu
test "$(id -u)" = 65534
if [[ $1 == check ]]; then exit 0; fi
g=/sys/fs/cgroup/system.slice/"""+agent+"""
test "$(cat "$g/memory.max")" = 134217728
test "$(cat "$g/memory.swap.max")" = 0
test "$(cat "$g/pids.max")" = 32
awk '$1/$2<=0.1 {ok=1}END{exit !ok}' "$g/cpu.max"
touch ../data/ok
exec sleep 180
""")
    for p in [d/'data',d/'store',d/'store/instance']:
        p.mkdir(mode=0o700)
        os.chown(p,65534,65534)
    (d/'B/test.py').write_text(src['test.py'].replace("Path(__file__).resolve().parents[3]/'deploy/e031/rotate.py'","Path(__file__).with_name('rotate.py')"))
    sp.run(['runuser','-u','nobody','--','python3','-I','-B','test.py'],cwd=d/'B',check=True)
    sp.run(['runuser','-u','nobody','--','python3','-B','-c',"""
import test,os
os.umask(0o077)
t=test.Retention()
t.setUp()
t.db.close()
import shutil
shutil.copyfile(t.file,'../store/instance/receiver.sqlite')
t.doCleanups()
"""],cwd=d/'B',check=True)
    drop=units/(platform+'.d')
    # Only a transient dummy platform and inert collector are used. No host keys, accounts or network.
    drop.mkdir()
    (d/'empty').mkdir()
    (drop/'30-mily-overview.conf').write_text('[Service]\nBindReadOnlyPaths='+tmp+'/empty\n')
    (units/platform).write_text('[Service]\nExecStart=/usr/bin/sleep 180\n')
    p=d/'B/manage.sh'
    p.write_text(p.read_text().replace('/opt/mily-os/e030b-c353755f8a5c36386535eb9a/app:/opt/mily-os/e025/app',tmp+'/empty'))
    def manage(role,action):
        sp.run(['bash','manage.sh',action,role],cwd=d/role,check=True,timeout=45)
    try:
        system('daemon-reload')
        system('start',platform)
        for role in ('B','A'):
            manage(role,'check')
            manage(role,'enable')
            if role=='B':
                manage(role,'ready')
                assert len(list((d/'store/e031-vite-ai-production').glob('*.gz')))==2
            else:
                assert (d/'data/ok').exists()
                assert sp.run(['flock','--nonblock','-E','75',str(d/'a.lock'),'true']).returncode==75
            manage(role,'status')
        for role in ('A','B'):
            manage(role,'disable')
        sp.run(['flock','--nonblock',str(d/'a.lock'),'true'],check=True)
        print('PASS Linux systemd enable, ownership, limits, lock, rolling backup, status and disable')
    except Exception:
        for unit in names[:3]:
            sp.run(['journalctl','--no-pager','-u',unit,'-n','8'])
        raise
    finally:
        sp.run(['systemctl','--runtime','disable',agent,timer])
        sp.run(['systemctl','stop',*names])
        for unit in names:
            (units/unit).unlink(missing_ok=True)
        shutil.rmtree(drop)
        system('daemon-reload')
'''
sp.run(['colima','ssh','--profile','mily-os-p0','--','sudo','-n','/usr/bin/python3','-I','-B','-'],
       input='src='+repr(src)+'\n'+script,text=True,check=True,timeout=180)
