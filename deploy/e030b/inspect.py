"""Fixed read-only, non-root B preflight. Never return account names or credential data."""
from contextlib import closing
import json
import os
from pathlib import Path
import pwd
import sqlite3

BASE = Path('/srv/mily-platform-e025/instance')
SCOPE = ('vite-ai', 'production')


def inspect(base):
    def connect(name):
        path = base / (name + '.sqlite')
        s = path.lstat()
        if (path.resolve(strict=True) != path or not path.is_file() or s.st_nlink != 1
                or s.st_uid != os.getuid() or s.st_mode & 0o077):
            raise ValueError('Unexpected instance file')
        db = sqlite3.connect(path.as_uri()+'?mode=ro', uri=True, timeout=1)
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        return closing(db)
    with connect('identity') as db:
        grant = db.execute("""SELECT 1 FROM grants g JOIN users u ON u.subject=g.subject
            WHERE g.business_id=? AND g.environment=? AND u.enabled=1 LIMIT 1""", SCOPE).fetchone()
    with connect('receiver') as db:
        item = db.execute("""SELECT i.id,i.ttl,p.body FROM installations i JOIN application_plans p
            ON p.installation=i.id WHERE i.business=? AND i.environment=? AND i.enabled=1""", SCOPE).fetchone()
        if not grant or not item or item[:2] != ('vite-ai-production-a',180000):
            raise ValueError('Missing E029 production grant or installation')
        plan = json.loads(item[2])
        if (plan['serviceUnit'],plan['taskKey'],plan['healthProfile'],plan['ttlMs']) != (
                'viteai-product.service','approval-notice','product-v1',180000):
            raise ValueError('Unexpected E029 application plan')
        counts = [db.execute('SELECT count(*) FROM '+table+' WHERE installation=?',(item[0],)).fetchone()[0]
                  for table in ('samples','application_samples')]
    return dict(scope='vite-ai/production',hostRows=counts[0],applicationRows=counts[1],health='unknown')


if __name__ == '__main__':
    if os.getuid() != pwd.getpwnam('mily-platform').pw_uid or os.getuid() == 0:
        raise SystemExit('Service user required')
    print(json.dumps(inspect(BASE)))
