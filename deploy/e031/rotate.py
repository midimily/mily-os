"""Fixed-scope rolling copies for the E030-B receiver. Never access the business database."""
from contextlib import closing
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys

BASE = Path('/srv/mily-platform-e025')
DB = BASE / 'instance/receiver.sqlite'
ARCHIVES = BASE / 'e031-vite-ai-production'
INSTALL = 'vite-ai-production-a'
SCOPE = 'vite-ai/production'
CHANNELS = {'host':'samples', 'application':'application_samples'}
KEEP, BATCH, COPIES = 2880, 720, 10
MIB = 1024**2
MIN_SPACE, NORMAL_SPACE = 128*MIB, 1024*MIB
NAME = re.compile(r'(host|application)-[a-f0-9]{64}\.json\.gz')
SCHEMA = {'e031_floor':"""CREATE TABLE e031_floor (
    installation TEXT NOT NULL, channel TEXT NOT NULL, stream TEXT NOT NULL, last_sequence INTEGER NOT NULL,
    PRIMARY KEY (installation,channel,stream)) STRICT"""}
for kind, table in CHANNELS.items():
    # Retries of retained samples are still acknowledged by E030. A retired sequence must never reappear.
    SCHEMA['e031_'+kind] = f"""CREATE TRIGGER e031_{kind} BEFORE INSERT ON {table}
    WHEN NEW.installation='{INSTALL}' AND NEW.sequence <= (
      SELECT last_sequence FROM e031_floor WHERE installation=NEW.installation
      AND channel='{kind}' AND stream=NEW.stream)
    BEGIN SELECT RAISE(ABORT,'retired sequence'); END"""


def require(ok, message):
    if not ok:
        raise ValueError(message)


def private(path, directory=False):
    st = path.lstat()
    require(path.resolve(strict=True)==path and st.st_uid==os.getuid() and not st.st_mode & 0o077
            and (stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode) and st.st_nlink==1),
            'unexpected owner, permissions or file type')


def scope(db):
    require(db.execute('PRAGMA user_version').fetchone()==(2,), 'unexpected schema')
    row = db.execute("""SELECT p.body FROM installations i JOIN application_plans p ON p.installation=i.id
        WHERE i.id=? AND business='vite-ai' AND environment='production' AND enabled=1 AND ttl=180000""",
        (INSTALL,)).fetchone()
    require(row, 'production installation missing')
    plan = json.loads(row[0])
    require((plan['serviceUnit'],plan['taskKey'],plan['ttlMs'],plan['healthProfile'])==
            ('viteai-product.service','approval-notice',180000,'product-v1'), 'production plan mismatch')
    objects = dict(db.execute("""SELECT name,sql FROM sqlite_master
        WHERE name GLOB 'e031_*' OR (type='trigger' AND tbl_name IN ('samples','application_samples'))"""))
    require(not objects or objects==SCHEMA, 'unexpected rotation schema')
    return bool(objects)


def files(folder):
    items = []
    if folder.exists():
        private(folder, True)
        for path in folder.iterdir():
            private(path)
            require(NAME.fullmatch(path.name) or path.name=='.pending', 'unexpected archive file')
            if path.name!='.pending':
                items.append(path)
    return sorted(items, key=lambda f:(f.stat().st_mtime_ns, f.name))


