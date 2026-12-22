"""Attended maintenance for the confirmed v1.9.0 credential halt only."""
from pathlib import Path
import base64
import fcntl
import json
import os
import shlex
import sys

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from local import terminal,save,fixed_program
from review import require,read,sha
from compat import ORIGINAL,PATCHED,MAIN,checked,install_check
import credential_check
import activate
import setup

CHANGE="""import fcntl,os,stat,sys,tempfile,subprocess as sp,hashlib
from pathlib import Path
target=Path('/usr/lib/viteai-e049/main.mjs')
backup=Path('/var/backups/viteai-e049-main-1.9.0-1.mjs')
orig='@ORIGINAL@'
patch='@PATCHED@'
undo=@UNDO@
def check(ok):
    if not ok:sys.exit(78)
def digest(b):return hashlib.sha256(b).hexdigest()
def load(p):
    s=p.lstat()
    check(p.resolve()==p and stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and
          not (s.st_mode&0o022) and 0<s.st_size<32768)
    return p.read_bytes()
os.umask(0o077)
with open('/run/lock/viteai-e049.lock','a') as lock:
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    check(not os.path.lexists('/etc/viteai-e049/confirmed'))
    check(sp.run(['systemctl','is-enabled','viteai-e049.timer'],capture_output=True).stdout.strip()==b'disabled')
    for unit in ('viteai-e049.service','viteai-e049.timer'):
        check(sp.check_output(['systemctl','show','--value','-p','ActiveState',unit]).strip() in (b'inactive',b'failed'))
    check(all((Path('/var/lib/viteai-e049')/n).is_file() for n in ('run.json','bot.sqlite')))
    check(Path('/etc/viteai-e049/initialized').is_file())
    before=load(target)
    data=sys.stdin.buffer.read(32768)
    check(digest(data)==(orig if undo else patch) and digest(before) in (orig,patch))
    if not os.path.lexists(backup):
        check(not undo and digest(before)==orig)
        with backup.open('xb') as f:
            f.write(before)
            os.fsync(f.fileno())
    check(digest(load(backup))==orig)
    if data!=before:
        with tempfile.TemporaryDirectory(dir=target.parent) as d:
            p=Path(d)/'entry.mjs'
            with p.open('xb') as f:
                f.write(data)
                os.fchmod(f.fileno(),0o644)
                os.fsync(f.fileno())
            sp.run(['/usr/bin/node','--check',p],check=True,timeout=5)
            os.replace(p,target)
            fd=os.open(target.parent,os.O_DIRECTORY)
            os.fsync(fd)
            os.close(fd)
    check(load(target)==data)
print('verified')
"""


def replacement(undo):
    return fixed_program(CHANGE.replace('@ORIGINAL@',ORIGINAL).replace('@PATCHED@',PATCHED)
                         .replace('@UNDO@',str(undo)))


def public_test(probe):
    argv=shlex.split(credential_check.command())
    require(argv[-1]==credential_check.PROBE)
    argv[argv.index('MemoryMax=48M')]='MemoryMax=128M'
    return shlex.join(argv[:-5]+['/usr/bin/node','--input-type=module','-e',probe])


def main(undo):
    global phase
    old,new,probe,files=checked()
    kit=activate.verified()
    _,check,_=setup.payload()
    pre=install_check(check)
    print('vite-ai · 仅处理 v1.9.0 机器人，先停该定时器并保留队列。')
    print('回退入口并保持停用。' if undo else '用公开文件验证只读权限，备份并替换机器人 main.mjs。原包和账号不变。')
    confirm='UNDO E049 ACL' if undo else 'FIX E049 ACL'
    if input('确认请输入 '+confirm+' > ')!=confirm:return
    if not undo:
        phase='plan'
        last=json.loads(read(sorted(activate.PRIVATE.glob('confirmed-*.json'))[-1]))
        entry=activate.owner('read',last['issuedAt'])
        activate.probe(entry)
        grant=activate.envelope(entry)
        print('mily-os · 原有独立计划已读回，未重新签发。',flush=True)
    phase='source'
    with terminal('vite-ai',True) as call:
        hashes=''.join(v+'  '+k+'\n' for k,v in sorted(files.items()))
        call("set -eu\nsha256sum --strict --status -c - <<'FILES'\n"+hashes+"FILES\n")
        current=call('sha256sum '+MAIN).split()[0].decode()
        require(current in (ORIGINAL,PATCHED))
        raw=call('/usr/sbin/viteai-e049 status')
        if not undo:
            for name,value in [('grant.json',grant['grant']),('collector-token',grant['token'])]:
                require(call('sha256sum /etc/viteai-e049/'+name).split()[0].decode()==sha(value.encode()))
            report=json.loads(next(line for line in raw.splitlines() if line.startswith(b'{"status":')))
            require(report['sequence']==0 and report['windowEnd']==0 and
                    (report['status']=='credentials' and report['halt'] is True or
                     current==PATCHED and b'confirmed=no' in raw and report['status']=='ready'))
            phase='simulation'
            require(call(public_test(probe),timeout=25).strip()==b'verified')
            print('vite-ai · 公开文件已通过同账号、同权限的隔离读取测试。',flush=True)
        phase='stop'
        if b'confirmed=yes' in raw or b'UnitFileState=enabled' in raw:
            call('/usr/sbin/viteai-e049 stop',tty=True)
        call(pre)
        phase='restore' if undo else 'patch'
        require(call(replacement(undo),body=old if undo else new).strip()==b'verified')
        call(pre)
        save(activate.PRIVATE,'compat',dict(restore=undo,original=ORIGINAL,installed=ORIGINAL if undo else PATCHED))
        if undo:
            print('已恢复原始文件，机器人定时器保持关闭。')
            return
        print('vite-ai · 入口已备份并校验。无需 MySQL 密码。',flush=True)
        phase='enable'
        activate.enable(call,entry)
        phase='observe'
        print('请登录 mily-os，只读核对两个五分钟窗口。无需再次启用。',flush=True)
        with terminal('mily-os',True) as platform:activate.observe(call,platform,kit)


phase='initial'
if __name__=='__main__':
    try:
        os.umask(0o077)
        require(sys.stdin.isatty() and sys.stdout.isatty() and sys.argv[1:] in ([],['restore']))
        with (activate.PRIVATE/'registration.lock').open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            main(sys.argv[1:]==['restore'])
    except (Exception,KeyboardInterrupt) as exc:
        save(activate.PRIVATE,'repair-stage',dict(phase=phase,kind=type(exc).__name__))
        sys.exit('未确认完成，阶段 '+phase+'。保留原授权和队列。请勿重装。')
