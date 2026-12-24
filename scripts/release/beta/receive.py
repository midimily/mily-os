"""One human-approved initial scope. Run as the isolated service user, never as root."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def receive(req, node, app, state, memory):
    if os.getuid()==0 or json.loads((app/'app/release.json').read_text())['buildId']!=req['buildId']:
        sys.exit('Wrong user or build')
    os.umask(0o077)
    maint = app/'maintenance'
    product = req['product']
    scope = [product['businessId'],product['environment']]
    if (not re.fullmatch('[a-z][a-z0-9_-]{0,63}',scope[0]) or scope[1] not in ('test','staging')
            or product['subject']!='developer' or product.get('reviewer','reviewer')!='reviewer'):
        sys.exit('Wrong scope')
    # The shared initial account set is for one product only. Do not silently
    # grant the same readers access to an unrelated product.
    dest = state/'operator/first-product'
    def op(action,*args):
        proc = subprocess.run([node,maint/'scripts/beta/operator.mjs',action,state/'data/instance',*args],
                              cwd=state/'operator',stdout=subprocess.PIPE,check=True,timeout=30)
        print(json.dumps(json.loads(proc.stdout)),flush=True)
    with tempfile.TemporaryDirectory(dir=memory) as tmp:
        temp = Path(tmp)
        def write(name,data):
            path = temp/name
            with path.open('x') as stream:
                stream.write(data if isinstance(data,str) else json.dumps(data))
            return path
        registration = write('product.json',product)
        if req.get('policy'):
            policy = write('policy.json',req['policy'])
            manifest = write('manifest.json',req['manifest'])
            for name,body in req['samples']:
                if not re.fullmatch(r'[a-z][a-z0-9_-]{0,63}\.sample\.json',name):
                    sys.exit('Invalid fixture name')
                write(name,body)
            owner = write('owner.pem',req['key'])
        dest.mkdir(mode=0o700)
        (dest/'request-id').write_text(req['summary']['sha256'])
        op('register',registration)
        op('console-grant',*scope,'manager')
        if req.get('policy'):
            op('preview',policy,manifest,maint/'candidate')
            op('prepare',policy,manifest,owner,dest/'business-key',maint/'candidate')
            owner.unlink()
        if req.get('host'):
            op('host',write('host.json',req['host']),dest/'host-key')
        op('status',*scope)


if __name__=='__main__':
    import pwd
    if pwd.getpwuid(os.getuid()).pw_name!='mily-beta':
        sys.exit('Expected mily-beta')
    if subprocess.check_output(['/usr/bin/stat','-f','-c','%T','/dev/shm']).strip()!=b'tmpfs':
        sys.exit('No temporary memory filesystem')
    receive(json.loads(sys.stdin.buffer.read(4*1024*1024)),Path('/opt/mily-os/e025/bin/node'),
            Path('/opt/mily-os/beta-invite'),Path('/srv/mily-beta'),Path('/dev/shm'))
