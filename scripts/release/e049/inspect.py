"""No local command accepts a hostname, a database statement or a password."""
import json
import os
from pathlib import Path
import shlex
import subprocess as sp
import sys
import time
import runpy
import hashlib

HERE=Path(__file__).resolve().parent
review=runpy.run_path(str(HERE/'review.py'))
require=review['require']


def project(data):
    r=json.loads(data)
    flags={'columns','innodb','leastPrivilege','primary','installed','cnf','enabled','wechatActive'}
    require(set(r)==flags|{'at','state','index','account'})
    require(all(r[f] is None or type(r[f]) is bool for f in flags))
    require(r['state'] in ['checked','unknown','pressure','unconfirmed'] and type(r['at']) is int and
            abs(time.time()*1000-r['at'])<90000 and r['index'] in ['unknown','ready','missing','review'] and
            r['account'] in ['unknown','ready','missing','review'])
    return r


def main():
    os.umask(0o077)
    require(len(sys.argv)==1 and sys.stdin.isatty() and sys.stdout.isatty())
    review['verify']()
    code=(HERE/'source_check.py').read_bytes()
    require(hashlib.sha256(code).hexdigest()=='55bce288264bd207468376e5a77709d884cf1981e899e7e64a7fcac082c3ad78')
    print('vite-ai · 只核对安装状态、定时器、索引和账号权限。不读取业务记录，不建表、不授权。')
    print('第一次是 vite-ai 服务器 SSH 密码。出现 MySQL 提示后，第二次输入该服务器 MySQL root 管理密码。')
    print('若不知道数据库密码请按 Ctrl+C 退出。不输入网页登录密码或 API Key。',flush=True)
    args=['/usr/bin/ssh','-tt','-F','/dev/null','-oStrictHostKeyChecking=yes','-oForwardAgent=no',
          '-oClearAllForwardings=yes','-oControlPath=none','-oConnectTimeout=12','-oNumberOfPasswordPrompts=1',
          'root@119.29.100.138',shlex.join(['/usr/bin/nice','-n','15','/usr/bin/ionice','-c','3',
                                        '/usr/bin/python3','-I','-B','-c',code.decode()])]
    with sp.Popen(args,stdout=sp.PIPE) as proc:
        data=b''
        while len(data)<8192:
            b=proc.stdout.read(1)
            if not b:break
            data+=b
            if data.endswith(b'Enter password:'):
                print('MySQL root 管理密码（隐藏输入，85 秒内） > ',end='',flush=True)
        require(len(data)<8192 and proc.wait(timeout=8)==0)
    result=project(data.rsplit(b'E049_META ',1)[1])
    output=review['ROOT']/'.local/e049'
    output.mkdir(exist_ok=True,mode=0o700)
    require(output.resolve()==output)
    with (output/('source-'+str(result['at'])+'.json')).open('x') as fp:
        json.dump(result,fp)
    print('\n'+json.dumps(result))
    print('只读核对结束。未安装、未修改数据库、未启用。')


if __name__=='__main__':
    try:main()
    except (Exception,KeyboardInterrupt):sys.exit('未确认数据库状态。未变更配置。')
