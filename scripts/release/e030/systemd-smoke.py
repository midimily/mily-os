"""Use the exact E030 systemd-run options on the dedicated Linux VM with an inert worker."""
from pathlib import Path
import subprocess as sp
src=(Path(__file__).resolve().parents[3]/'deploy/e030/a.sh').read_text()
block='run_unit(){'+src.split('run_unit(){')[1].split('operation=$1')[0]
block=block.replace('--regid="$account"','--regid=nogroup')
script=r'''set -euo pipefail
unit=mily-e030-limits-test.service
base=$(mktemp -d /run/mily-e030-test.XXXXXXXX)
trap 'rm -rf -- "$base"' EXIT
chmod 755 "$base"
current=$base
lock=$base/lock
account=nobody
node=/bin/bash
seconds=45
operation=check
touch "$lock"
mkdir -p "$current/data" "$base/deploy/e030"
chown nobody:nogroup "$current/data"
cd "$base"
cat > deploy/e030/agent.mjs <<'SH'
set -euo pipefail
[[ $(id -u) != 0 && $1 == check ]]
if flock --nonblock lock true; then echo missing-lock; exit 1; fi
group=/sys/fs/cgroup/system.slice/mily-e030-limits-test.service
[[ $(cat "$group/memory.max") == 134217728 && $(cat "$group/memory.swap.max") == 0 && $(cat "$group/pids.max") == 32 ]]
awk '$1/$2 <= 0.10 {ok=1} END{exit !ok}' "$group/cpu.max"
systemctl show --no-pager --property=LoadState,ActiveState,SubState,NRestarts -- docker.service
touch data/test
grep -E '^(Uid|NoNewPrivs):' /proc/self/status
echo 'PASS systemd, uid drop, cgroup controls, inherited lock, service query, writable data'
SH
sha256sum "$node" > node.sha256
'''+block+'\nrun_unit --wait --pipe\n'
sp.run(['colima','ssh','--profile','mily-os-p0','--','sudo','-n','/bin/bash','-s'],
       input=script,text=True,check=True,timeout=80)
