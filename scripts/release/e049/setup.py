"""Interactive vite-ai setup for the pinned v1.9.0 sender only. Leaves its timer disabled."""
import hashlib
import os
from pathlib import Path
import sys
import time
import subprocess as sp

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from local import terminal, fixed_program, save
from review import verify, require, read, BASE, ROOT, NAME, DEB, PINS, members, sha, runpy

PRE=r"""set -eu
. /etc/os-release
test "$ID" = debian
test "$VERSION_ID" = 13
test "$(dpkg --print-architecture)" = amd64
test -d /etc/viteai-product
systemctl is-active --quiet viteai-e039.timer
systemctl is-active --quiet viteai-product.service
/usr/bin/node -p process.versions.node | grep -Eq '^22\.(2[2-9]|[3-9][0-9])\.'
/usr/bin/mysql --no-defaults --version | grep -Eq 'Ver 8\.'
test ! -e /etc/viteai-e049/confirmed
! systemctl is-active --quiet viteai-e049.timer || exit 78
! systemctl is-active --quiet viteai-e049.service || exit 78
"""
def payload():
    verify()
    p=BASE/NAME
    deb=read(p/DEB)
    require(sha(deb)==PINS[DEB])
    parts=runpy.run_path(str(ROOT/'scripts/release/e039/read-deb.py'))['parts'](deb)
    data=members(parts['data.tar.gz'])
    checks=''.join(sha(v)+'  '+n[1:]+'\n' for n,v in sorted(data.items()))
    check=PRE+"""test "$(dpkg-query -W -f='${Version}' viteai-e049)" = 1.9.0-1
test "$(systemctl is-enabled viteai-e049.timer || :)" = disabled
sha256sum --strict --status -c - <<'FILES'
"""+checks+"FILES\n"
    source=(HERE/'source_check.py').read_text().split("if __name__=='__main__':")[0]
    db=(HERE/'db_setup.py').read_text()
    require(sha(source.encode())=='ddb528423ce8138f5c1a83c7a31850de26c21c7f5a1652d1e462172fe0d2d144' and sha(db.encode())=='13097543c236f69c75570735ae8b496f07d39dd1ea637b5ddb9a9898ee8857fd')
    for field,name in [('INDEX_DDL','index.sql'),('COLUMN_GRANTS','grants.sql')]:
        raw=read(p/name)
        require(sha(raw) in read(p/'SHA256SUMS').decode())
        source+='\n'+field+'='+repr(raw.decode())+'\n'
    compile(source+db,'setup','exec')
    return deb,check,fixed_program(source+db)


def main():
    os.umask(0o077)
    require(len(sys.argv)==1 and sys.stdin.isatty() and sys.stdout.isatty())
    deb,check,command=payload()
    print('已验证 vite-ai v1.9.0 双签名和 E049 协议。')
    print('本次安装关闭状态的机器人采集器，在线添加缺失的时间索引并创建单连接只读账号。')
    print('建索引会增加短时磁盘负载。不改公众号，不重启主服务，不发送通知。')
    if input('确认现在执行，输入 SETUP E049 > ')!='SETUP E049':return
    global phase
    phase='ssh'
    with terminal('vite-ai') as call:
        phase='host'
        state=call(PRE+'if test -e /usr/lib/viteai-e049; then echo installed; else echo new; fi').strip()
        require(state in (b'installed',b'new'))
        if state==b'new':
            print('安装签名包，默认关闭。',flush=True)
            call(PRE+"""umask 077
t=$(mktemp -d)
trap 'unlink "$t/e049.deb"; rmdir "$t"' EXIT
cat > "$t/e049.deb"
echo '"""+PINS[DEB]+"""  '"$t/e049.deb" | sha256sum --strict -c -
dpkg -i "$t/e049.deb"
""",body=deb)
        phase='files'
        call(check)
        print('已逐文件核验安装内容。开始检查数据库。',flush=True)
        phase='database'
        call(command,tty=True,timeout=520)
        call(check)
    result=dict(at=int(time.time()*1000),role='vite-ai',sender='1.9.0',deb=PINS[DEB],
                installed=True,index=True,leastPrivilege=True,singleConnection=True,explain=True,
                wechatActive=True,enabled=False,reported=False)
    save(ROOT/'.local/e049','prepared',result)
    print('vite-ai 准备完成，等待独立登记。请勿重装。')


phase='start'
if __name__=='__main__':
    try:main()
    except (Exception,KeyboardInterrupt) as e:
        code=e.returncode if isinstance(e,sp.CalledProcessError) else None
        save(ROOT/'.local/e049','setup-stage',dict(stage=phase,code=code,kind=type(e).__name__))
        sys.exit('准备未完成，保留现场。'+phase+' '+str(code))
