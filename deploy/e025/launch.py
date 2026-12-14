#!/usr/bin/python3
"""Exec the signed platform in its systemd unit without a resident wrapper."""
import ctypes
import json
import os
from pathlib import Path
import stat

ROOT = Path('/opt/mily-os/e025')
DATA = Path('/srv/mily-platform-e025/instance')
TLS = Path('/etc/mily-os/e025-tls/current')


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def check_budget(group):
    for name in ('memory.max', 'memory.high', 'memory.swap.max'):
        require((group / name).read_text().strip() == str(512 * 1024**2), 'E025 memory control mismatch')
    require((group / 'pids.max').read_text().strip() == '256', 'E025 task limit mismatch')
    quota, period = (group / 'cpu.max').read_text().split()
    require(quota == period and int(period) > 0, 'E025 CPU quota mismatch')


def launch():
    os.umask(0o077)
    require(os.getuid() != 0 and DATA.resolve(strict=True) == DATA and DATA.stat().st_uid == os.getuid()
            and DATA.stat().st_mode & 0o077 == 0, 'Expected private E025 service instance')
    membership = Path('/proc/self/cgroup').read_text().splitlines()
    require('0::/system.slice/mily-platform-e025.service' in membership, 'Not the E025 service cgroup')
    check_budget(Path('/sys/fs/cgroup/system.slice/mily-platform-e025.service'))
    for name in ('config.json', 'current.json'):
        p = DATA / name
        require(stat.S_ISREG(p.lstat().st_mode) and p.stat().st_uid == os.getuid() and
                p.stat().st_mode & 0o077 == 0, 'Unexpected E025 instance file')
    c = json.loads((DATA / 'config.json').read_text())
    require(c == {'origin': 'https://mily.midimily.com:8447', 'listenHost': '0.0.0.0', 'port': 8447,
                  'kernelPort': 3011, 'node': str(ROOT / 'bin/node'), 'workerd': str(ROOT / 'bin/workerd')},
            'Unexpected E025 network or runtime configuration')
    require(json.loads((DATA / 'current.json').read_text())['current'] == str(ROOT / 'app'), 'Wrong release')
    for name in ('tls-cert.pem', 'tls-key.pem'):
        p = DATA / name
        require(p.is_symlink() and p.readlink() == TLS / name and os.access(p, os.R_OK)
                and not os.access(p, os.W_OK), 'E025 needs read-only certificate access')
    libc = ctypes.CDLL(None, use_errno=True)
    require(libc.prctl(41, 1, 0, 0, 0) == 0 and libc.prctl(42, 0, 0, 0, 0) == 1, 'Cannot set per-process THP')
    os.execve(c['node'], [c['node'], str(ROOT / 'app/cli.mjs'), 'serve', str(DATA)],
              {'LANG': 'C.UTF-8', 'PATH': '/usr/bin:/bin'})


if __name__ == '__main__':
    launch()
