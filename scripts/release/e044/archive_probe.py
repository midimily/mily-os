"""Read a bounded E031 file sample as mily-platform. No raw archive or journal data leaves B."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

if __name__ != "__main__":
    from notice import DB, INSTALL, integer, reader, require, unique

SCOPE = "vite-ai/production"
CHANNELS = ("host", "application")
MIB = 1024**2


def inventory(folder):
    info = folder.lstat()
    require(folder.resolve(strict=True) == folder and stat.S_ISDIR(info.st_mode)
            and info.st_uid == os.getuid() and not info.st_mode & 0o077)
    entries = {kind: [] for kind in CHANNELS}
    for path in folder.iterdir():
        match = re.fullmatch(r"(host|application)-[a-f0-9]{64}\.json\.gz", path.name)
        info = path.lstat()
        require(match and stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                and info.st_uid == os.getuid() and not info.st_mode & 0o077
                and 0 < info.st_size <= 5*MIB)
        bucket = entries[match[1]]
        require(len(bucket) < 10)
        bucket.append((info.st_mtime_ns, path, info.st_ino, info.st_size))
    for bucket in entries.values():
        bucket.sort()
    return entries


def batch(item, kind, seen):
    mtime, path, ino, size = item
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as fp:
        info = os.fstat(fp.fileno())
        require((info.st_mtime_ns, info.st_ino, info.st_size) == (mtime, ino, size)
                and stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        with gzip.GzipFile(fileobj=fp, mode="rb") as archive:
            raw = archive.read(4*MIB)
    require(len(raw) < 4*MIB and path.name == kind+"-"+hashlib.sha256(raw).hexdigest()+".json.gz")
    data = json.loads(raw, object_pairs_hook=unique)
    require(integer(data["format"]) == 1 and data["scope"] == SCOPE and data["installation"] == INSTALL
            and data["channel"] == kind and data["columns"] == ["stream","sequence","observed","received","digest","body"]
            and type(data["rows"]) is list and len(data["rows"]) == 720)
    for stream, seq, observed, received, digest, body in data["rows"]:
        require(re.fullmatch("[a-f0-9]{32}", stream) and integer(seq) and integer(observed) and integer(received)
                and (stream, seq) not in seen and len(body.encode()) <= 4096
                and hashlib.sha256(body.encode()).hexdigest() == digest)
        sample = json.loads(body, object_pairs_hook=unique)
        require(sample["stream_id"] == stream and integer(sample["sequence"]) == seq
                and integer(sample["observed_at"]) == observed)
        seen.add((stream, seq))


def archives(path, folder):
    before = inventory(folder)
    samples = {}
    # Decompress outside of the SQLite read transaction. Check the latest two files per channel.
    for kind, files in before.items():
        samples[kind] = set()
        for item in files[-2:]:
            batch(item, kind, samples[kind])
    output = {}
    with reader(path) as db:
        db.execute("BEGIN")
        require(db.execute("""SELECT 1 FROM installations WHERE id=? AND business='vite-ai'
            AND environment='production' AND enabled=1 AND ttl=180000""", (INSTALL,)).fetchone() == (1,))
        for kind, files in before.items():
            high = {}
            for stream, seq in samples[kind]:
                high[stream] = max(high.get(stream, 0), seq)
            floors = dict(db.execute("""SELECT stream,last_sequence FROM e031_floor
                WHERE installation=? AND channel=? LIMIT 65""", (INSTALL,kind)))
            require(len(floors) <= 64)
            output[kind] = dict(files=len(files), verifiedRows=len(samples[kind]),
                                latestFileMs=files[-1][0]//1000000 if files else None,
                                matchesFloor=bool(high) and all(floors.get(k) == n for k,n in high.items()))
    require(before == inventory(folder))
    return output


def journal(lines):
    # Input is prefiltered by _SYSTEMD_UNIT on B. Retain only aggregate coverage and event counts.
    result = dict(records=0, oldestMs=None, newestMs=None, summaries=0, archived=0, discarded=0)
    for line in lines:
        require(len(line) <= 16384 and result["records"] < 512)
        record = json.loads(line, object_pairs_hook=unique)
        at = integer(int(record["__REALTIME_TIMESTAMP"])//1000)
        require(at > 0 and (result["newestMs"] or 0) <= at)
        result["records"] += 1
        result["oldestMs"] = result["oldestMs"] or at
        result["newestMs"] = at
        msg = record.get("MESSAGE")
        if not isinstance(msg,str) or not msg.startswith("{"):
            continue
        data = json.loads(msg, object_pairs_hook=unique)
        if data.get("scope") != SCOPE or data.get("guards") is not True or "rotated" not in data:
            continue
        result["summaries"] += 1
        for channel,event in data["rotated"].items():
            require(channel in CHANNELS and event["retired"] == 720 and type(event["archived"]) is bool)
            result["archived" if event["archived"] else "discarded"] += 1
    return result


if __name__ == "__main__":
    try:
        require(os.getuid() != 0 and len(sys.argv) == 1)
        logs = journal(sys.stdin.buffer)
        result = archives(DB, DB.parent.parent/"e031-vite-ai-production")
        print(json.dumps(dict(journal=logs, channels=result)))
    except Exception:
        sys.exit("E044: unable to verify rotation evidence")
