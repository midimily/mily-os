"""No production entrypoint. Only signed-stack synthetic fixtures in a networkless Linux guest."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import tarfile
import time


def elapsed(start):
    return round((time.monotonic()-start)*1000)


def exercise(root, release, tls, src, worker, base, lab, full, account, token, cookie, extra, event, usage, build):
    assert __debug__ and root == Path('/lab') == Path.cwd() and os.getuid()==1000
    assert {p.name for p in Path('/sys/class/net').iterdir()}=={'lo'}
    assert event['restoreVerified'] and not event['started'] and event['archivesVerified']==2
    service = worker.load(worker.HERE/'instance.py')
    migration = worker.load(release/'migrate.py')
    job = service.job_dir(src.parent,event['transaction'])
    old = job/'previous'
    assert service.inventory(old)==migration.obj(job/'before.json')
    old_hash = service.inventory(src)
    cold = base.load('crypt','crypt.py')
    isolated = root/'isolated'
    started = time.monotonic()
    shutil.copytree(old,isolated,symlinks=True)
    assert service.inventory(isolated)==migration.obj(job/'before.json')
    seed = json.loads(subprocess.check_output([release/'bin/node','fixture.mjs','seed'],timeout=40))
    clean = Path(seed['resources'])/'platform.sqlite'
    # Replace the entire extension directory, including the old activation.
    (isolated/'resources').rename(root/'unrestored')
    (isolated/'resources').mkdir(mode=0o700)
    shutil.copyfile(clean,isolated/'resources/platform.sqlite')
    for file,sql in [('identity','UPDATE sessions SET revoked=1; UPDATE tickets SET consumed=1;'),
                     ('receiver','UPDATE installations SET enabled=0;')]:
        with closing(sqlite3.connect(isolated/(file+'.sqlite'))) as db:
            db.executescript(sql)
    assert worker.test_state(isolated)['test']=='disabled'
    if (isolated/'resources-production').exists():
        worker.isolate_production(isolated)
    service.validate(migration,isolated,release)
    inventory = service.inventory(isolated)
    # A bounded authenticated fixture, with external references supplied separately.
    files = {'instance/'+n:isolated/n for n,value in inventory.items() if not value.startswith('link:')}
    files.update({'archives/'+name:path for name,path in worker.archive_set(job/'archives').items()})
    files.update({'archives.json':job/'archives.json','costs/cost.sqlite':Path(seed['costs'])/'cost.sqlite'})
    assert all(not p.is_symlink() for p in files.values())
    plain = root/'fixture.tar'
    with tarfile.open(plain,'x') as out:
        for path,p in files.items():
            out.add(p,arcname=path,recursive=False)
    key = secrets.token_bytes(32)
    sealed = root/'sealed'
    assert cold.crypt(release,'seal',plain,sealed,key)==0
    pin = service.digest(sealed)
    replica = Path('/tmp/replica')
    assert replica.parent.stat().st_dev!=root.stat().st_dev
    shutil.copyfile(sealed,replica)
    assert service.digest(replica)==pin
    plain.unlink()
    sealed.unlink()
    rejected = root/'refused'
    assert cold.crypt(release,'open',replica,rejected,secrets.token_bytes(32))!=0 and not rejected.exists()
    broken = root/'damaged'
    broken.write_bytes(replica.read_bytes()[:-1])
    assert cold.crypt(release,'open',broken,rejected,key)!=0 and not rejected.exists()
    transfer_ms = elapsed(started)
    # Restore a separate tree from the second filesystem. Keep the original stopped.
    with migration.stopped(src):
        start = time.monotonic()
        retrieved = root/'retrieved'
        recovered = root/'retrieved.tar'
        assert service.digest(replica)==pin and cold.crypt(release,'open',replica,recovered,key)==0
        retrieved.mkdir(mode=0o700)
        with tarfile.open(recovered,'r:') as archive:
            members = archive.getmembers()
            assert len(members)==len(files) and {m.name for m in members}==files.keys()
            assert all(m.isfile() or m.isdir() for m in members)
            archive.extractall(retrieved,filter='data')
        dest = retrieved/'instance'
        for name in ('tls-key.pem','tls-cert.pem'):
            (dest/name).symlink_to(tls/name)
        assert service.inventory(dest)==inventory
        assert worker.verify_archives(service,migration,retrieved)[0]==2
        assert service.digest(retrieved/'archives.json')==service.digest(job/'archives.json')
        costs=json.loads(subprocess.check_output([release/'bin/node','fixture.mjs','verify',seed['pin']],timeout=40))
        assert costs['pending'] and costs['remainingNanoUsd']==9992260000
        usage.OUT.unlink()
        usage.export(retrieved/'costs/cost.sqlite',usage.OUT)
        with closing(sqlite3.connect(dest/'resources/platform.sqlite')) as db:
            assert db.execute('SELECT count(*) FROM e033_roles').fetchone()==(0,)
            assert db.execute('SELECT count(*) FROM e033_pulse').fetchone()==(0,)
            assert db.execute('SELECT count(*) FROM e033_latest').fetchone()==(2,)
        if 'resources-production/platform.sqlite' in event['verifiedDatabases']:
            assert not (dest/'resources-production/activation.json').exists()
            with closing(sqlite3.connect(dest/'resources-production/platform.sqlite')) as db:
                assert db.execute('SELECT count(*) FROM e033_roles').fetchone()==(0,)
                assert db.execute('SELECT count(*) FROM e033_latest').fetchone()==(1,)
                assert db.execute('SELECT points FROM e033_usage').fetchone()==(1,)
                print(json.dumps(dict(productionGrantDisabled=True,retainedPilotPoints=1)))
        with closing(sqlite3.connect(dest/'receiver.sqlite')) as db:
            assert not db.execute('SELECT 1 FROM installations WHERE enabled!=0').fetchone()
            # Only a newly issued fixture token can advance the two v1 channels.
            new_token='mi_'+secrets.token_urlsafe(32)
            with db:
                assert db.execute("""UPDATE installations SET enabled=1,token_hash=?
                    WHERE id='vite-ai-production-a' AND business='vite-ai' AND environment='production'""",
                    (hashlib.sha256(new_token.encode()).hexdigest(),)).rowcount==1
        service.validate(migration,dest,release)
        positions=event['lastReceived']
        assert positions['host']['sequence']==positions['application']['sequence']==18
        def resumed(api,session,ready):
            assert ready['buildId']==build
            # With activation absent E042 does not mount the v2 handlers.
            # The default browser handler first rejects a non-browser caller.
            code,_,refusal=api('/v2/plans/active',collector=True,extra=extra)
            assert code==403 and json.loads(refusal)=={'error':'same_origin_required'}, ('unexpected v2 route',code)
            assert api('/v2/plans/active',cookie=session)[0]==404
            assert api('/monitor/api/businesses/vite-ai/test/resources',cookie=session)[0]==404
            def read(path):
                status,_,body=api('/monitor/api/'+path,cookie=session)
                assert status==200
                return json.loads(body)
            costs=read('platform/ai-usage')
            assert costs['pending'] and costs['periods'][0]['remaining']==9992260000
            path='businesses/vite-ai/production/'
            history=read(path+'trends/1h')['groups'][0]['series'][4]['points']
            assert sum(p['count'] for p in history if p)==18
            assert read(path+'diagnostics')['diagnosis']['mode']=='local'
            for channel,values in full.values(19):
                route='/collector/v1/'+channel
                sample=dict(schema_version=1,stream_id='b'*32,sequence=19,
                            observed_at=time.time_ns()//1000000,values=values)
                assert api(route,sample,collector=True,extra={'Authorization':'Bearer '+token})[0]==401
                status,_,ack=api(route,sample,collector=True)
                assert status==200 and json.loads(ack)['status']=='stored'
            full.verify_overview(lambda:read(path+'overview'),19)
            return elapsed(start)
        assert cookie
        resume_ms = lab.exercise(dest,tls/'tls-cert.pem',account,new_token,[cookie],on_session=resumed)
        if 'resources-production/platform.sqlite' in event['verifiedDatabases']:
            assert not (dest/'resources-production/activation.json').exists()
            with closing(sqlite3.connect(dest/'resources-production/platform.sqlite')) as db:
                assert db.execute('SELECT count(*) FROM e033_roles').fetchone()==(0,)
                assert db.execute('SELECT count(*) FROM e033_latest').fetchone()==(1,)
                assert db.execute('SELECT points FROM e033_usage').fetchone()==(1,)
                print(json.dumps(dict(productionGrantDisabled=True,retainedPilotPoints=1)))
        with closing(sqlite3.connect(dest/'receiver.sqlite')) as db:
            for table in ('samples','application_samples'):
                assert db.execute('SELECT max(sequence) FROM '+table+' WHERE stream=?',('b'*32,)).fetchone()==(19,)
    assert service.inventory(src)==old_hash and service.inventory(old)==migration.obj(job/'before.json')
    print(json.dumps(dict(exercise='E043',sealedBytes=replica.stat().st_size,sealAndNegativeChecksMs=transfer_ms,
          isolatedResumeMs=resume_ms,retainedBoth=18,resumedBoth=19,login=200,oldCookie=401,oldCollector=401,
          testGrantDisabled=True,testBrowserRoute=404,testCollector=403,archives=2,costHold=True,originalUnchanged=True,
          offsite=False,productionRTO=False)))
