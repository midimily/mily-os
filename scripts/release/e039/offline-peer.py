"""Read the reviewed evidence archive in memory or replay the isolated sender model."""
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import zipfile


def restrict(event, _):
    if event.startswith(("socket.", "subprocess.", "os.system", "os.exec", "os.spawn")):
        raise RuntimeError("offline_only")


def check(ok):
    if not ok:
        raise ValueError("invalid_offline_evidence")


def evidence():
    data = sys.stdin.buffer.read(65537)
    check(len(data) <= 65536)
    names = ["report.json", "batch.json", "E039.md"]
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        check(z.namelist() == names + ["SHA256SUMS"])
        for info in z.infolist():
            check(info.compress_type == zipfile.ZIP_STORED and not info.flag_bits & 1
                  and 0 < info.file_size == info.compress_size <= 8192)
        files = {name: z.read(name) for name in names}
        sums = "".join(hashlib.sha256(raw).hexdigest() + "  " + name + "\n"
                       for name, raw in files.items())
        check(z.read("SHA256SUMS") == sums.encode())
        return [base64.b64encode(files[name]).decode() for name in names[:2]]


def run(start):
    sys.path.insert(0, str(Path.cwd() / "e039"))
    import pilot as p
    peer = p.Peer()
    db = Path.cwd() / "queue"
    db.mkdir(mode=0o700)

    def query(sql):
        check(sql == p.sources.task_sql(p.sources.WX))
        return f"{now}\t{now-25000}\t7\t3\t94\n".encode()

    now = 1797552035000
    example = p.batch(p.sample_from(query, now), "c" * 32, 1)
    check(p.tick(db, start, query, peer)["deferred"] and not peer.calls)
    for i in range(288):
        now = start + i * 300000
        peer.fault = "lost" if i == 0 else None
        if i == 1:
            peer.key_generation += 1
        st = p.tick(db, now, query, peer, enabled=True, read_only=True, pressure=None)
        check(not st["halt"] and st["skipped"] == 0 and st["queued"] == int(i == 0))
    check(peer.usage == {start // 86400000: 288} and st["seq"] == 289)
    check(len(peer.calls) == 289 and len(peer.receipts) == 288)
    return dict(example=hashlib.sha256(example).hexdigest(),
                attempts=[(g, raw.decode()) for g, raw in peer.calls], receipts=peer.receipts)


if __name__ == "__main__":
    sys.addaudithook(restrict)
    print(json.dumps(evidence() if sys.argv[1] == "read" else run(int(sys.argv[1]))))
