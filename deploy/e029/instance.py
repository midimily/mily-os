"""Non-root E029 worker. Operates on the fixed E025 instance only."""
import contextlib
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile

HOME = Path(__file__).resolve().parent
RELEASE = Path('/opt/mily-os/e025')
BASE = Path('/srv/mily-platform-e025')
PAIR = ('identity.sqlite', 'receiver.sqlite')
MUTEX = ('activity.sqlite','manager.sqlite')
TLS = Path('/etc/mily-os/e025-tls/current')
SC = ('vite-ai', 'production')
INSTALL = 'vite-ai-production-a'
ACTIONS = ('enroll', 'rotate', 'withdraw')


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def load(module):
    spec = importlib.util.spec_from_file_location('base_migration', module)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def inventory(root, durable=False):
    """Hash every regular file, validate TLS references without copying private key bytes."""
    entries = {}
    for path in sorted(root.rglob('*'), reverse=True):
        name = str(path.relative_to(root))
        st = path.lstat()
        require(st.st_uid == os.getuid(), 'Foreign instance entry')
        # Closing another fd on a locked SQLite file releases process-wide POSIX locks.
        if name in MUTEX:
            require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1, 'Invalid mutex path')
            entries[name] = 'mutex'
            continue
        if name in ('tls-key.pem', 'tls-cert.pem'):
            require(path.is_symlink() and os.readlink(path) == str(TLS / name) and
                    path.is_file() and os.access(path, os.R_OK), 'Unexpected TLS reference')
            entries[name] = 'link:' + os.readlink(path)
            continue
        if stat.S_ISDIR(st.st_mode):
            entries[name] = 'dir'
        else:
            require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1, 'Unsafe instance entry')
            entries[name] = digest(path)
        if durable:
            sync(path)
    require({'tls-key.pem','tls-cert.pem','state','alpha-key.txt','revocation-key.txt'} <= entries.keys(),
            'Incomplete instance')
    if durable:
        sync(root)
    return entries


def exchange(left, right):
    """Linux atomic directory swap. Both databases and their mutexes change together."""
    libc = ctypes.CDLL(None, use_errno=True)
    fn = libc.renameat2
    fn.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    fn.restype = ctypes.c_int
    if fn(-100, os.fsencode(left), -100, os.fsencode(right), 2) != 0:
        raise OSError(ctypes.get_errno(), 'Atomic instance exchange failed')
    sync(left.parent)
    sync(right.parent)


def validate(m, src, release):
    m.owned(src, True)
    require(src.stat().st_mode & 0o077 == 0 and m.obj(src / 'config.json') == m.settings(release) and
            m.obj(src / 'current.json')['current'] == str(release / 'app'), 'Wrong E025 instance')
    m.check_state(src, release)
    for file in PAIR:
        sidecars = [src / (file+suffix) for suffix in ('-wal','-journal','-shm')]
        if any(os.path.lexists(path) for path in sidecars):
            # A read-only preview can leave a zero WAL and shared index. E025
            # check_state above already refused uncheckpointed journals. With
            # the service stopped, let SQLite itself release the empty files.
            for path in sidecars:
                if os.path.lexists(path):
                    m.owned(path)
            with contextlib.closing(sqlite3.connect((src/file).as_uri()+'?mode=rw',uri=True,timeout=0)) as db:
                require(db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0] == 0, 'Busy database')
            require(not any(os.path.lexists(p) for p in sidecars), 'SQLite sidecar remains after stop')


def node(release, pair, subject, action, target=None):
    cmd = [release / 'bin/node', HOME / 'product-cli.mjs', pair, subject, action]
    if target:
        cmd.append(target)
    result = subprocess.run(cmd, cwd='/', check=True, timeout=90, stdout=subprocess.PIPE,
                            env={'PATH':'/usr/bin:/bin','LANG':'C.UTF-8','TMPDIR':str(pair.parent)})
    report = json.loads(result.stdout)
    require(report['scope'] == dict(businessId=SC[0],environment=SC[1]) and
            report['operation'] == action and report['activated'] is False, 'Unexpected scope')
    return report


def online_preview(m, base, release, subject, operation):
    # Informational only. Recompute under both E025 locks on the stopped instance.
    src = m.owned(base / 'instance', True)
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        pair = Path(tmp) / 'input'
        pair.mkdir(mode=0o700)
        for name in PAIR:
            source = m.owned(src / name)
            with contextlib.closing(sqlite3.connect(source.as_uri()+'?mode=ro', uri=True, timeout=2)) as db, \
                    contextlib.closing(sqlite3.connect(pair / name)) as out:
                db.backup(out, pages=128)
                out.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        return node(release, pair, subject, operation)


def job_dir(base, tx):
    require(re.fullmatch('[0-9a-f]{32}', tx), 'Invalid transaction ID')
    return base / ('e029-' + tx)