def fsync_dir(folder):
    fd = os.open(folder, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save(folder, kind, rows):
    # A copy contains only telemetry. No installation hashes, users, grants, sessions or credentials.
    data = json.dumps(dict(format=1, scope=SCOPE, installation=INSTALL, channel=kind,
                           columns=['stream','sequence','observed','received','digest','body'],
                           rows=[row[1:] for row in rows]), separators=(',',':')).encode()
    require(len(data)<4*MIB, 'archive too large')
    path = folder / (kind+'-'+hashlib.sha256(data).hexdigest()+'.json.gz')
    pending = folder / '.pending'
    try:
        with pending.open('xb') as fp:
            fp.write(gzip.compress(data, compresslevel=1, mtime=0))
            fp.flush()
            os.fsync(fp.fileno())
        require(gzip.decompress(pending.read_bytes())==data, 'archive verification failed')
        os.replace(pending, path)
        fsync_dir(folder)
    finally:
        pending.unlink(missing_ok=True)
    return path


def trim(folder, free):
    items = files(folder)
    for kind in CHANNELS:
        old = [p for p in items if p.name.startswith(kind+'-')][:-COPIES]
        for p in old:
            p.unlink()
            items.remove(p)
    for p in items:
        if free() >= NORMAL_SPACE:
            break
        p.unlink()
    fsync_dir(folder)


def select(db, table):
    # Keep the current evidence even if a sender's wall clock went backwards.
    return db.execute(f"""SELECT rowid,stream,sequence,observed,received,digest,body FROM {table}
        WHERE installation=? AND rowid != (SELECT rowid FROM {table} WHERE installation=?
          ORDER BY min(observed,received) DESC,received DESC,rowid DESC LIMIT 1)
        ORDER BY received,rowid LIMIT ?""", (INSTALL, INSTALL, BATCH)).fetchall()


def summary(db, folder, free):
    protected = scope(db)
    report = dict(scope=SCOPE, guards=protected, archiveFiles=len(files(folder)),
                  availableMiB=free()//MIB, capacityValidated=False)
    for kind, table in CHANNELS.items():
        count, received = db.execute(f'SELECT count(*),max(received) FROM {table} WHERE installation=?',
                                     (INSTALL,)).fetchone()
        require(count>0, 'verify both production streams first')
        report[kind+'Rows'] = count
        report['last'+kind.capitalize()+'ReceivedMs'] = received
    return report


def rotate(db, folder, free):
    before = summary(db, folder, free)
    folder.mkdir(mode=0o700, exist_ok=True)
    private(folder, True)
    pending = folder / '.pending'
    if pending.exists():
        private(pending)
        pending.unlink()
    trim(folder, free)
    require(free()>=MIN_SPACE, 'disk below emergency reserve')
    if not before['guards']:
        with db:
            db.execute('BEGIN IMMEDIATE')
            require(not scope(db), 'parallel activation')
            for sql in SCHEMA.values():
                db.execute(sql)
    rotated = {}
    for kind, table in CHANNELS.items():
        if before[kind+'Rows'] < KEEP+BATCH:
            continue
        rows = select(db, table)
        require(len(rows)==BATCH, 'incomplete rotation batch')
        floors = {}
        for _, stream, seq, observed, received, digest, body in rows:
            require(re.fullmatch('[a-f0-9]{32}',stream) and seq>0 and len(body.encode())<=4096
                    and hashlib.sha256(body.encode()).hexdigest()==digest, 'unexpected sample')
            sample = json.loads(body)
            require((sample['stream_id'],sample['sequence'],sample['observed_at'])==(stream,seq,observed),
                    'sample metadata mismatch')
            floors[stream] = max(seq, floors.get(stream,0))
        # The potentially slow compression and sync happen outside the receiver write transaction.
        copied = free() >= NORMAL_SPACE
        if copied:
            save(folder, kind, rows)
        require(free()>=MIN_SPACE, 'disk below emergency reserve')
        with db:
            db.execute('BEGIN IMMEDIATE')
            require(scope(db) and select(db, table)==rows and
                    db.execute(f'SELECT count(*) FROM {table} WHERE installation=?',(INSTALL,)).fetchone()[0]
                    >= KEEP+BATCH, 'receiver changed')
            db.executemany("""INSERT INTO e031_floor VALUES(?,?,?,?)
                ON CONFLICT(installation,channel,stream) DO UPDATE SET
                last_sequence=max(last_sequence,excluded.last_sequence)""",
                [(INSTALL,kind,stream,seq) for stream,seq in floors.items()])
            require(db.execute('SELECT count(*) FROM e031_floor WHERE installation=?',(INSTALL,)).fetchone()[0]<=64,
                    'unexpected stream churn')
            count = db.executemany(f'DELETE FROM {table} WHERE installation=? AND rowid=?',
                                   [(INSTALL,row[0]) for row in rows]).rowcount
            require(count==BATCH, 'incomplete rotation')
        rotated[kind] = dict(retired=BATCH, archived=copied)
        trim(folder, free)
    return {**summary(db, folder, free), 'rotated':rotated}


def main(op):
    os.umask(0o077)
    require(os.getuid()!=0 and op in ('rotate','status','ready'), 'invalid role or action')
    private(DB)
    private(DB.parent,True)
    private(BASE,True)
    def free():
        fs = os.statvfs(DB)
        return fs.f_bavail*fs.f_frsize
    write = op=='rotate'
    with closing(sqlite3.connect(DB.as_uri()+('?mode=rw' if write else '?mode=ro'), uri=True, timeout=.25)) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        if write:
            db.execute('PRAGMA synchronous=FULL')
            db.execute('PRAGMA max_page_count=16384')
            report = rotate(db, ARCHIVES, free)
        else:
            db.execute('PRAGMA query_only=ON')
            report = summary(db, ARCHIVES, free)
        print(json.dumps(report),flush=True)
        if op=='ready':
            require(report['guards'] and max(report['hostRows'],report['applicationRows'])<4800
                    and free()>=MIN_SPACE, 'rotation not ready')


if __name__=='__main__':
    try:
        main(*sys.argv[1:])
    except Exception as exc:
        sys.exit('E031 rotation check failed: '+(str(exc) if type(exc)==ValueError else type(exc).__name__))
