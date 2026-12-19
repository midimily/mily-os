"""B only, under the designated unprivileged account. Print a bounded monthly projection."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import pwd
import runpy
import stat
import sys
import time


def require(condition):
    if not condition:
        raise ValueError('unverified usage')


def unique(pairs):
    obj = dict(pairs)
    require(len(pairs) == len(obj))
    return obj


def read_web(folder, owner):
    directory = folder.lstat()
    require(folder.resolve(strict=True) == folder and stat.S_ISDIR(directory.st_mode)
            and directory.st_uid == owner and directory.st_gid == os.getgid()
            and stat.S_IMODE(directory.st_mode) == 0o750)
    fd = os.open(folder/'summary.json', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        s = os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and 0 < s.st_size <= 65536
                and s.st_uid == owner and s.st_gid == directory.st_gid and stat.S_IMODE(s.st_mode) == 0o640)
        raw = stream.read(65537)
        require(len(raw) == s.st_size)
        return json.loads(raw, object_pairs_hook=unique)


def monthly(source, data):
    # Compare both complete UTC periods, including the per-model/day distribution.
    # Never transmit daily rows or individual request identifiers over SSH.
    require(set(data) == {'format','pending','rows','asOf'} and data['format'] == 1
            and type(data['pending']) is bool and type(data['asOf']) is int
            and type(data['rows']) is list and len(data['rows']) <= 256)
    month = datetime.fromtimestamp(data['asOf']//1000, timezone.utc).strftime('%Y-%m')
    totals = dict.fromkeys(('calls','held','input','output','settled','reserved'), 0)
    for row in data['rows']:
        require(row.keys() == totals.keys() | {'day','model'}
                and all(type(row[k]) is int and 0 <= row[k] < 2**53 for k in totals))
        if row['day'][:7] == month:
            for k in totals:
                totals[k] += row[k]
    payload = json.dumps([data['pending'],data['rows']], sort_keys=True, separators=(',',':')).encode()
    return dict(source=source, month=month, asOf=data['asOf'], pending=data['pending'],
                digest=hashlib.sha256(payload).hexdigest(), **totals)


def main(source):
    owner = pwd.getpwnam('mily-analysis').pw_uid
    web = pwd.getpwnam('mily-platform').pw_uid
    require(owner != web and min(owner, web) > 0)
    if source == 'web':
        require(os.getuid() == web)
        data = read_web(Path('/run/mily-ai-usage'), owner)
    else:
        require(source == 'ledger' and os.getuid() == owner)
        # The signed E042 working directory was verified before dropping privileges.
        # run_path never executes the __main__ export block.
        usage = runpy.run_path('./usage.py')
        data = usage['project'](usage['LEDGER'], time.time_ns()//1000000)
    print(json.dumps(monthly(source, data)))


if __name__ == '__main__':
    try:
        main(sys.argv[1])
    except Exception:
        sys.exit('Usage projection unavailable')
