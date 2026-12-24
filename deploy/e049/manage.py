"""Scoped native operator. No secrets in CLI arguments, environment, receipts or stdout."""
from pathlib import Path
import json
import getpass
import fcntl
import os
import re
import stat
import sys
import tempfile
import subprocess as sp
import warnings

ROOT=Path(__file__).resolve().parent
SECRET=Path('/etc/mily-os/analysis/openai')
OUT=Path('/run/mily-ai-cycle/latest.json')
UNIT='mily-ai-cycle'
SYSTEM=Path('/etc/systemd/system')
def check(ok):
    if not ok:
        raise ValueError('prerequisite')
def safe(path,dir=False):
    s=path.lstat()
    check(path.resolve()==path and s.st_uid==0 and not s.st_mode&0o022 and
          (stat.S_ISDIR(s.st_mode) if dir else stat.S_ISREG(s.st_mode) and s.st_nlink==1))
def put(path,content,mode):
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        tmp=Path(f.name)
        try:
            os.fchmod(f.fileno(),mode)
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
            os.replace(tmp,path)
        finally:
            tmp.unlink(missing_ok=True)
def ctl(*args):
    sp.run(['systemctl',*args],check=True,timeout=60)
def unit_check(name,installed):
    report=sp.run(['systemctl','show',name,'-p','LoadState','-p','FragmentPath','-p','DropInPaths'],
                  capture_output=True,timeout=10,text=True)
    props=dict(line.split('=',1) for line in report.stdout.splitlines() if '=' in line)
    check(not props['DropInPaths'])
    if installed:
        check(report.returncode==0 and props['LoadState']=='loaded' and props['FragmentPath']==str(SYSTEM/name))
    else:
        check(props['LoadState']=='not-found' and not props['FragmentPath'])
def active():
    return sp.run(['systemctl','is-active','--quiet',UNIT+'.timer'],timeout=10).returncode==0
def summary():
    result={'timer':active(),'state':'unconfirmed','scope':'vite-ai/production'}
    try:
        if not OUT.is_symlink() and OUT.is_file() and OUT.stat().st_size<=2048:
            data=json.loads(OUT.read_bytes())
            if data['state'] in ('ranked','pending','key','invalid','limit') and type(data['at']) is int:
                result.update(state=data['state'],observedAt=data['at'])
    except (KeyError,ValueError,OSError,TypeError):
        pass
    print(json.dumps(result))
def main(action):
    check(os.getuid()==0 and re.fullmatch('(?:e049|e050|e051|e052)-[a-f0-9]{24}',ROOT.name))
    safe(SYSTEM,True)
    if action=='ai-status':
        return summary()
    check(action in ('ai-enable','ai-stop'))
    # An E050 UI rollout retains the pinned, byte-identical E049 analysis service.
    worker=ROOT.parent/'e049-8991974bfd505950d7657794' if ROOT.name.startswith(('e050-','e051-','e052-')) else ROOT
    if worker!=ROOT:
        safe(worker,True)
        safe(worker/'cycle.mjs')
        check((worker/'cycle.mjs').read_bytes()==(ROOT/'cycle.mjs').read_bytes())
    units={}
    for suffix in ('.service','.timer'):
        name=UNIT+suffix
        data=(ROOT/name).read_text().replace('RELEASE_ID',worker.name).encode()
        dest=SYSTEM/name
        if os.path.lexists(dest):
            safe(dest)
            check(dest.read_bytes()==data)
        unit_check(name,dest.exists())
        units[dest]=data
    if action=='ai-stop':
        check(all(path.is_file() for path in units))
        ctl('disable','--now',UNIT+'.timer')
        # Do not interrupt a charge already in flight.
        for _ in range(50):
            if sp.check_output(['systemctl','show',UNIT+'.service','-p','ActiveState','--value']).strip() in (b'inactive',b'failed'):
                break
            import time
            time.sleep(1)
        else:
            raise ValueError('running')
        if os.path.lexists(SECRET):
            safe(SECRET)
            SECRET.unlink()
        OUT.unlink(missing_ok=True)
        return summary()
    check(sys.stdin.isatty() and sys.stdout.isatty() and Path('/usr/bin/systemd-creds').is_file())
    status=sp.check_output(['/usr/bin/python3','-I','-B',ROOT/'upgrade.py','status'],timeout=90)
    rows=[json.loads(line) for line in status.splitlines() if line.startswith(b'{')]
    check(any(x.get('activeRelease')==ROOT.name and x['pageDigestVerified'] for x in rows))
    check(any(x.get('pilot',{}).get('production')=='configured' and x['pilot']['generation']>=2 and
              x['pilot']['lastReceivedMs']>=x['pilot']['committedAt'] for x in rows))
    sp.run(['/usr/bin/python3','-I','-B',ROOT/'upgrade.py','usage-status'],check=True,stdout=sp.DEVNULL,timeout=60)
    safe(SECRET.parent.parent,True)
    SECRET.parent.mkdir(mode=0o700,exist_ok=True)
    safe(SECRET.parent,True)
    check(SECRET.parent.stat().st_mode&0o077==0)
    if os.path.lexists(SECRET):
        safe(SECRET)
        check(SECRET.stat().st_mode&0o077==0)
    print('仅限 vite-ai/production。每 5 分钟发送匿名问题代码，模型 gpt-5.4-nano-2026-03-17。')
    print('每百万输入 $0.20、输出 $1.25，UTC 自然月预警 $6、硬上限 $10。请先核实 API 项目适用标准价，无附加费。')
    print('密钥由 mily-os 使用本机密钥加密保管。确认上述范围和费率后输入 ENABLE，直接回车取消。')
    check(input('> ')=='ENABLE')
    warnings.simplefilter('error',getpass.GetPassWarning)
    secret=getpass.getpass('OpenAI API key（隐藏输入） ')
    check(re.fullmatch('sk-[a-zA-Z0-9_-]{20,512}',secret))
    for dest,data in units.items():
        if not dest.exists():
            put(dest,data,0o644)
    ctl('daemon-reload')
    for path in units:
        unit_check(path.name,True)
    encrypted=sp.check_output(['/usr/bin/systemd-creds','encrypt','--with-key=host','--name=openai','-','-'],
                              input=secret.encode(),timeout=20,stderr=sp.DEVNULL)
    check(0<len(encrypted)<8192 and secret.encode() not in encrypted)
    del secret
    put(SECRET,encrypted,0o600)
    ctl('enable','--now',UNIT+'.timer')
    check(active())
    # First run uses the same five-minute id as the calendar trigger.
    ctl('start',UNIT+'.service')
    summary()
if __name__=='__main__':
    os.umask(0o077)
    try:
        with open('/run/lock/mily-ai-cycle.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            main(sys.argv[1])
    except (Exception,KeyboardInterrupt):
        sys.exit('mily-os 分析状态未确认，请核对 ai-status。请勿重复提交密钥。')
