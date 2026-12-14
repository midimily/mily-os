#!/usr/bin/python3
"""Controller probe in the isolated Ubuntu Colima VM. No data or network."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys

if os.getuid() != 0 or os.uname().machine != 'aarch64' or 'ID=ubuntu' not in Path('/etc/os-release').read_text().splitlines():
    sys.exit('Only for the dedicated Ubuntu arm64 lab VM')

base = Path(sys.argv[1]).resolve(strict=True)
spec = importlib.util.spec_from_file_location('ops', base / 'deploy.py')
ops = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ops)
index = ops.verify(base)
try:
    ops.host_check()
except RuntimeError as e:
    if 'amd64' not in str(e):
        raise
else:
    sys.exit('Target guard failed')
ops.run('systemd-analyze', 'verify', *(base / x for x in ops.UNIT_FILES))
for unit in ops.UNIT_FILES:
    state = ops.show(unit, 'LoadState', 'ActiveState', 'FragmentPath', 'DropInPaths', 'UnitFileState')
    ops.require(state['LoadState'] == 'not-found', 'Refuse to touch an existing unit')

# Keep the resource and sandbox controls from the signed unit. Replace only
# identity, service payload/paths and supervision in this short controller probe.
settings = (base / ops.SERVICE).read_text().split('[Service]')[1].split('[Install]')[0]
properties = []
for line in settings.strip().splitlines():
    k, v = line.split('=', 1)
    if k not in ('User', 'Group', 'WorkingDirectory', 'ExecStart', 'ReadWritePaths', 'InaccessiblePaths',
                 'StandardOutput', 'StandardError', 'Type', 'Restart', 'RestartSec'):
        properties.append('--property=' + line)
check = (base / 'launch.py').read_text().split('def launch():')[0] + """
group = '/system.slice/mily-platform-e025.service'
require(os.getuid() > 0 and '0::' + group in Path('/proc/self/cgroup').read_text().splitlines(), 'Wrong service cgroup')
check_budget(Path('/sys/fs/cgroup' + group))
libc = ctypes.CDLL(None, use_errno=True)
require(libc.prctl(41, 1, 0, 0, 0) == 0 and libc.prctl(42, 0, 0, 0, 0) == 1, 'prctl refused')
print('PASS: systemd cgroup, CPU, memory, swap, tasks and THP in a private network namespace')
"""
subprocess.run(['systemd-run', '--wait', '--pipe', '--collect', '--unit=' + ops.SERVICE, '--uid=nobody',
                '--gid=nogroup', '--property=PrivateNetwork=yes', *properties, '/usr/bin/python3', '-I', '-B', '-'],
               check=True, timeout=60, input=check, text=True)
ops.emit(verified=index['releaseId'], systemd='controller only', targetGuard='refused Ubuntu arm64')
