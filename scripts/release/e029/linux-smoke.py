"""Run the signed scripts as installed in disposable Debian guests. No network, binds or private key."""
from pathlib import Path
import importlib.util
import io
import shlex
import subprocess
import sys
import tarfile
import secrets

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[2]
spec=importlib.util.spec_from_file_location('field',HERE/'field.py')
field=importlib.util.module_from_spec(spec)
spec.loader.exec_module(field)
folder=Path(sys.argv[1]).resolve()
docker=['docker','--host','unix://'+str(Path.home()/'.colima/mily-os-p0/docker.sock')]
images={'B':'mily-prebuilt-test:e024','A':'mily-kit-test:collector'}

A = """
mkdir -p /opt/viteai-product
bash upload < bundle
bash install
bash install
bash status
printf 'mi_%043d' 0 | bash receive
printf 'mi_%043d' 0 | bash receive
if printf 'mi_%043d' 1 | bash receive; then exit 1; fi
bash status
bash backup
cd "$dest"
runuser -u mily-collector -- agent/bin/node collector.mjs verify
echo '{"event":"collector_cycle","reportsAcknowledged":1,"acknowledged":true,"application":{"acknowledged":1,"queued":0,"dropped":0,"failures":0,"paused":0},"queued":0,"dropped":0,"failures":0,"paused":0,"validMetrics":5}' | runuser -u mily-collector -- agent/bin/node collector.mjs receipt
cd /tmp/smoke
tar xzf b-bundle
install -d -m 0700 -o mily-collector -g mily-collector /tmp/smoke/probe
cd probe
runuser -u mily-collector -- openssl req -x509 -newkey rsa:2048 -nodes -keyout key -out cert -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 2>/dev/null
runuser -u mily-collector -- "$dest/agent/bin/node" /tmp/smoke/loopback.mjs "$dest"
echo 'PASS: A package install, idempotent token handoff, mismatch refusal, status, backup and synthetic receipt'
"""

B = """
mkdir -p /opt/mily-os
mv e025 /opt/mily-os/e025
bash upload < bundle
useradd -r -U -M -s /usr/sbin/nologin mily-platform
install -d -m 0700 -o mily-platform -g mily-platform /srv/mily-platform-e025
mkdir -p /etc/mily-os/e025-tls/current
touch /etc/mily-os/e025-tls/current/tls-{cert,key}.pem
cd "$dest"
runuser -u mily-platform -- /opt/mily-os/e025/bin/node /tmp/smoke/fixture.mjs "$dest"
runuser -u mily-platform -- /usr/bin/python3 -I -B /tmp/smoke/test.py "$dest"
"""

fixture="""
import {mkdirSync,writeFileSync,symlinkSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const root=process.argv[2];
const {IdentityStore}=await import(root+'/p0/identity/store.mjs');
const {HostReceiver}=await import(root+'/p0/collector/receiver.mjs');
const {MonitoringStore}=await import(root+'/p0/identity/monitoring-store.mjs');
process.umask(0o077);
const inst='/srv/mily-platform-e025/instance/',release='/opt/mily-os/e025';
mkdirSync(inst); mkdirSync(inst+'state');
const identity=new IdentityStore(inst+'identity.sqlite');
identity.enroll({subjects:['operator','bob'],businesses:[{id:'vite-ai',environment:'test',name:'vite-ai'}],
grants:['operator','bob'].map(subject=>({subject,businessId:'vite-ai',environment:'test'}))}); identity.close();
new HostReceiver(inst+'receiver.sqlite').close();
new MonitoringStore(inst+'monitoring.sqlite').close();
for(const n of ['activity','manager']){const db=new DatabaseSync(inst+n+'.sqlite');db.exec('CREATE TABLE mutex(n INTEGER);INSERT INTO mutex VALUES(1)');db.close()}
const {profile,compatibility}=JSON.parse(readFileSync(release+'/app/release.json'));
for(const [k,v] of Object.entries({state:{profile,compatibility},config:{origin:'https://mily.midimily.com:8447',listenHost:'0.0.0.0',port:8447,kernelPort:3011,node:release+'/bin/node',workerd:release+'/bin/workerd'},current:{current:release+'/app',previous:null}}))
  writeFileSync(inst+k+'.json',JSON.stringify(v));
for(const k of ['alpha','revocation'])writeFileSync(inst+k+'-key.txt','fixture');
for(const k of ['cert','key'])symlinkSync('/etc/mily-os/e025-tls/current/tls-'+k+'.pem',inst+'tls-'+k+'.pem');
"""

