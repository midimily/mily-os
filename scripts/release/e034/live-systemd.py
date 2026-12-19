"""Rehearse the signed no-journal branch with a temporary systemd unit and private loopback."""
import hashlib
import json
from pathlib import Path
import subprocess as sp
import sys

root = Path(__file__).resolve().parents[3]
folder = Path(sys.argv[1]).resolve()
sp.run(['bash',folder/'field.sh','verify'],check=True)
index = json.loads((folder/'release-index.json').read_bytes())
inputs = {}
for name in ('core.py','upgrade.py'):
    data = (folder/'E042'/name).read_bytes()
    assert hashlib.sha256(data).hexdigest()==index['tooling'][name]
    inputs[name] = data.decode()
data = (root/'artifacts/e025-direct/E025/deploy.py').read_bytes()
assert hashlib.sha256(data).hexdigest()=='658657687411a26bd078bbe03961bb98ae889c75ea8a0448325d6f132a4e7a8d'
inputs['deploy.py'] = data.decode()
# Only emulate the protocol in this unit. linux.py separately boots the actual signed programs.
inputs['fixture.py'] = r"""
import http.server, ssl, sys, subprocess
from pathlib import Path
base = Path(__file__).parent
web = len(sys.argv)==1
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_GET(self):
        assert web
        data=(base/'runtime/app'/('app.js' if self.path=='/app.js' else 'index.html')).read_bytes()
        self.send_response(200)
        self.end_headers()
        self.wfile.write(data)
    def do_POST(self):
        assert not web and self.path=='/verify' and not self.headers.get('Authorization')
        self.send_response(403)
        self.send_header('Cache-Control','no-store')
        self.end_headers()
        self.wfile.write(b'{"error":"identity_refused"}')
if web:
    child=subprocess.Popen([sys.executable,'-I','-B',__file__,'kernel'])
server=http.server.HTTPServer(('0.0.0.0',8447) if web else ('127.0.0.1',3011),Handler)
if web:
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(base/'cert.pem',base/'key.pem')
    server.socket=ctx.wrap_socket(server.socket,server_side=True)
server.serve_forever()
"""
inputs['verify.py'] = r"""
from pathlib import Path
import sys, os, time
base=Path(__file__).parent
sys.path.insert(0,str(base))
import deploy, upgrade as u
u.SERVICE=deploy.SERVICE=base.name+'.service'
u.ROOT=base/'runtime'
os.environ['CURL_CA_BUNDLE']=str(base/'cert.pem')
import socket
assert {name for _,name in socket.if_nameindex()}=={'lo'}
assert not Path('/proc/self/ns/net').samefile('/proc/1/ns/net')
state=u.launch_snapshot(deploy)
assert not u.launch_event(deploy,state,{'buildId':'fixture'})
assert u.live_owners(deploy,base/'prior',state)
u.identity_probe()
try:
    u.platform(deploy,base/'prior')
except RuntimeError as e:
    assert 'newly started' in str(e),str(e)
else:
    raise RuntimeError('Missing fresh-start refusal')
print('PASS fresh-start refusal and ownership check',flush=True)
age=time.monotonic()-int(state['ActiveEnterTimestampMonotonic'])/1e6
time.sleep(max(0,61-age))
u.platform(deploy,base/'prior')
assert state==u.launch_snapshot(deploy)
print('PASS live release evidence with no ready log, stable process and verified TLS',flush=True)
"""
runner = r"""
from pathlib import Path
import subprocess as sp, os, tempfile, time
assert os.getuid()==0 and Path('/run/systemd/system').is_dir()
def run(*cmd):
    return sp.run(cmd,check=True,timeout=100)
with tempfile.TemporaryDirectory(prefix='mily-e034r2-',dir='/run') as tmp:
    base = Path(tmp)
    base.chmod(0o755)
    for name,data in inputs.items():
        (base/name).write_text(data)
    for path in ['prior/app','runtime/bin','runtime/app']:
        (base/path).mkdir(parents=True)
    (base/'prior/index.json').write_text('{"buildId":"fixture"}')
    for name in ('app.js','index.html'):
        (base/'prior/app'/name).write_text('body '+name)
    for name in ('workerd','node'):
        (base/'runtime/bin'/name).symlink_to('/usr/bin/python3')
    sp.run(['openssl','req','-x509','-newkey','rsa:2048','-days','1','-nodes','-subj','/CN=mily.midimily.com',
            '-addext','subjectAltName=DNS:mily.midimily.com','-keyout',base/'key.pem','-out',base/'cert.pem'],
            check=True,stderr=sp.DEVNULL,timeout=15)
    os.chown(base/'key.pem',65534,65534)
    unit=Path('/run/systemd/system')/(base.name+'.service')
    with unit.open('x') as f:
        f.write(f'[Service]\nUser=nobody\nGroup=nogroup\nType=exec\nPrivateNetwork=yes\nNoNewPrivileges=yes\n'
                f'ProtectSystem=strict\nRuntimeMaxSec=130\nBindReadOnlyPaths={base}/prior/app:{base}/runtime/app\n'
                f'ExecStart=/usr/bin/python3 -I -B {base}/fixture.py\n')
    try:
        run('systemctl','daemon-reload')
        run('systemctl','start',unit.name)
        pid=sp.check_output(['systemctl','show','--value','-p','MainPID',unit.name],text=True).strip()
        assert pid.isdigit() and int(pid)>1
        time.sleep(2)
        run('nsenter','-t',pid,'-n','/usr/bin/python3','-I','-B',base/'verify.py')
    finally:
        sp.run(['systemctl','stop',unit.name],timeout=15)
        unit.unlink()
        run('systemctl','daemon-reload')
"""
sp.run(['colima','ssh','--profile','mily-os-p0','--','sudo','-n','/usr/bin/python3','-I','-B','-'],
       input='inputs='+repr(inputs)+'\n'+runner,text=True,check=True,timeout=155)
