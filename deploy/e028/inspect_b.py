#!/usr/bin/python3
"""E028 fixed-scope E025 inventory. No initialization, migration, login or credential reads."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import sqlite3
import stat
import subprocess
import sys
import time

ROOT = Path('/opt/mily-os/e025')
DATA = Path('/srv/mily-platform-e025/instance')
SERVICE = 'mily-platform-e025.service'
HOST = 'mily.midimily.com'
ORIGIN = 'https://' + HOST + ':8447'
SCOPE = ('vite-ai', 'production')
RELEASE = 'e025-ac9e0953c7ba72ed77d31533'
INDEX_SHA = 'd37eb567df0d416a4e9f9c008da4022be45d1adc9b92585db6be1ba47d954922'
BUILD = 'alpha-e025-f0395cc35c909c42beaee946'
PLAN = dict(serviceUnit='viteai-product.service', healthProfile='product-v1',
            taskKey='approval-notice', ttlMs=180000, heartbeatTtlMs=180000,
            successTtlMs=3600000, maxBacklog=10, maxPendingAgeSeconds=300)
ROW_CAP = 5000
PAGE_CAP = 16384


class Unavailable(Exception):
    """Only constant, non-sensitive reason codes may leave the diagnostic."""


def require(ok, code):
    if not ok:
        raise Unavailable(code)


def inspect(check):
    try:
        return check()
    except Unavailable as reason:
        return {'state': str(reason)}
    except PermissionError:
        return {'state': 'permission'}
    except FileNotFoundError:
        return {'state': 'not_found'}
    except sqlite3.Error as error:
        code = getattr(error, 'sqlite_errorcode', 0) or 0
        return {'state': 'busy' if code & 255 in (5, 6) else 'database_unavailable'}
    except (OSError, KeyError, ValueError, TypeError, RuntimeError, RecursionError, subprocess.SubprocessError):
        return {'state': 'unknown'}


def file_info(path, uid):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == uid
            and path.resolve(strict=True) == path, 'unsafe_file')
    return info


def metadata(path, uid):
    file_info(path, uid)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        data = f.read(8193)
    require(len(data) <= 8192, 'invalid_metadata')
    return data


def release(uid):
    index = metadata(ROOT / 'release-index.json', 0)
    require(hashlib.sha256(index).hexdigest() == INDEX_SHA, 'unsupported_release')
    transition = json.loads(metadata(ROOT.parent / 'e025-transition.json', 0))
    require(transition == {'releaseId': RELEASE, 'phase': 'active'}, 'transition_not_active')
    pointer = json.loads(metadata(DATA / 'current.json', uid))
    require(isinstance(pointer, dict) and pointer.get('current') == str(ROOT / 'app'), 'wrong_instance')
    return {'state': 'matched', 'releaseId': RELEASE}


@contextlib.contextmanager
def database(path, uid, version):
    # Never use immutable=1 on a live WAL: that would silently omit current grants/revocations.
    info = file_info(path, uid)
    require(info.st_mode & 0o077 == 0, 'unsafe_permissions')
    with path.open('rb') as f:
        header = f.read(20)
    require(header[:16] == b'SQLite format 3\x00' and len(header) == 20, 'invalid_header')
    wal = header[18:20] == b'\x02\x02'
    require(wal or header[18:20] == b'\x01\x01', 'unknown_journal_mode')
    for suffix in ('-wal', '-shm', '-journal'):
        sidecar = Path(str(path) + suffix)
        if os.path.lexists(sidecar):
            file_info(sidecar, uid)
            require(wal and suffix != '-journal', 'busy')
        elif wal and suffix != '-journal':
            # Refuse to open a WAL without both files. SQLite can create sidecars even with mode=ro.
            raise Unavailable('wal_not_live')
    with contextlib.closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True,
                                            timeout=0.2, isolation_level=None)) as db:
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('PRAGMA temp_store=MEMORY')
        deadline = time.monotonic() + 0.5
        db.set_progress_handler(lambda: int(time.monotonic() > deadline), 1000)
        db.execute('BEGIN')
        require(db.execute('PRAGMA user_version').fetchone() == (version,), 'unsupported_schema')
        yield db


def identity(account, uid, fence=None):
    with database(DATA / 'identity.sqlite', uid, 5) as db:
        def registered(env):
            return db.execute('SELECT 1 FROM businesses WHERE id=? AND environment=?',
                              (SCOPE[0], env)).fetchone() is not None
        prod, test = registered('production'), registered('test')
        if not prod:
            return {'state': 'test_only' if test else 'production_missing', 'testPresent': test}
        account_row = db.execute('''SELECT u.enabled,u.sync_pending,g.subject IS NOT NULL,u.revocation_revision
            FROM users u LEFT JOIN grants g ON g.subject=u.subject AND g.business_id=?
            AND g.environment=? WHERE u.subject=?''', (*SCOPE, account)).fetchone()
        if not account_row:
            state = 'account_missing'
        elif account_row[0] != 1:
            state = 'account_disabled'
        elif account_row[1] != 0:
            state = 'revocation_pending'
        else:
            state = 'grant_present' if account_row[2] else 'grant_missing'
        if state == 'grant_present' and fence is not None:
            if fence and fence[0] != account_row[3]:
                state = 'authorization_changed'
            elif not fence:
                fence.append(account_row[3])
        return {'state': state, 'testPresent': test}


def strict_object(pairs):
    require(len(dict(pairs)) == len(pairs), 'plan_invalid')
    return dict(pairs)


def receiver(uid):
    with database(DATA / 'receiver.sqlite', uid, 2) as db:
        rows = db.execute('''SELECT id,enabled,ttl FROM installations
                             WHERE business=? AND environment=? LIMIT 2''', SCOPE).fetchall()
        require(len(rows) <= 1, 'duplicate_installation')
        page_size = db.execute('PRAGMA page_size').fetchone()[0]
        pages = db.execute('PRAGMA page_count').fetchone()[0]
        reusable = db.execute('PRAGMA freelist_count').fetchone()[0]
        capacity = {'estimatedFreeKiB': max(0, PAGE_CAP - pages + reusable) * page_size // 1024,
                    'pageLimitReached': pages >= PAGE_CAP and reusable == 0,
                    'rowsPerStreamLimit': ROW_CAP, 'sevenDayRetentionAt60s': False}
        if not rows:
            full = db.execute('SELECT count(*) >= 100 FROM installations').fetchone()[0]
            return {'state': 'installation_limit' if full else 'not_installed', 'capacity': capacity}
        installation, enabled, ttl = rows[0]
        if enabled != 1:
            return {'state': 'revoked_slot_occupied', 'capacity': capacity}
        plans = db.execute('''SELECT CASE WHEN length(CAST(body AS BLOB))<=4096 THEN body END
                               FROM application_plans WHERE installation=? LIMIT 2''',
                           (installation,)).fetchall()
        require(len(plans) <= 1, 'duplicate_plan')
        state = 'plan_missing'
        if plans:
            try:
                plan = json.loads(plans[0][0], object_pairs_hook=strict_object)
                matches = (isinstance(plan, dict) and plan == PLAN
                           and all(type(plan[k]) is type(v) for k, v in PLAN.items()))
                state = 'matched' if matches else 'plan_conflict'
            except (ValueError, TypeError, Unavailable, RecursionError):
                state = 'plan_invalid'
        host = db.execute('SELECT count(*) FROM samples WHERE installation=?', (installation,)).fetchone()[0]
        app = db.execute('SELECT count(*) FROM application_samples WHERE installation=?',
                         (installation,)).fetchone()[0]
        capacity.update(hostRowsRemaining=max(0, ROW_CAP-host), applicationRowsRemaining=max(0, ROW_CAP-app))
        return {'state': state, 'hostTtlMatches': ttl == 180000, 'capacity': capacity}


def command(*args):
    proc = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          env={'PATH': '/usr/bin:/bin', 'LANG': 'C', 'SYSTEMD_PAGER': 'cat',
                               'SYSTEMD_COLORS': '0'}, check=True, timeout=4)
    require(len(proc.stdout) <= 65536, 'output_too_large')
    return proc.stdout.decode('utf8').strip()


def invocation():
    out = command('/usr/bin/systemctl', 'show', '--no-pager', '--property=ActiveState,InvocationID',
                  '--', SERVICE)
    fields = dict(line.split('=', 1) for line in out.splitlines())
    require(fields.get('ActiveState') == 'active', 'not_active')
    current = fields.get('InvocationID', '')
    require(re.fullmatch('[a-f0-9]{32}', current), 'unknown_invocation')
    return current


def ready(log):
    status = 'not_observed'
    for line in log.splitlines():
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict):
            continue
        if entry.get('event') == 'ready':
            status = 'reported_ready' if (entry.get('identityAvailable') is True
                and entry.get('buildId') == BUILD and entry.get('origin') == ORIGIN) else 'not_ready'
        if entry.get('event') == 'identity_unavailable':
            status = 'unavailable'
    return status


def platform():
    current = invocation()
    log = command('/usr/bin/journalctl', '-b', '--no-pager', '-n', '40', '-o', 'cat',
                  '_SYSTEMD_INVOCATION_ID=' + current)
    sockets = command('/usr/bin/ss', '-H', '-ltn', '( sport = :8447 or sport = :3011 )')
    require(all(len(row.split()) >= 4 for row in sockets.splitlines()), 'unexpected_listeners')
    endpoints = sorted(row.split()[3] for row in sockets.splitlines())
    bound = endpoints == ['0.0.0.0:8447', '127.0.0.1:3011']
    https = 'not_checked'
    if bound:
        try:
            code = command('/usr/bin/curl', '-q', '--noproxy', '*', '--resolve', HOST + ':8447:127.0.0.1',
                           '--connect-timeout', '2', '--max-time', '3', '-sS', '-o', '/dev/null',
                           '-w', '%{http_code}', ORIGIN + '/')
            https = 'verified_200' if code == '200' else 'unexpected_status'
        except (OSError, subprocess.SubprocessError):
            https = 'unavailable'
    require(invocation() == current, 'unstable')
    return {'state': 'active', 'identityEvent': ready(log), 'expectedListeners': bound, 'localHttps': https}


def storage():
    disk = os.statvfs(DATA)
    return {'state': 'measured', 'availableMiB': disk.f_bavail * disk.f_frsize // 1048576}


def gaps(report):
    missing = []
    if report['release']['state'] != 'matched':
        missing.append('verify_e025_instance')
    runtime = report['platform']
    if (runtime.get('localHttps') != 'verified_200' or runtime.get('identityEvent') != 'reported_ready'
            or not runtime.get('expectedListeners')):
        missing.append('verify_platform_status')
    if report['scope']['state'] != 'grant_present':
        missing.append('verify_production_grant')
    r = report['receiver']
    if r['state'] not in ('matched', 'not_checked'):
        missing.append('review_installation_and_plan')
    if r.get('hostTtlMatches') is False:
        missing.append('review_host_ttl')
    capacity = r.get('capacity', {})
    if (report['storage'].get('availableMiB', 0) == 0 or capacity.get('pageLimitReached')
            or 0 in (capacity.get('hostRowsRemaining'), capacity.get('applicationRowsRemaining'))):
        missing.append('review_storage_capacity')
    return missing


def diagnose(account, uid):
    report = {'format': 1, 'diagnostic': 'E028', 'role': 'B', 'product': SCOPE[0],
              'environment': SCOPE[1], 'observedAt': time.time_ns() // 1000000,
              'productionHealth': 'unknown', 'login': 'not_checked', 'capacityValidated': False,
              'release': inspect(lambda: release(uid)), 'storage': inspect(storage)}
    if report['release']['state'] == 'matched':
        fence = []
        report.update(platform=inspect(platform), scope=inspect(lambda: identity(account, uid, fence)),
                      receiver={'state': 'not_checked'})
        if report['scope']['state'] == 'grant_present':
            result = inspect(lambda: receiver(uid))
            # A local inventory is not a browser session. Limit metadata to the selected grant
            # and discard it if that grant or the instance changed during inspection.
            report['scope'] = inspect(lambda: identity(account, uid, fence))
            report['release'] = inspect(lambda: release(uid))
            if report['scope']['state'] == 'grant_present' and report['release']['state'] == 'matched':
                report['receiver'] = result
    else:
        for key in ('platform', 'scope', 'receiver'):
            report[key] = {'state': 'not_checked'}
    report['gaps'] = gaps(report)
    return report


def main():
    if len(sys.argv) != 3 or sys.argv[1] != '--account' or not re.fullmatch('[a-z][a-z0-9_]{0,127}', sys.argv[2]):
        sys.exit('Usage: inspect_b.py --account <internal username>')
    if sys.platform != 'linux' or os.geteuid() != 0:
        sys.exit('Run on VPS B as a local administrator')
    try:
        report = diagnose(sys.argv[2], pwd.getpwnam('mily-platform').pw_uid)
    except (KeyError, OSError):
        sys.exit('E028 B inspection unavailable')
    print(json.dumps(report, separators=(',', ':')))
    sys.exit(2 if report['gaps'] else 0)


if __name__ == '__main__':
    main()