suite="""
import importlib.util,sys,os,sqlite3,contextlib,json,subprocess
from pathlib import Path
os.umask(0o077)
spec=importlib.util.spec_from_file_location('worker',Path(sys.argv[1])/'instance.py')
w=importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)
m=w.load(w.RELEASE/'migrate.py')
base=w.BASE
src=base/'instance'
def call(action, n):
    return subprocess.check_output(['/usr/bin/python3','-I','-B',w.HOME/'instance.py',action,'%032x'%n,'operator'])
def step(action,n):
    return json.loads(call(action,n))
def reject(fn):
    try: fn()
    except (RuntimeError,subprocess.CalledProcessError,sqlite3.OperationalError):return
    raise AssertionError('unexpected success')
with m.stopped(src):
    reject(lambda: step('backup',1))
assert step('preview',2)['changes']==['register','grant','install','configure']
assert step('backup',3)['backupVerified']
assert step('enroll',4)['changed']
token=call('handoff',4)
assert len(token)==46
assert step('enroll',5)['alreadyEnrolled']
assert step('recover',4)['recovered']
assert step('recover',4)['changed']==False
assert step('enroll',6)['changed']
assert step('rotate',7)['changed']
reject(lambda: call('handoff',6))
assert token!=call('handoff',7)
with contextlib.closing(sqlite3.connect(src/'identity.sqlite')) as db:
    assert db.execute("SELECT subject FROM grants WHERE environment='production'").fetchall()==[('operator',)]
    db.execute("INSERT INTO audit(at,actor,action,scopes_json) VALUES(1,'fixture','after','[]')")
    db.commit()
reject(lambda:step('recover',7))
assert step('withdraw',8)['changed']
reject(lambda:step('recover',8))
reject(lambda: call('handoff',7))
with contextlib.closing(sqlite3.connect(src/'identity.sqlite')) as db:
    assert db.execute("SELECT count(*) FROM grants WHERE environment='test'").fetchone()==(2,)
    assert db.execute("SELECT count(*) FROM grants WHERE environment='production'").fetchone()==(0,)
    assert db.execute("SELECT count(*) FROM audit WHERE action='after'").fetchone()==(1,)
assert (src/'tls-key.pem').is_symlink()
print('PASS: B preview, lock contention, backup, atomic swap, recover, repeat, rotate, stale restore refusal, withdrawal')
"""

def run(role):
    item,archive=field.verified(role,folder)
    name='e029-smoke-'+secrets.token_hex(6)
    cmd=[*docker,'run','--name',name,'--rm','--pull=never','-i','--network','none','--platform','linux/amd64',
         '--user','0','--memory','1g','--entrypoint','/bin/bash',images[role],'-ec',
         'mkdir -p /tmp/smoke; cd /tmp/smoke; tar xf -; bash -e suite']
    p=subprocess.Popen(cmd,stdin=subprocess.PIPE)
    try:
        with tarfile.open(mode='w|',fileobj=p.stdin) as tar:
            def add(name,text):
                b=text.encode()
                info=tarfile.TarInfo(name)
                info.size=len(b)
                tar.addfile(info,io.BytesIO(b))
            tar.add(archive,arcname='bundle')
            for action in (['install','status','receive','backup','upload'] if role=='A' else ['upload']):
                script,_=field.remote(role,action,[],folder)
                add(action,script)
            dest='/opt/mily-e029-'+role.lower()+'-'+item['sha256'][:16]
            add('suite','set -eo pipefail\ndest='+shlex.quote(dest)+'\n'+(A if role=='A' else B))
            if role=='A':
                tar.add(field.verified('B',folder)[1],arcname='b-bundle')
                tar.add(HERE/'loopback.mjs',arcname='loopback.mjs')
                for mod in ['monitoring.mjs','policy.mjs']:
                    tar.add(ROOT/'p0/identity'/mod,arcname='readback/'+mod)
            if role=='B':
                for file in ['bin/node','app/release.json','migrate.py']:
                    tar.add(ROOT/'artifacts/e025-direct/E025'/file,arcname='e025/'+file)
                add('test.py',suite)
                add('fixture.mjs',fixture)
        p.stdin.close()
        if p.wait(timeout=240):
            sys.exit('Smoke failed for '+role)
    finally:
        if p.poll() is None:
            subprocess.run([*docker,'rm','-f',name],stdout=subprocess.DEVNULL)
            p.wait()

for role in sys.argv[2:] or ['B','A']:
    run(role)
