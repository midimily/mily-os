"""Short-lived operator-only SSH connection to one of the two pinned services."""
from contextlib import contextmanager
from pathlib import Path
import os
import shlex
import subprocess as sp
import tempfile
import base64
import zlib

TARGETS={'vite-ai':'119.29.100.138','mily-os':'64.176.43.239'}


@contextmanager
def terminal(system,watch=False):
    with tempfile.TemporaryDirectory(prefix='e049-',dir='/tmp') as d:
        target='root@'+TARGETS[system]
        args=['/usr/bin/ssh','-F','/dev/null','-oStrictHostKeyChecking=yes','-oForwardAgent=no',
              '-oForwardX11=no','-oClearAllForwardings=yes','-oNumberOfPasswordPrompts=1',
              '-oConnectTimeout=12','-oServerAliveInterval=15','-oServerAliveCountMax=3',
              '-S',d+'/ctl']
        print(system+' · 请输入服务器 SSH 密码。',flush=True)
        sp.run(args+['-MNf','-oControlPersist=1200' if watch else '-oControlPersist=180',target],check=True,timeout=100)
        try:
            def call(cmd,*,tty=False,body=None,timeout=180):
                return sp.check_output(args+['-oBatchMode=yes','-tt' if tty else '-T',target,cmd],
                                       input=body,timeout=timeout) if not tty else sp.run(
                                       args+['-oBatchMode=yes','-tt',target,cmd],check=True,timeout=timeout).returncode
            yield call
        finally:
            sp.run(args+['-O','exit',target],stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=5)


def fixed_program(text):
    source=base64.b64encode(zlib.compress(text.encode())).decode()
    return shlex.join(['/usr/bin/nice','-n','15','/usr/bin/ionice','-c','3','/usr/bin/python3','-I','-B',
                       '-c',"import base64,zlib;exec(zlib.decompress(base64.b64decode('"+source+"')))"])


def save(folder,prefix,result):
    import time,json
    folder.mkdir(mode=0o700,exist_ok=True)
    if folder.resolve()!=folder or folder.stat().st_uid!=os.getuid() or folder.stat().st_mode&0o022:
        raise ValueError()
    with (folder/(prefix+'-'+str(int(time.time()*1000))+'.json')).open('x') as fp:
        json.dump(result,fp)
