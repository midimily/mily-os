"""Isolated cold recovery from the complete signed-stack instance. No replica process."""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess as sp
import tarfile
import time


def crypt(release,action,source,target,key):
    return sp.run([release/'bin/node','seal.mjs',action,source,target],
                  input=key,timeout=60,stderr=sp.DEVNULL).returncode


def drill(root, src, release, tls, base, resume, fixture=None, *, resource_copy=None):
    m = base.load('migration',release/'migrate.py')
    service = base.load('service',root/'E030B/instance.py')
    service.TLS = tls
    tx = secrets.token_hex(16)
    started = time.monotonic()
    backup = service.offline(m,src.parent,release,tx,'backup','operator')
    assert backup['backupVerified'] and not backup['changed']
    job = service.job_dir(src.parent,tx)
    inventory = m.obj(job/'before.json')
    # The verified local rollback tree stays intact. The cold copy of a newer
    # instance may carry only a quarantined database, never an activation file.
    overlay = {}
    if 'resources' in inventory:
        if not resource_copy or inventory['resources'] != 'dir':
            raise ValueError('Resource backup requires a quarantine step')
        database = 'resources/platform.sqlite'
        frozen = job/'previous'/database
        if inventory.get(database) != service.digest(frozen):
            raise ValueError('Resource backup mismatch')
        clean = resource_copy(frozen, job)
        if clean.resolve() != clean or not clean.is_relative_to(job) or clean == frozen:
            raise ValueError('Invalid resource copy')
        overlay[database] = clean
        inventory = {k:v for k,v in inventory.items() if not k.startswith('resources/')}
        inventory[database] = service.digest(clean)
    # Externally provisioned TLS is referenced, not exported. No links inside the tar.
    plain = job/'instance.tar'
    with tarfile.open(plain,'x') as tar:
        for name,value in inventory.items():
            if not value.startswith('link:'):
                tar.add(overlay.get(name, job/'previous'/name),arcname=name,recursive=False)
    key = secrets.token_bytes(32) if fixture is None else (root/'test.key').read_bytes()
    sealed = job/'sealed'
    assert crypt(release,'seal',plain,sealed,key)==0
    pin = service.digest(sealed)
    # /tmp is a second filesystem (tmpfs) in the isolated guest, not remote storage.
    replica = Path('/tmp')/tx
    assert replica.parent.stat().st_dev!=root.stat().st_dev
    shutil.copyfile(sealed,replica)
    assert service.digest(replica)==pin
    rejected = job/'refused'
    assert crypt(release,'open',replica,rejected,secrets.token_bytes(32))!=0 and not rejected.exists()
    damaged = job/'damaged'
    damaged.write_bytes(replica.read_bytes()[:-1])
    assert crypt(release,'open',damaged,rejected,key)!=0 and not rejected.exists()
    if fixture is not None:
        # Synthetic test harness state travels separately from the vault object.
        # Never put a live session, key, or collector password in a backup tar.
        m.write(job/'fixture',dict(**fixture,inventory=inventory,pin=pin))
        assert crypt(release,'seal',job/'fixture',root/'fixture.enc',key)==0
        shutil.copyfile(replica,root/'vault.enc')
        print(json.dumps(dict(event='export',files=len(inventory),bytes=replica.stat().st_size)))
        return
    with m.stopped(src):
        resume(*restore(service,m,release,tls,replica,inventory,key))
    print(json.dumps(dict(event='cold',files=len(inventory),sealedBytes=replica.stat().st_size,
          elapsedSec=round(time.monotonic()-started,2),wrongKeyRejected=True,truncationRejected=True,
          oldCookieRejected=True,oldTokenRejected=True,remoteCopy=False,hotStandby=False)))


def restore(service,m,release,tls,replica,inventory,key):
    recovered=release.parent/'recovered.tar'
    dest=release.parent/'cold-instance'
    assert crypt(release,'open',replica,recovered,key)==0
    dest.mkdir(mode=0o700)
    with tarfile.open(recovered,'r:') as tar:
        assert all(e.isdir() or e.isfile() for e in tar)
        tar.extractall(dest,filter='data')
    for name in ['tls-cert.pem','tls-key.pem']:
        (dest/name).symlink_to(tls/name)
    assert service.inventory(dest,durable=True)==inventory
    service.validate(m,dest,release)
    # Work only on the private candidate. Invalidate replayable capabilities.
    with closing(sqlite3.connect(dest/'identity.sqlite')) as db:
        with db:
            db.execute('UPDATE tickets SET consumed=1')
            db.execute('UPDATE sessions SET revoked=1')
    token='mi_'+secrets.token_urlsafe(32)
    with closing(sqlite3.connect(dest/'receiver.sqlite')) as db:
        with db:
            db.execute('UPDATE installations SET enabled=0')
            changed=db.execute("""UPDATE installations SET enabled=1,token_hash=?
                WHERE id='vite-ai-production-a' AND business='vite-ai' AND environment='production'""",
                (hashlib.sha256(token.encode()).hexdigest(),))
            assert changed.rowcount==1
    service.validate(m,dest,release)
    return dest,token


def import_copy(root,release,tls,base):
    service=base.load('service',root/'E030B/instance.py')
    service.TLS=tls
    m=base.load('migration',release/'migrate.py')
    key=(root/'test.key').read_bytes()
    assert crypt(release,'open',root/'fixture.enc',root/'fixture',key)==0
    fixture=m.obj(root/'fixture')
    replica=root/'vault.enc'
    assert service.digest(replica)==fixture['pin']
    dest,token=restore(service,m,release,tls,replica,fixture['inventory'],key)
    return dest,token,fixture
