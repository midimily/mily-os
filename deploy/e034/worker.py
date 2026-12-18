"""Run only as mily-platform. Never change the live v1 databases or print a credential."""
from contextlib import closing
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
BASE = Path('/srv/mily-platform-e025')
ROOT = Path('/opt/mily-os/e025')


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def load(file):
    spec = importlib.util.spec_from_file_location('worker', file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def private(path, folder=False):
    require(not path.lstat().st_mode & 0o077 and path.lstat().st_uid == os.getuid()
            and path.resolve(strict=True) == path and
            (path.is_dir() if folder else path.is_file() and path.stat().st_nlink == 1), 'Unsafe private path')
    return path


def directory(src):
    folder = src/'resources'
    if not os.path.lexists(folder):
        return None
    private(folder, True)
    files = {p.name for p in folder.iterdir()}
    require(files in ({'platform.sqlite'}, {'platform.sqlite','activation.json'}), 'Unexpected resource inventory')
    for p in folder.iterdir():
        private(p)
    return folder


def test_state(src):
    folder = directory(src)
    if not folder:
        return dict(test='absent')
    with closing(sqlite3.connect((folder/'platform.sqlite').as_uri()+'?mode=ro', uri=True, timeout=1)) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('PRAGMA query_only=ON')
        plan = db.execute("""SELECT plan,revision,sha FROM e033_changes JOIN e033_scopes USING(installation)
            WHERE state='active' AND business='vite-ai' AND environment='test' AND installation='vite-ai-test-e034'""").fetchall()
        require(len(plan)==1 and re.fullmatch('[a-f0-9]{64}', plan[0][0]), 'Wrong test registry')
        received = db.execute("SELECT received FROM e033_activity WHERE installation='vite-ai-test-e034' AND plan=?", (plan[0][0],)).fetchone()
        count = db.execute('SELECT count(*) FROM e033_latest WHERE plan=?', (plan[0][0],)).fetchone()[0]
    result = dict(test='disabled', planRevision=plan[0][0], revision=plan[0][1], manifestSha256=plan[0][2], series=count, lastReceivedMs=received[0] if received else None)
    if (folder/'activation.json').exists():
        approval = json.loads((folder/'activation.json').read_bytes())['approval']
        require(approval['planRevision']==plan[0][0] and approval['manifestSha256']==plan[0][2], 'Wrong activation')
        result.update(test='configured' if approval['expiresAt']>int(time.time()*1000) else 'expired',
                      issuedAt=approval['issuedAt'],expiresAt=approval['expiresAt'])
    return result


def authorize(src, action, payload, service, migration):
    with migration.stopped(src):
        folder = directory(src)
        require((folder is None)==(action=='authorize-test'), 'Use rotate-test for existing test data')
        with tempfile.TemporaryDirectory(dir=BASE, prefix='e034-switch-') as tmp:
            stage = Path(tmp)/'resources'
            stage.mkdir(mode=0o700)
            if folder:
                shutil.copyfile(folder/'platform.sqlite', stage/'platform.sqlite')
                if action=='approve-test' and (folder/'activation.json').exists():
                    shutil.copyfile(folder/'activation.json', stage/'activation.json')
            control(action, payload, stage)
            checked = test_state(Path(tmp))
            require(checked['test']==('disabled' if action=='disable-test' else 'configured'), 'Test staging failed')
            for p in stage.iterdir():
                service.sync(p)
            service.sync(stage)
            if folder:
                service.exchange(stage, folder)
            else:
                stage.rename(src/'resources')
                service.sync(src)
            return checked


def control(action, payload, stage=None):
    cmd = [ROOT/'bin/node', HERE/'control.mjs', action]
    if stage:
        cmd.append(stage)
    result = subprocess.run(cmd, input=payload, stdout=subprocess.PIPE, timeout=30, check=True)
    return json.loads(result.stdout)


def restore_check(tx, service, migration):
    # Verify a private backup and actually reconstruct it in an isolated scratch
    # tree. No swap, launch, credential reuse or rewind of production traffic.
    job = private(service.job_dir(BASE, tx), True)
    saved = private(job/'previous', True)
    expected = migration.obj(job/'before.json')
    require(service.inventory(saved)==expected, 'Backup changed')
    with tempfile.TemporaryDirectory(dir=BASE, prefix='e034-restore-') as tmp:
        dest = Path(tmp)/'isolated'
        shutil.copytree(saved, dest, symlinks=True)
        require(service.inventory(dest)==expected, 'Restore inventory mismatch')
        service.validate(migration, dest, ROOT)
        for file, sql in [('identity', 'UPDATE sessions SET revoked=1; UPDATE tickets SET consumed=1;'),
                          ('receiver', 'UPDATE installations SET enabled=0;')]:
            with closing(sqlite3.connect(dest/(file+'.sqlite'))) as db:
                db.executescript(sql)
        if directory(dest):
            (dest/'resources/activation.json').unlink(missing_ok=True)
            control('disable-test', b'', dest/'resources')
            require(test_state(dest)['test']=='disabled', 'Unexpected restored authorization')
        service.validate(migration, dest, ROOT)
        return dict(transaction=tx, restoreVerified=True, isolated=True, started=False, dataRestored=False)


def run(action, tx, payload):
    service = load(HERE/'instance.py')
    migration = load(ROOT/'migrate.py')
    src = private(private(BASE, True)/'instance', True)
    if action=='restore-check':
        return restore_check(tx, service, migration)
    if action=='status':
        return test_state(src)
    if action=='backup':
        return service.offline(migration, BASE, ROOT, tx, 'backup', 'operator')
    if action in ('validate','review-test','validate-change','approve-test'):
        with closing(sqlite3.connect((private(src/'identity.sqlite')).as_uri()+'?mode=ro', uri=True)) as db:
            require(db.execute("""SELECT 1 FROM grants JOIN users USING(subject) WHERE subject='operator'
                AND business_id='vite-ai' AND environment='test' AND enabled=1""").fetchone(), 'Missing operator test grant')
        if action=='validate':
            return control(action, payload)
        if action!='approve-test':
            active=directory(src)
            require(active,'Authorize the initial test plan first')
            return control(action,payload,active)
    require(action in ('authorize-test','rotate-test','disable-test','approve-test'), 'Unexpected action')
    return authorize(src, action, payload, service, migration)


if __name__ == '__main__':
    os.umask(0o077)
    try:
        require(os.getuid()==pwd.getpwnam('mily-platform').pw_uid!=0, 'Wrong service account')
        action, tx = sys.argv[1:]
        limit=135168 if action in ('review-test','validate-change','approve-test') else 4096
        payload = sys.stdin.buffer.read(limit+1)
        require(len(payload)<=limit and re.fullmatch('[0-9a-f]{32}',tx), 'Invalid input')
        print(json.dumps(run(action,tx,payload)))
    except Exception as error:
        sys.exit('E034 instance check failed: '+(str(error) if type(error)==RuntimeError else type(error).__name__))
