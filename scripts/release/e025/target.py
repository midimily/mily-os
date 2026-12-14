"""Read the operator's pinned VPS B endpoint as data, never as shell code."""
from ipaddress import IPv4Address
import os
from pathlib import Path
import re
import stat
import sys


def endpoint(path):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or path.resolve() != path.absolute()
            or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_size > 128):
        raise ValueError
    match = re.fullmatch(rb'([0-9.]+) (SHA256:[a-zA-Z0-9+/]{43})\n?', path.read_bytes())
    if not match:
        raise ValueError
    ip = match[1].decode('ascii')
    address = IPv4Address(ip)
    if str(address) != ip or not address.is_global or address.is_multicast:
        raise ValueError
    return ip + ' ' + match[2].decode('ascii')


if __name__ == '__main__':
    try:
        print(endpoint(Path(sys.argv[1])))
    except (IndexError, OSError, ValueError, RuntimeError):
        sys.exit('Missing or invalid E025 target. See docs/releases/VPS_E025_RUNBOOK.md (0600, IPv4 and SSH pin).')
