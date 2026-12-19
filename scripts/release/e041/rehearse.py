"""Disposable Debian guest with no host mounts, no external network and no real credentials."""
import importlib.util
import io
from pathlib import Path
import subprocess as sp
import tarfile

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('field',HERE/'field.py')
field = importlib.util.module_from_spec(spec)
spec.loader.exec_module(field)

# The systemd CLI shim only replaces the unit manager inside the ephemeral guest.
# The signed app, account transition, sqlite, subprocess pipes, terminal and masking are real.
SERVICE = b"""#!/bin/sh
set -eu
if test "$1" = show; then
  printf 'ActiveState=active\nInvocationID=0123456789abcdef0123456789abcdef\nNRestarts=0\n'
else
  test "$1" = is-active || test "$1" = list-units
fi
"""
SYSTEMD = b"""#!/bin/sh
set -eu
while test "$1" != /opt/mily-e041a/bin/node; do shift; done
exec runuser -u mily-analysis -- env INVOCATION_ID=0123456789abcdef0123456789abcdef NODE_OPTIONS=--import=/tmp/offline.mjs "$@"
"""
REPLY = b"""
import assert from 'node:assert/strict';
globalThis.fetch=async(url,options)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  const body=JSON.parse(options.body);
  assert.equal(body.service_tier,'default');
  assert.equal(body.model,'gpt-5.4-mini-2026-03-17');
  assert.equal(body.store,false);
  assert.deepEqual(body.tools,[]);
  const priority=JSON.parse(body.input).map(x=>x.ref);
  assert.equal(priority.length,3);
  return Response.json({model:body.model,service_tier:'default',status:'completed',
    usage:{input_tokens:200,output_tokens:25,total_tokens:225},
    output:[{type:'message',role:'assistant',status:'completed',
      content:[{type:'output_text',text:JSON.stringify({priority})}]}]});
};
"""

DRIVER = rb"""
import json,os,pty,select,time,secrets,subprocess as sp,sys,re
from pathlib import Path
assert Path('/.dockerenv').exists() and {p.name for p in Path('/sys/class/net').iterdir()}=={'lo'}
assert os.getuid()==0 and os.uname().machine=='x86_64'
for fake in ('systemd-run','systemctl'):
    dest=Path('/usr/bin')/fake
    dest.unlink(missing_ok=True)
    dest.write_bytes(Path(fake).read_bytes())
    dest.chmod(0o755)
Path('/srv/mily-platform-e025').mkdir(exist_ok=True)
Path('/run/systemd/system').mkdir(exist_ok=True,parents=True)
def cmd(action,*extra):
    return ['/usr/bin/python3','-I','-B','remote.py',action,Path('meta').read_text(),*extra]

assert json.loads(sp.check_output(cmd('inspect')))['installation']=='absent'
with open('archive','rb') as stream:
    sp.run(cmd('stage'),stdin=stream,check=True)
assert json.loads(sp.check_output(cmd('inspect')))['installation']=='no_ledger'
assert sp.run(cmd('stage'),stdin=sp.DEVNULL,stdout=sp.DEVNULL,stderr=sp.DEVNULL).returncode!=0
secret=b'sk-'+secrets.token_hex(26).encode()
def interact(answers,expected):
    pid,fd=pty.fork()
    if pid==0:
        os.execv('/usr/bin/python3',cmd('first'))
    out=b''
    until=time.monotonic()+100
    while time.monotonic()<until:
        if not select.select([fd],[],[],3)[0]: continue
        try: buf=os.read(fd,8192)
        except OSError: break
        if not buf: break
        out+=buf
        if answers and answers[0][0] in out:
            os.write(fd,answers.pop(0)[1]+b'\n')
    else:
        os.kill(pid,9)
        raise RuntimeError('terminal_timeout')
    os.close(fd)
    status=os.waitpid(pid,0)[1]
    assert secret not in out
    if (status==0)!=expected or answers:
        print(out.decode(errors='replace')[-1400:],flush=True)
        raise RuntimeError('unexpected terminal response')
    return out

new=b'NEW-LEDGER > '
send=b'SEND-ONCE > '
key=b'(hidden): '
assert key not in interact([(new,b'')],False)
assert not Path('/var/lib/mily-analysis').exists()
assert key not in interact([(new,b'NEW-LEDGER'),(send,b'cancel')],False)
out=interact([(send,b'SEND-ONCE'),(key,secret)],True)
assert b'PASS' in out and b'0.000262500' in out
trial=re.search(rb'"trialId": "([0-9a-f]{32})"',out).group(1).decode()
receipt=sp.check_output(cmd('receipt',trial))
assert b'"state": "settled"' in receipt and b'"amountNanoUsd": 262500' in receipt
assert send not in interact([],False)
assert b'"calls": 1' in sp.check_output(cmd('status'))
import base64
base=Path('/opt/mily-e041a')
files=[base/'FILES.sha256',base/'p0/analysis/cost.mjs']
patch=[base64.b64encode(f.read_bytes()).decode() for f in files]
def upgrade():
    out=sp.check_output(cmd('limit',*patch))
    assert b'"limitNanoUsd": 10000000000,' in out and b'"warningThresholdNanoUsd": 6000000000,' in out
    assert b'"calls": 1' in out and b'"settledNanoUsd": 262500' in out
files[0].write_bytes(Path('old-sums').read_bytes())
files[1].write_bytes(Path('old-cost').read_bytes())
assert sp.run(cmd('limit',patch[0],patch[0]),stderr=sp.DEVNULL).returncode!=0
upgrade()
files[0].write_bytes(Path('old-sums').read_bytes())
upgrade()
upgrade()
assert send not in interact([],False)
print('PASS R2 migration, interrupted update and idempotence, retained cost and daily stop')
for file in Path('/var/lib/mily-analysis').iterdir(): assert secret not in file.read_bytes()
print(json.dumps(dict(debian12amd64=True,isolated=True,systemd='simulated',tty='verified',
  masked=True,cancel='blocked',mockChargeNanoUsd=262500,replay='blocked',externalRequests=0)))
"""

if __name__=='__main__':
    meta=field.verify().encode()
    with tarfile.open(field.ROOT/'artifacts/e041a-trial-1d78c1256e84'/field.ARCHIVE) as old:
        previous=[('old-sums',old.extractfile('FILES.sha256').read()),
                  ('old-cost',old.extractfile('p0/analysis/cost.mjs').read())]
    stream=io.BytesIO()
    with tarfile.open(fileobj=stream,mode='w') as tar:
        for name,data in [*previous,('remote.py',(HERE/'remote.py').read_bytes()),('meta',meta),
                          ('archive',(field.FOLDER/field.ARCHIVE).read_bytes()),('systemctl',SERVICE),
                          ('systemd-run',SYSTEMD),('offline.mjs',REPLY),('driver.py',DRIVER)]:
            member=tarfile.TarInfo(name)
            member.size=len(data)
            tar.addfile(member,io.BytesIO(data))
    sp.run(['docker','--host','unix://'+str(Path.home()/'.colima/mily-os-p0/docker.sock'),
            'run','-i','--rm','--user','0:0','--pull=never','--network=none','--platform=linux/amd64',
            '--entrypoint','/bin/sh','mily-prebuilt-test:e024','-ec',
            'cd /tmp && tar xf - && /usr/bin/python3 -I -B driver.py'],input=stream.getvalue(),check=True,timeout=240)
