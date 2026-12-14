#!/usr/bin/python3
"""Offline migration of application data. Always run as the service account."""
import contextlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import sys
import tempfile
import uuid

OLD_ID = 'e024-a3973327e68936685c942f8c'
OLD = Path('/srv/mily-platform-e024/current')
NEW = Path('/srv/mily-platform-e025')
RELEASE = Path('/opt/mily-os/e025')
TLS = Path('/etc/mily-os/e025-tls/current')
ORIGIN = 'https://mily.midimily.com:8447'
DATABASES = {'identity.sqlite': 5, 'monitoring.sqlite': 1, 'receiver.sqlite': 2}


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def owned(path, directory=False):
    st = path.lstat()
    require(path.resolve(strict=True) == path and st.st_uid == os.getuid() and
            (stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode) and st.st_nlink == 1),
            'Unexpected instance file, owner or link: ' + path.name)
    return path


def obj(path):
    return json.loads(owned(path).read_text())


def settings(release):
    return {'origin': ORIGIN, 'listenHost': '0.0.0.0', 'port': 8447, 'kernelPort': 3011,
            'node': str(release / 'bin/node'), 'workerd': str(release / 'bin/workerd')}


def check_old(old):
    owned(old, True)
    src = owned(old / 'instance', True)
    require(obj(old / 'active.json')['releaseId'] == OLD_ID, 'Unexpected E024 release')
    prior = old / 'versions' / OLD_ID
    c = obj(src / 'config.json')
    require(c['listenHost'] == '127.0.0.1' and c['kernelPort'] == 3011 and c['port'] == 8448 and
            c['origin'] == 'https://127.0.0.1:8448' and
            all(c[n] == str(prior / 'bin' / n) for n in ('node', 'workerd')) and
            obj(src / 'current.json')['current'] == str(prior / 'app'),
            'This upgrade expects the verified E024 loopback instance on 8448 / 3011')
    return c


@contextlib.contextmanager
def stopped(src):
    # The platform holds an exclusive manager and shared activity lease while live.
    with contextlib.ExitStack() as stack:
        for name in ('manager.sqlite', 'activity.sqlite'):
            file = owned(src / name)
            db = stack.enter_context(contextlib.closing(sqlite3.connect(file.as_uri() + '?mode=rw', uri=True, timeout=0)))
            db.execute('BEGIN EXCLUSIVE')
            require(db.execute('SELECT n FROM mutex').fetchone() == (1,), 'Invalid instance mutex')
        yield


def write(path, data):
    with path.open('x') as fp:
        json.dump(data, fp)
        fp.write('\n')
        fp.flush()
        os.fsync(fp.fileno())


def check_state(src, release):
    targets = json.loads((release / 'app/release.json').read_text())
    state = obj(src / 'state.json')
    require(state['profile'] == targets['profile'] and state['compatibility'] == targets['compatibility'],
            'Refusing incompatible instance schema or storage contract')
    for name, expected in DATABASES.items():
        path = owned(src / name)
        for suffix in ('-wal', '-journal'):
            side = src / (name + suffix)
            if os.path.lexists(side):
                require(owned(side).stat().st_size == 0, 'Uncheckpointed database: ' + name)
        with contextlib.closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)) as db:
            require(db.execute('PRAGMA user_version').fetchone() == (expected,) and
                    db.execute('PRAGMA quick_check').fetchall() == [('ok',)], 'Database check failed: ' + name)
            if name == 'identity.sqlite':
                require(db.execute('SELECT count(*) FROM users WHERE enabled=1').fetchone()[0] > 0,
                        'No enabled account, do not publish')


def copy_state(source, dest):
    owned(source, True)
    dest.mkdir(mode=0o700)
    for path in source.iterdir():
        if stat.S_ISDIR(path.lstat().st_mode):
            copy_state(path, dest / path.name)
        else:
            shutil.copyfile(owned(path), dest / path.name)


def copy_into(src, tmp, release, config, tls, reverse=False):
    # All writes here are to a new private staging directory, never to the source.
    check_state(src, release)
    copy_state(src / 'state', tmp / 'state')
    for name in (*DATABASES, 'state.json', 'alpha-key.txt', 'revocation-key.txt'):
        shutil.copyfile(owned(src / name), tmp / name)
    for name in ('activity.sqlite', 'manager.sqlite'):
        with contextlib.closing(sqlite3.connect(tmp / name)) as db:
            db.executescript('CREATE TABLE mutex(n INTEGER); INSERT INTO mutex VALUES(1);')
    with contextlib.closing(sqlite3.connect(tmp / 'identity.sqlite')) as db:
        # Browser credentials from another origin must never become valid here.
        with db:
            db.execute('UPDATE tickets SET consumed=1')
            db.execute('UPDATE sessions SET revoked=1')
        db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    write(tmp / 'config.json', config)
    write(tmp / 'current.json', {'current': str(release / 'app'), 'previous': None})
    for name in ('tls-key.pem', 'tls-cert.pem'):
        if reverse:
            shutil.copyfile(owned(tls / name), tmp / name)
        else:
            require((tls / name).is_file() and os.access(tls / name, os.R_OK), 'Service cannot read TLS material')
            (tmp / name).symlink_to(tls / name)
    check_state(tmp, release)


def transfer(old, new, release, tls, reverse=False):
    original = check_old(old)
    owned(new, True)
    src = (new if reverse else old) / 'instance'
    dest = (old if reverse else new) / 'instance'
    owned(src, True)
    if reverse:
        require(obj(src / 'config.json') == settings(release) and
                obj(src / 'current.json')['current'] == str(release / 'app'), 'Unexpected E025 data directory')
    else:
        require(not os.path.lexists(dest), 'Existing E025 instance retained; never rerun migration blindly')
    target = old / 'versions' / OLD_ID if reverse else release
    cfg = original if reverse else settings(release)
    with contextlib.ExitStack() as locks:
        locks.enter_context(stopped(src))
        if reverse:
            locks.enter_context(stopped(dest))
        tmp = Path(tempfile.mkdtemp(prefix='.migration-', dir=dest.parent))
        copy_into(src, tmp, target, cfg, dest if reverse else tls, reverse)
        if reverse:
            saved = dest.parent / ('instance-before-rollback-' + tmp.name[-8:])
            require(not os.path.lexists(saved), 'Backup destination already exists')
            dest.rename(saved)
            try:
                tmp.rename(dest)
            except BaseException:
                saved.rename(dest)
                raise
        else:
            tmp.rename(dest)
    print(json.dumps({'migration': 'e025-to-e024' if reverse else 'e024-to-e025',
                      'accountsAndDataPreserved': True, 'requireFreshLogin': True}))


if __name__ == '__main__':
    os.umask(0o077)
    require(os.geteuid() != 0, 'Migration must run as the service account')
    action, = sys.argv[1:]
    if action == 'check':
        check_old(OLD)
        print('E024 instance and release match')
    elif action == 'archive':
        src = owned(NEW / 'instance', True)
        require(obj(src / 'config.json') == settings(RELEASE), 'Unknown instance')
        with stopped(src):
            saved = NEW / ('archive-' + uuid.uuid4().hex)
            src.rename(saved)
        print(json.dumps({'retained': str(saved)}))
    elif action in ('forward', 'rollback'):
        transfer(OLD, NEW, RELEASE, TLS, action == 'rollback')
    else:
        raise SystemExit('Expected check, forward or rollback')
