"""Run as mily-platform on B. No user-supplied database path, SQL, or scope."""
import json
import os
from pathlib import Path
import sqlite3
import sys

DB = Path('/srv/mily-platform-e025/instance/receiver.sqlite')


def inspect(db, minutes, free_bytes, available_mib):
    if minutes not in (15, 60, 1440):
        raise ValueError('Invalid window')
    db.execute('PRAGMA query_only=ON')
    db.execute('BEGIN')
    try:
        if db.execute('PRAGMA user_version').fetchone()[0] != 2:
            raise ValueError('Unsupported receiver')
        row = db.execute("""SELECT i.id,i.ttl,p.body FROM installations i JOIN application_plans p
            ON p.installation=i.id WHERE i.business='vite-ai' AND i.environment='production'
            AND i.enabled=1 AND i.id='vite-ai-production-a'""").fetchone()
        if not row:
            raise ValueError('Missing production installation')
        plan = json.loads(row[2])
        if (row[1],plan['serviceUnit'],plan['healthProfile'],plan['ttlMs'],plan['taskKey']) != (
                180000,'viteai-product.service','product-v1',180000,'approval-notice'):
            raise ValueError('Incompatible production plan')
        streams = [db.execute('SELECT COUNT(*), MAX(received) FROM '+table+' WHERE installation=?',
                              (row[0],)).fetchone() for table in ('samples','application_samples')]
        counts = [entry[0] for entry in streams]
        pages = db.execute('PRAGMA page_count').fetchone()[0]
        free = db.execute('PRAGMA freelist_count').fetchone()[0]
        page_size = db.execute('PRAGMA page_size').fetchone()[0]
    finally:
        db.rollback()
    # E025 sets the 16384-page limit on its own connection. Reserve 128 rows per stream.
    reasons = []
    if max(counts)+minutes+128 > 5000:
        reasons.append('row_capacity')
    if page_size != 4096 or 16384-pages+free < 8*minutes+256:
        reasons.append('page_capacity')
    if min(counts) == 0:
        reasons.append('verify_first_pair')
    if free_bytes < 1024**3 or available_mib < 256:
        reasons.append('platform_pressure')
    return dict(scope='vite-ai/production',minutes=minutes,hostRows=counts[0],applicationRows=counts[1],
                lastHostReceivedMs=streams[0][1],lastApplicationReceivedMs=streams[1][1],
                pagesInUse=pages-free,admitted=not reasons,reasons=reasons,capacityValidated=False)


if __name__ == '__main__':
    try:
        if (os.getuid()==0 or DB.resolve(strict=True)!=DB or DB.stat().st_uid!=os.getuid()
                or DB.stat().st_mode & 0o077 or DB.stat().st_nlink!=1):
            raise ValueError('Unexpected receiver')
        fs = os.statvfs(DB)
        available = next(int(line.split()[1]) for line in Path('/proc/meminfo').read_text().splitlines()
                         if line.startswith('MemAvailable:'))//1024
        db=sqlite3.connect(DB.as_uri()+'?mode=ro',uri=True,timeout=0.15)
        try:
            report=inspect(db,int(sys.argv[1]),fs.f_bavail*fs.f_frsize,available)
        finally:
            db.close()
        print(json.dumps(report))
        sys.exit(0 if report['admitted'] else 2)
    except Exception:
        sys.exit('B capacity unknown. Check E025, production scope, disk and database availability.')
