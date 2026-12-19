"""The fixed, read-only B projection. Only a validated application sequence crosses SSH."""
from contextlib import closing, contextmanager
from pathlib import Path
import hashlib
import json
import os
import re
import sqlite3
import stat
import sys

RELEASE = "e038-d7ab1f6d10314276799f3974"
INSTALL = "vite-ai-production-a"
DB = Path("/srv/mily-platform-e025/instance/receiver.sqlite")
PLAN = dict(serviceUnit="viteai-product.service", healthProfile="product-v1", taskKey="approval-notice",
            ttlMs=180000, heartbeatTtlMs=180000, successTtlMs=3600000, maxBacklog=10, maxPendingAgeSeconds=300)


def require(ok):
    if not ok:
        raise ValueError("invalid_evidence")


def integer(n):
    require(type(n) is int and 0 <= n < 2**53)
    return n


def sequence(text):
    require(re.fullmatch("[1-9][0-9]{0,15}", text))
    return integer(int(text))


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def parse(raw):
    require(0 < len(raw) <= 4096)
    item = json.loads(raw, object_pairs_hook=unique)
    require(type(item) is dict)
    return item


def task(t, *, pilot=True):
    require(type(t) is dict and set(t) == {"schema_version","task_key","observed_at","last_heartbeat_at",
                                           "last_success_at","backlog","oldest_pending_age_seconds"})
    require(integer(t["schema_version"]) == 1 and t["task_key"] == "approval-notice" and t["last_success_at"] is None)
    start, beat = integer(t["observed_at"]), integer(t["last_heartbeat_at"])
    n, age = integer(t["backlog"]), integer(t["oldest_pending_age_seconds"])
    require(start > 1600000000000 and -5000 <= start-beat < (60000 if pilot else PLAN["heartbeatTtlMs"]) and (n or age == 0))
    return start, beat


def validate(b, seq):
    require(set(b) == {"format","releaseId","business","environment","installation","applicationSequence",
                       "applicationObservedMs","applicationReceivedMs","taskError","task"})
    require(integer(b["format"]) == 1 and b["releaseId"] == RELEASE and b["installation"] == INSTALL and
            b["business"] == "vite-ai" and b["environment"] == "production" and b["taskError"] == "ok" and
            integer(b["applicationSequence"]) == seq > 0)
    start, beat = task(b["task"])
    obs, received = integer(b["applicationObservedMs"]), integer(b["applicationReceivedMs"])
    require(start <= obs < start+180000 and obs-5000 <= received < start+180000 and -5000 <= received-beat < 180000)
    return b


@contextmanager
def reader(path):
    require(path.resolve(strict=True) == path)
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1 and not info.st_mode & 0o077)
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 65536)
        yield db


def application(row,seq):
    stream,observed,received,digest,raw,plan = row
    require(parse(plan) == PLAN and hashlib.sha256(raw.encode()).hexdigest() == digest)
    body = parse(raw)
    require(set(body) == {"schema_version","stream_id","sequence","observed_at","values"} and
            integer(body["schema_version"]) == 1 and integer(body["sequence"]) == seq > 0 and
            integer(body["observed_at"]) == observed and body["stream_id"] == stream and re.fullmatch("[a-f0-9]{32}",stream))
    v = body["values"]
    require(v["healthProfile"] == PLAN["healthProfile"] and v["service"]["unit"] == PLAN["serviceUnit"])
    return v


def project(path, seq):
    require(integer(seq) > 0)
    with reader(path) as db:
        # A sequence is unique only within a stream. Reject two streams instead of picking the newest.
        rows = db.execute("""SELECT a.stream,a.observed,a.received,a.digest,a.body,p.body
            FROM installations i JOIN application_plans p ON p.installation=i.id
            JOIN application_samples a ON a.installation=i.id
            WHERE i.id=? AND i.business=? AND i.environment=? AND i.enabled=1 AND a.sequence=? LIMIT 2""",
            (INSTALL,"vite-ai","production",seq)).fetchall()
    if not rows:
        raise ValueError("not_found")
    if len(rows) != 1:
        raise ValueError("ambiguous")
    v = application(rows[0],seq)
    observed,received = rows[0][1:3]
    require(v["live"] == {"state":"pass","reason":"ok"} and v["taskError"] == "ok")
    return validate(dict(format=1, releaseId=RELEASE, installation=INSTALL, business="vite-ai", environment="production",
                         applicationSequence=seq, applicationObservedMs=observed, applicationReceivedMs=received,
                         taskError="ok", task=v["task"]),seq)


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 2 and os.geteuid() != 0)
        data = project(DB, sequence(sys.argv[1]))
    except ValueError as e:
        data = {"error": str(e) if str(e) in ("not_found","ambiguous") else "invalid_evidence"}
    except Exception:
        data = {"error":"read_failed"}
    print(json.dumps(data, separators=(",",":")))