def offline(m, base, release, tx, action, subject, swap=exchange):
    src = base / 'instance'
    job = job_dir(base, tx)
    previous = job / 'previous'
    require(action in (*ACTIONS, 'backup'), 'Unsupported operation')
    m.owned(base, True)
    job.mkdir(mode=0o700)
    with m.stopped(src):
        validate(m, src, release)
        original = inventory(src, durable=True)
        require(shutil.disk_usage(base).free > 3 * sum(p.stat().st_size for p in src.rglob('*')
                if not p.is_symlink()) + 128 * 1024**2, 'Insufficient backup space')
        shutil.copytree(src, previous, symlinks=True,
                        ignore=lambda directory, names: MUTEX if Path(directory) == src else ())
        for name in MUTEX:
            with contextlib.closing(sqlite3.connect(previous/name)) as db:
                db.executescript('CREATE TABLE mutex(n INTEGER); INSERT INTO mutex VALUES(1);')
            sync(previous/name)
        validate(m, previous, release)
        require(inventory(previous, durable=True) == original, 'Backup mismatch')
        m.write(job / 'before.json', original)
        sync(job)
        sync(base)
        if action == 'backup':
            return {'transaction':tx, 'backupVerified':True, 'changed':False}
        dest = job / 'staged'
        with tempfile.TemporaryDirectory(dir=job) as transient:
            pair = Path(transient)
            for name in PAIR:
                shutil.copyfile(src / name, pair / name)
            report = node(release, pair, subject, action, dest)
        if not report['changes']:
            return {'transaction':tx, 'backupVerified':True, 'changed':False, 'alreadyEnrolled':True}
        require(report['staged'], 'No complete staging report')
        for name in PAIR:
            os.replace(dest / 'B' / name, previous / name)
        validate(m, previous, release)
        after = inventory(previous, durable=True)
        require(all(after[k] == original[k] for k in original if k not in PAIR)
                and set(after) == set(original), 'Unexpected candidate changes')
        if action in ('enroll','rotate'):
            for name in ('collector.json','installation-token.txt'):
                sync(m.owned(dest / 'A' / name))
            sync(dest / 'A')
            sync(dest)
        m.write(job / 'after.json', after)
        sync(job)
        with m.stopped(previous):
            require(inventory(src) == original, 'Source changed during staging')
            swap(src, previous)
            require(inventory(src) == after and inventory(previous) == original, 'Exchange verification failed')
        return {'transaction':tx, 'backupVerified':True, 'changed':True, 'operation':action}


def recover(m, base, release, tx, swap=exchange):
    """Only an untouched candidate can be physically rolled back. Never replay a stale backup."""
    src = base / 'instance'
    job = m.owned(job_dir(base,tx), True)
    previous = m.owned(job / 'previous', True)
    record = m.obj(job / 'staged/staged.json')
    require(record.get('operation') in ('enroll','rotate') and record.get('staged') is True,
            'Refusing to undo a withdrawal or restore an unrelated backup')
    before, after = (m.obj(job / name) for name in ('before.json','after.json'))
    with m.stopped(src), m.stopped(previous):
        validate(m, src, release)
        validate(m, previous, release)
        live, saved = inventory(src), inventory(previous)
        if live == before and saved == after:
            return {'recovered':True, 'changed':False}
        require(live == after and saved == before, 'State changed. Refusing a stale restore')
        swap(src, previous)
        require(inventory(src) == before, 'Restore verification failed')
        return {'recovered':True, 'changed':True}


def handoff(m, base, tx):
    # Never export a previous or revoked generation. The caller is the dedicated SSH pipe.
    job = m.owned(job_dir(base,tx), True)
    path = m.owned(job / 'staged/A/installation-token.txt')
    require(stat.S_IMODE(path.stat().st_mode) == 0o600 and path.stat().st_size == 46, 'Invalid token file')
    data = path.read_bytes()
    require(re.fullmatch(rb'mi_[a-zA-Z0-9_-]{43}',data), 'Invalid token')
    dbpath = m.owned(base / 'instance/receiver.sqlite')
    with contextlib.closing(sqlite3.connect(dbpath.as_uri()+'?mode=ro', uri=True)) as db:
        require(db.execute('SELECT 1 FROM installations WHERE id=? AND business=? AND environment=? AND enabled=1 AND token_hash=?',
                          (INSTALL,*SC,hashlib.sha256(data).hexdigest())).fetchone(), 'Inactive installation')
    return data


def main():
    os.umask(0o077)
    require(os.getuid() == pwd.getpwnam('mily-platform').pw_uid != 0, 'Expected platform account')
    m = load(RELEASE / 'migrate.py')
    action, tx, subject = sys.argv[1:]
    require(re.fullmatch('[a-z][a-z0-9_]{0,127}',subject), 'Invalid subject')
    if action == 'preview':
        result = online_preview(m, BASE, RELEASE, subject, 'enroll')
    elif action == 'recover':
        result = recover(m, BASE, RELEASE, tx)
    elif action == 'handoff':
        require(not sys.stdout.isatty(), 'Refusing terminal credential output')
        sys.stdout.buffer.write(handoff(m,BASE,tx))
        return
    else:
        result = offline(m, BASE, RELEASE, tx, action, subject)
    print(json.dumps(result), flush=True)


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError,OSError,ValueError,KeyError,subprocess.SubprocessError,sqlite3.Error) as exc:
        sys.exit(str(exc) if isinstance(exc,RuntimeError) else 'E029 worker stopped: '+type(exc).__name__)
