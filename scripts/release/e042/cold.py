"""Run the signed Mac limit command and B cold CLI with synthetic R2 data, in an offline container."""
import hashlib
import importlib.util
import io
from pathlib import Path
import subprocess as sp
import sys
import tarfile

root=Path(__file__).resolve().parents[3]
folder=Path(sys.argv[1]).resolve()
spec=importlib.util.spec_from_file_location('field',folder/'field.py')
field=importlib.util.module_from_spec(spec)
spec.loader.exec_module(field)
info,_=field.verified()
previous=root/'artifacts/e041a-trial-1d78c1256e84/e041a-trial.tar.gz'
assert hashlib.sha256(previous.read_bytes()).hexdigest()=='1d78c1256e84536f5e61a2ae44987cf35975e84a917051523a47b91dd9eb76f6'
suite=r"""set -euo pipefail
test -f /.dockerenv && test "$(ls /sys/class/net)" = lo
base=/opt/mily-e041a
data=/var/lib/mily-analysis
mkdir -p "$base" /srv/mily-platform-e025 /run/systemd/system
tar -xzf old -C "$base"
tar -xzf bundle
chmod 755 E042
sha256sum -c --quiet <<< "$inventory  E042/SHA256SUMS"
(cd E042 && sha256sum -c --quiet SHA256SUMS)
useradd --system --shell /usr/sbin/nologin mily-analysis
install -d -m700 -o mily-analysis "$data"
cat > /usr/local/bin/mockctl <<'CTL'
#!/bin/bash
case "$1" in
  show) printf 'ActiveState=active\nInvocationID=0123456789abcdef0123456789abcdef\nNRestarts=0\n' ;;
  list-units) exit 0 ;;
  *) exit 1 ;;
esac
CTL
chmod 755 /usr/local/bin/mockctl
cp --remove-destination /usr/local/bin/mockctl /usr/bin/systemctl
cat > /usr/local/bin/mockrun <<'RUN'
#!/bin/bash
while test "$1" != /opt/mily-e041a/bin/node; do shift; done
exec runuser -u mily-analysis -- "$@"
RUN
chmod 755 /usr/local/bin/mockrun
cp --remove-destination /usr/local/bin/mockrun /usr/bin/systemd-run
run(){ runuser -u mily-analysis -- "$base/bin/node" "$@"; }
run --input-type=module <<'NODE'
import {CostLedger} from '/opt/mily-e041a/p0/analysis/cost.mjs';
const db=new CostLedger('/var/lib/mily-analysis/cost.sqlite');
const b=db.budget('demo',{model:'demo-2026-01-01',inputCeiling:8192,inputRate:750,outputRate:4500,dailyCalls:1,validUntil:Date.now()+60000});
const id='1'.repeat(64);
b.reserve(id,Date.now());
b.settle(id,{input:202,output:65});
if(db.status().limitNanoUsd!==100000000000)throw Error();
db.close();
NODE
bash limit > report
grep -q '"settledNanoUsd": 444000,' report
grep -q '"limitNanoUsd": 10000000000,' report
tx=$(printf 'a%.0s' {1..32})
inventory=$(printf 'b%.0s' {1..64})
pin=$(run E042/cold.mjs cold-seal "$tx" "$inventory" | python3 -c 'import json,sys; print(json.load(sys.stdin)["pin"])')
run E042/cold.mjs cold-check "$tx" "$inventory" "$pin"
if run E042/cold.mjs cold-check "$tx" "$inventory" "$inventory"; then exit 1; fi
test "$(find "$data/cold-$tx" -type f | wc -l)" = 1
echo 'PASS R2 to R3 Mac patch, preserved expense, isolated cold copy and refusal of wrong pin'
"""
buf=io.BytesIO()
with tarfile.open(fileobj=buf,mode='w') as tar:
    tar.add(previous,arcname='old')
    tar.add(folder/field.ARCHIVE,arcname='bundle')
    for name,text in [('limit',field.remote('limit',info)),('test.sh','inventory='+info['inventory']+'\n'+suite)]:
        b=text.encode()
        entry=tarfile.TarInfo(name)
        entry.size=len(b)
        tar.addfile(entry,io.BytesIO(b))
sp.run(['docker','--host','unix://'+str(Path.home()/'.colima/mily-os-p0/docker.sock'),
        'run','-i','--rm','--pull=never','--network=none','--user=0:0','--platform=linux/amd64',
        '--entrypoint=/bin/bash','mily-prebuilt-test:e024','-ec','cd /tmp && tar xf - && bash test.sh'],
       input=buf.getvalue(),check=True,timeout=180)
