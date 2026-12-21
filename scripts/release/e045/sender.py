"""E045 lab. Input is always a fresh test fixture. No deployed key, network or MySQL."""
import os
from pathlib import Path
import subprocess
import sys


def restrict(event, args):
    if event.startswith(("socket.", "os.system", "os.exec", "os.spawn")):
        raise RuntimeError("offline_only")
    if event.startswith("subprocess.") and not (event == "subprocess.Popen" and
            args[0] == "openssl" and args[1][:4] == ["openssl", "pkeyutl", "-verify", "-pubin"]):
        raise RuntimeError("verification_only")


os.umask(0o077)
sys.addaudithook(restrict)
sys.path.insert(0, str(Path.cwd()))
import sender
import binding


def reply(message):
    print(binding.encode(message).decode("ascii"), flush=True)
    return binding.parse(input())


def refused(fn):
    try:
        fn()
    except (subprocess.CalledProcessError, ValueError):
        return
    raise RuntimeError("expected_rejection")


def install(directory, data):
    directory.mkdir(mode=0o700)
    for name, field in (("grant.json", "grant"), ("collector-token", "collector")):
        with (directory/name).open("x", encoding="ascii") as f:
            f.write(data[field])
    binding.require(set(binding.parse(data["grant"])) == {"approval", "signature"})
    binding.require(binding.sha((directory/"grant.json").read_bytes()) == data["grantSha256"])


cfg = binding.parse(input())
home = Path.cwd()
now = cfg["start"]
first, second, outbox = home/"first", home/"second", home/"outbox"
install(first, cfg["envelope"])
# The stock v1.8 key MUST reject our throwaway grant. Only the isolated module's
# trust input changes for the positive replay. No change to packaged files.
refused(lambda: sender.credentials(first))
lab = home/"lab"
lab.mkdir(mode=0o700)
manifest = (home/"manifest.json").read_bytes()
if "priorPem" in cfg:
    # A signature failure alone would not prove the file pins. Each
    # substitution must fail as a value error before running OpenSSL.
    binding.ROOT = lab
    original = (home/"operator.pem").read_bytes()
    previous = cfg["priorPem"].encode("ascii")
    binding.require(binding.sha(original) == binding.OPERATOR and previous != original)
    for key, contents in [(previous, manifest), (original, manifest+b" ")]:
        (lab/"operator.pem").write_bytes(key)
        (lab/"manifest.json").write_bytes(contents)
        try:
            binding.verify(binding.parse(cfg["envelope"]["grant"]),cfg["envelope"]["collector"],now)
        except ValueError:
            continue
        raise RuntimeError("expected_pin_rejection")
(lab/"manifest.json").write_bytes(manifest)
(lab/"operator.pem").write_text(cfg["labPem"], encoding="ascii")
binding.ROOT = lab
binding.OPERATOR = binding.sha((lab/"operator.pem").read_bytes())
auth, token, _ = sender.credentials(first)
grant = binding.parse(cfg["envelope"]["grant"])
binding.verify(grant, token, now)
rejected = []


def deny(name, patch=None, *, envelope=None, at=now, supplied=token):
    candidate = dict(grant, approval={**grant["approval"], **(patch or {})}, **(envelope or {}))
    try:
        binding.verify(candidate, supplied, at)
    except ValueError:
        # Do not count a failed OpenSSL signature as a scope validation.
        rejected.append(name)
        return
    raise RuntimeError("expected_claim_rejection")


deny("expired", at=auth["expiresAt"])
deny("future", at=auth["issuedAt"]-1)
deny("excessiveLifetime", {"expiresAt": auth["issuedAt"]+30*86400000+1})
deny("test", {"environment": "test"})
deny("resource", {"resources": ["approval-notice"]})
deny("project", {"businessId": "other"})
deny("install", {"installationId": "other"})
deny("manifest", {"manifestSha256": "0"*64})
deny("offline", {"planRevision": binding.sha(b"vite-ai/e039/offline-only")})
deny("audience", {"audience": "other"})
deny("readerEqualsCollector", {"readerDigest": auth["collectorDigest"]})
deny("extraClaim", {"extra": True})
deny("extraEnvelope", envelope={"reader": "forbidden"})
deny("tokenMismatch", supplied="0"*64)
outbox.mkdir(mode=0o700)
queries = 0
session = "1"*32


def read():
    global queries
    queries += 1
    return f"{now}\t{now-15000}\t2\t2\t86\n".encode("ascii")


def transport(body=None):
    result = reply(dict(op="request", now=now, identity=auth["collectorDigest"],
                        body=body.decode("ascii") if body else None))
    if result.get("lost"):
        raise OSError("synthetic_lost_ack")
    if "denied" in result:
        raise binding.Rejected(result["denied"])
    return result


def tick(guard=lambda _: None):
    return sender.tick(outbox, auth, session, "boot", read, transport, guard, lambda: now, lambda: now)


binding.require(tick(lambda _: "storage")["event"] == "pressure" and queries == 0)
for i in range(288):
    now = cfg["start"] + i*300000
    if i == 1:
        envelope = reply(dict(op="rotate"))
        install(second, envelope)
        auth, rotated, _ = sender.credentials(second)
        binding.require(rotated != token and auth["planRevision"] == grant["approval"]["planRevision"])
        session = "2"*32
    result = tick()
    if i == 0:
        binding.require(result["event"] == "retry" and result["queued"] == 1)
    else:
        binding.require(result["ackSeq"] == i+1 and result["queued"] == 0 and not result["halt"])
    binding.require(tick()["event"] == "not_due" and queries == i+1)

# The first ACK was lost. Of 289 POST attempts only 288 were confirmed to A.
binding.require(result["confirmed"] == 288 and result["extra"] == 1)
binding.require(reply(dict(op="revoke")) == {"revoked": True})
now += 300000
binding.require(tick()["halt"] == "denied")
now += 300000
binding.require(tick()["halt"] == "denied" and queries == 288)
print(binding.encode(dict(op="done", queries=queries, queued=result["queued"], rejected=rejected,
                          confirmed=result["confirmed"], halt="denied")).decode("ascii"), flush=True)
