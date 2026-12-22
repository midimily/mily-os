"""Isolate the systemd credential layout with a public test file, never a real secret."""
import json
import os
from pathlib import Path
import shlex
import sys

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from local import terminal,save
from review import ROOT,require,verify

PROBE="""import os,stat,json
from pathlib import Path
p=Path(os.environ['CREDENTIALS_DIRECTORY'])/'probe'
s=p.lstat()
print(json.dumps(dict(regular=stat.S_ISREG(s.st_mode),single=s.st_nlink==1,
    canonical=p.resolve()==p,root=s.st_uid==0,owned=s.st_uid==os.getuid(),
    mode=stat.S_IMODE(s.st_mode),readable=os.access(p,os.R_OK),
    acl='system.posix_acl_access' in os.listxattr(p),readonly=bool(os.statvfs(p).f_flag&os.ST_RDONLY))))
"""


def command():
    return shlex.join(['/usr/bin/systemd-run','--quiet','--pipe','--wait','--collect',
        '--unit=viteai-e049-layout-check','--uid=viteai-e049','--gid=viteai-e049',
        '-p','LoadCredential=probe:/etc/debian_version','-p','RuntimeMaxSec=10',
        '-p','Nice=15','-p','MemoryMax=48M','-p','CPUQuota=20%',
        '-p','ProtectSystem=strict','-p','ProtectHome=true','-p','PrivateNetwork=true',
        '-p','InaccessiblePaths=/etc/viteai-e049 /var/lib/viteai-e049',
        '-p','NoNewPrivileges=true','-p','CapabilityBoundingSet=',
        '/usr/bin/python3','-I','-B','-c',PROBE])


def project(raw):
    r=json.loads(raw)
    flags={'regular','single','canonical','root','owned','readable','acl','readonly'}
    require(set(r)==flags|{'mode'} and all(type(r[k]) is bool for k in flags))
    require(type(r['mode']) is int and 0<=r['mode']<=0o7777)
    r['passesSenderFileChecks']=all(r[k] for k in ('regular','single','canonical','owned','readable')) and not (r['mode']&0o077)
    r['mode']=format(r['mode'],'04o')
    return r


def main():
    os.umask(0o077)
    require(len(sys.argv)==1 and sys.stdin.isatty() and sys.stdout.isatty())
    verify()
    print('vite-ai · 用公开系统版本文件模拟定时服务加载。仅返回文件属性。')
    print('不读取真实凭据，不查数据库，不修改定时器或授权。只需 SSH 密码。',flush=True)
    with terminal('vite-ai') as call:
        result=project(call(command(),timeout=25))
    save(ROOT/'.local/e049','layout',result)
    print('vite-ai · 定时服务模拟核对',json.dumps(result))


if __name__=='__main__':
    try:main()
    except (Exception,KeyboardInterrupt) as exc:
        sys.exit('定时服务文件属性未确认。未修改原服务。'+type(exc).__name__)
