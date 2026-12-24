"""Send a first installation only through the existing, manually authenticated socket."""
from pathlib import Path
import hashlib
import json
import os
import shlex
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
HOME = ROOT/'.local/beta-invite'


def connection():
    folder = ROOT/'.local/e025-ssh'
    control = folder/'beta-session'
    if not control.is_socket() or control.resolve()!=control or control.stat().st_uid!=os.getuid() or control.stat().st_mode&0o077:
        sys.exit('Open Connect-mily-os.command first.')
    address = subprocess.check_output(['python3','-I','-B',ROOT/'scripts/release/e025/target.py',folder/'target']).decode().split()[0]
    return ['ssh','-F','/dev/null','-S',control,'-o','BatchMode=yes','-o','ProxyCommand=false',
            '-o','ClearAllForwardings=yes','-T','root@'+address]


if __name__=='__main__':
    if sys.argv[1:]!=['--first-install']:
        sys.exit('Expected --first-install')
    def read(name):
        return (HOME/name).read_bytes()
    blob = read('bundle.tgz')
    if hashlib.sha256(blob).hexdigest()!=json.loads(read('release.json'))['sha256']:
        sys.exit('Archive changed')
    data = read('public.der')+read('bundle.sig')+len(blob).to_bytes(4,'big')+blob+read('enroll.json')
    command = 'python3 -I -B -c '+shlex.quote((HERE/'install.py').read_text())
    subprocess.run([*connection(),command],input=data,check=True,timeout=210)
