"""Run only as mily-platform. Never change the live v1 databases or print a credential."""
from contextlib import closing
import gzip
import hashlib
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


def directory(src, name='resources'):
    folder = src/name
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


def pilot(src, action, payload, service, migration):
    def invoke(stage=None):
        cmd=[ROOT/'bin/node',HERE/'pilot.mjs',action,src]
        if stage:
            cmd.append(stage)
        result=subprocess.run(cmd,input=payload,stdout=subprocess.PIPE,timeout=30,check=True)
        return json.loads(result.stdout)
    if action=='production-status' or action.startswith('validate-'):
        return invoke()
    with migration.stopped(src), tempfile.TemporaryDirectory(dir=BASE,prefix='e045-switch-') as tmp:
        folder=directory(src,'resources-production')
        stage=Path(tmp)/'resources-production'
        state=invoke(stage)
        require(directory(Path(tmp),'resources-production')==stage,'Incomplete production registry')
        for p in stage.iterdir():
            service.sync(p)
        service.sync(stage)
        if folder:
            service.exchange(stage,folder)
        else:
            stage.rename(src/'resources-production')
            service.sync(src)
        return state


def isolate_production(dest,name='resources-production'):
    folder=directory(dest,name)
    if not folder:
        return
    (folder/'activation.json').unlink(missing_ok=True)
    with closing(sqlite3.connect(folder/'platform.sqlite')) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        with db:
            db.execute('DELETE FROM e033_roles')
        require(not db.execute('SELECT 1 FROM e033_roles').fetchone(),'Restored production role still active')


# E031 keeps up to ten private compressed batches per channel outside the instance.
# Only copy bounded compressed bytes during the stop. Decode later in the isolated drill.
def archive_set(folder):
    private(folder,True)
    items={}
    counts={'host':0,'application':0}
    for file in folder.iterdir():
        match=re.fullmatch(r'(host|application)-([a-f0-9]{64})\.json\.gz',file.name)
        require(match and 0<private(file).stat().st_size<=5*1024**2, 'Unexpected E031 archive')
        counts[match[1]]+=1
        require(counts[match[1]]<=10,'Too many E031 archives')
        items[file.name]=file
    return items


def capture_archives(service,migration,tx):
    folder=BASE/'e031-vite-ai-production'
    job=service.job_dir(BASE,tx)
    files=archive_set(folder) if os.path.lexists(folder) else {}
    size=sum(path.stat().st_size for path in files.values())
    require(shutil.disk_usage(BASE).free>size+128*1024**2,'Insufficient archive space')
    dest=job/'archives'
    dest.mkdir(mode=0o700)
    hashes={}
    for name,path in files.items():
        target=dest/name
        shutil.copyfile(path,target)
        service.sync(target)
        hashes[name]=service.digest(target)
        require(hashes[name]==service.digest(path),'Archive changed during copy')
    service.sync(dest)
    migration.write(job/'archives.json',hashes)
    service.sync(job)
    return len(files)


def verify_archives(service,migration,job):
    index=job/'archives.json'
    if not os.path.lexists(index):
        require(not os.path.lexists(job/'archives'),'Missing archive manifest')
        return None,None  # legacy instance, insufficient for a paired cold seal
    hashes=migration.obj(private(index))
    files=archive_set(job/'archives')
    require(isinstance(hashes,dict) and hashes.keys()==files.keys(),'Incomplete E031 batch inventory')
    for name,path in files.items():
        require(service.digest(path)==hashes[name],'E031 compressed file changed')
        with gzip.open(path,'rb') as fp:
            raw=fp.read(4*1024**2)
        require(len(raw)<4*1024**2 and hashlib.sha256(raw).hexdigest()==name.split('-')[1][:64],
                'E031 archive data mismatch')
        batch=json.loads(raw)
        require(batch['format']==1 and batch['scope']=='vite-ai/production'
                and batch['installation']=='vite-ai-production-a' and batch['channel']==name.split('-')[0]
                and batch['columns']==['stream','sequence','observed','received','digest','body']
                and len(batch['rows'])==720,'Wrong E031 archive scope or size')
        for stream,seq,observed,received,digest,body in batch['rows']:
            require(hashlib.sha256(body.encode()).hexdigest()==digest,'Invalid archived sample')
            sample=json.loads(body)
            require((sample['stream_id'],sample['sequence'],sample['observed_at'])==(stream,seq,observed),
                    'Invalid archived metadata')
    return len(files),service.digest(index)


def restore_check(tx, service, migration):
    # Verify a private backup and actually reconstruct it in an isolated scratch
    # tree. No swap, launch, credential reuse or rewind of production traffic.
    job = private(service.job_dir(BASE, tx), True)
    saved = private(job/'previous', True)
    expected = migration.obj(job/'before.json')
    require(service.inventory(saved)==expected, 'Backup changed')
    archives,archive_digest=verify_archives(service,migration,job)
    inventory=hashlib.sha256(json.dumps([service.digest(job/'before.json'),archive_digest]).encode()).hexdigest()
    last={}
    require(shutil.disk_usage(BASE).free>sum(p.stat().st_size for p in saved.rglob('*') if not p.is_symlink())
            +128*1024**2,'Insufficient rehearsal space')
    verified=[]
    with tempfile.TemporaryDirectory(dir=BASE, prefix='e034-restore-') as tmp:
        dest = Path(tmp)/'isolated'
        shutil.copytree(saved, dest, symlinks=True)
        require(service.inventory(dest)==expected, 'Restore inventory mismatch')
        service.validate(migration, dest, ROOT)
        for name in ('identity.sqlite','monitoring.sqlite','receiver.sqlite','trends.sqlite','resources/platform.sqlite','resources-production/platform.sqlite','resources-bot/platform.sqlite'):
            if name not in expected and name.startswith(('trends','resources/','resources-production/','resources-bot/')):
                continue
            file=private(dest/name)
            with closing(sqlite3.connect(file.as_uri()+'?mode=ro',uri=True,timeout=1)) as db:
                db.execute('PRAGMA trusted_schema=OFF')
                require(db.execute('PRAGMA quick_check').fetchall()==[('ok',)], 'Damaged isolated database')
                require(db.execute('PRAGMA foreign_key_check').fetchone() is None,'Invalid isolated references')
            verified.append(name)
        with closing(sqlite3.connect((dest/'receiver.sqlite').as_uri()+'?mode=ro',uri=True)) as db:
            db.execute('PRAGMA trusted_schema=OFF')
            for channel,table in [('host','samples'),('application','application_samples')]:
                row=db.execute('SELECT sequence,received FROM '+table+' WHERE installation=? ORDER BY received DESC,rowid DESC LIMIT 1',
                               ('vite-ai-production-a',)).fetchone()
                last[channel]=dict(sequence=row[0],receivedAt=row[1]) if row else None
        for file, sql in [('identity', 'UPDATE sessions SET revoked=1; UPDATE tickets SET consumed=1;'),
                          ('receiver', 'UPDATE installations SET enabled=0;')]:
            with closing(sqlite3.connect(dest/(file+'.sqlite'))) as db:
                db.execute('PRAGMA trusted_schema=OFF')
                db.executescript(sql)
                queries=['SELECT 1 FROM sessions WHERE revoked!=1','SELECT 1 FROM tickets WHERE consumed!=1'] if file=='identity' else ['SELECT 1 FROM installations WHERE enabled!=0']
                require(all(db.execute(q).fetchone() is None for q in queries),'Isolated credentials still active')
        if directory(dest):
            (dest/'resources/activation.json').unlink(missing_ok=True)
            control('disable-test', b'', dest/'resources')
            require(test_state(dest)['test']=='disabled', 'Unexpected restored authorization')
        isolate_production(dest)
        isolate_production(dest,'resources-bot')
        service.validate(migration, dest, ROOT)
        require(service.inventory(saved)==expected, 'Backup changed while restoring')
        return dict(transaction=tx, restoreVerified=True, isolated=True, started=False, dataRestored=False,
                    inventory=inventory,verifiedDatabases=verified,archivesVerified=archives,lastReceived=last,credentials='sessions_tickets_and_collectors_disabled',
                    backupAtMs=(job/'before.json').stat().st_mtime_ns//1000000)


def summarize(samples, now, minutes):
    start=now//60000-minutes+1
    rows=[row for row in samples if start<=row['at']//60000<=now//60000]
    def stats(name):
        values=[r[name] for r in rows if type(r.get(name))==int and r[name]>=0]
        if not values:
            return None
        return dict(samples=len(values),first=values[0],last=values[-1],min=min(values),max=max(values),
                    delta=values[-1]-values[0] if len(values)>1 else None)
    def recent(key):
        return sum(type(r.get(key))==int and 0<=r['at']-r[key]<180000 for r in rows)
    stamps=[start-1]+[r['at']//60000 for r in rows]+[now//60000+1]
    return dict(minutes=minutes,samples=len(rows),missingMinutes=minutes-len(rows),
                longestGapMinutes=max(b-a-1 for a,b in zip(stamps,stamps[1:])),
                processChanges=sum(a['run']!=b['run'] for a,b in zip(rows,rows[1:])),
                pressureSamples=sum(r['pressure'] is True for r in rows),
                recentHostSamples=recent('lastHost'),recentApplicationSamples=recent('lastApplication'),
                archiveFiles=stats('archiveFiles'),
                bytes={key:stats(key) for key in ('memory','webRss','swap','available','free','receiver','resources','history')})


def arrival_gaps(window, cutoff):
    # Only compare gaps ending in this window. A previous run can never
    # provide the history of the new one. Older E038 rows lack this field.
    latest = dict(host=None,application=None)
    if not any('arrivalGaps' in row for row in window):
        return dict(resolution='minute_samples', **latest)
    if len({r['run'] for r in window})!=1:
        return dict(resolution='partial', **latest)
    for row in window:
        data = row.get('arrivalGaps')
        if type(data) is not dict or data.get('clockFault') is not False:
            return dict(resolution='partial', **latest)
        for channel,stamp in [('host','lastHost'),('application','lastApplication')]:
            if channel not in data:
                return dict(resolution='partial', **latest)
            event = data[channel]
            if event is None:
                if latest[channel] is not None:
                    return dict(resolution='partial', **latest)
                continue
            if type(event) is not dict:
                return dict(resolution='partial', **latest)
            end,span = event.get('endMs'),event.get('durationMs')
            if not (type(end) is int and type(span) is int and type(row.get(stamp)) is int
                    and 180000<=span<end<=row[stamp]<=row['at']):
                return dict(resolution='partial', **latest)
            old=latest[channel]
            if old and (end<old['endMs'] or (end==old['endMs'] and span!=old['durationMs'])):
                return dict(resolution='partial', **latest)
            if end>=cutoff:
                latest[channel]=dict(endMs=end,durationMs=span)
    return dict(resolution='committed_arrivals', **latest)


def continuity(rows, now):
    # Full elapsed 24 hours, one process, both streams progressing. Report
    # observations only. Rotation and deployment acceptance are independent.
    day=86400000
    prior=next((i for i in range(len(rows)-1,-1,-1) if rows[i]['at']<=now-day),None)
    if prior is None:
        return dict(state='insufficient',elapsedMs=now-rows[0]['at'] if rows else None,
                    arrivalGaps=arrival_gaps(rows,now-day))
    window=rows[prior:]
    gaps=[b['at']-a['at'] for a,b in zip(window,window[1:])]+[now-window[-1]['at']]
    reasons=[]
    if max(gaps)>90000 or min(gaps)<0:
        reasons.append('sampling_gap')
    if len({r['run'] for r in window})!=1:
        reasons.append('process_changed')
    if any(r['pressure'] or r['memory'] is None or r['receiver'] is None for r in window):
        reasons.append('pressure_or_missing_metrics')
    arrivals=arrival_gaps(window,now-day)
    if arrivals['resolution']=='partial':
        reasons.append('arrival_history_partial')
    for key,channel in [('lastHost','host'),('lastApplication','application')]:
        if arrivals[channel] or any(type(r.get(key))!=int or not 0<=r['at']-r[key]<180000 for r in window):
            reasons.append(key+'_gap')
    return dict(state='incomplete' if reasons else 'observed',samples=len(window),arrivalGaps=arrivals,
                elapsedMs=now-window[0]['at'],maxGapMs=max(gaps),reasons=reasons)


def trend_report(src, now):
    # Fixed local source. No path, SQL, or arbitrary report parameters from the caller.
    path=src/'trends.sqlite'
    if not os.path.lexists(path):
        return dict(state='unavailable',capacityValidated=False)
    require(private(path).stat().st_size<=24*1024**2,'Unexpected trend size')
    with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=.3)) as db:
        db.executescript('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN;')
        require(db.execute('PRAGMA user_version').fetchone()==(1,),'Unexpected trend schema')
        rows=[]
        for stamp,body in db.execute('SELECT t,body FROM operating ORDER BY t LIMIT 10081'):
            item=json.loads(body)
            require(stamp==item['at']//60000*60000 and item['at']<=now and len(rows)<10080,'Check sample clock')
            rows.append(item)
        counts=db.execute('SELECT expired,evicted,lost FROM counters WHERE id=1').fetchone()
        require(counts and all(type(v)==int and v>=0 for v in counts),'Check loss counters')
    return dict(state='unavailable' if not rows else 'recent' if 0<=now-rows[-1]['at']<=120000 else 'stale',
                lastSampleMs=rows[-1]['at'] if rows else None,scope='vite-ai/production',
                expiredBins=counts[0],pressureEvictions=counts[1],lostHistoryGroups=counts[2],day=continuity(rows,now),
                windows=[summarize(rows,now,n) for n in (60,1440,10080)],capacityValidated=False)


def run(action, tx, payload):
    service = load(HERE/'instance.py')
    migration = load(ROOT/'migrate.py')
    src = private(private(BASE, True)/'instance', True)
    if action=='bot-status':
        require(not payload, 'Unexpected robot input')
        result=json.loads(subprocess.check_output([ROOT/'bin/node',HERE/'bot-cli.mjs','status',src],
                          input=b'',timeout=35))
        require(result['state'] in ('absent','configured','expired','revoked'), 'Unknown robot state')
        window=result.get('window')
        return dict(state=result['state'],generation=result.get('generation'),issuedAt=result.get('issuedAt'),
                    expiresAt=result.get('expiresAt'),lastReceivedMs=window and window['received'])
    if action in ('production-status','authorize-production','rotate-production','revoke-production',
                  'validate-authorize-production','validate-rotate-production','validate-revoke-production'):
        if action not in ('production-status','revoke-production','validate-revoke-production'):
            with closing(sqlite3.connect(private(src/'identity.sqlite').as_uri()+'?mode=ro',uri=True)) as db:
                require(db.execute("""SELECT 1 FROM grants JOIN users USING(subject) WHERE subject='operator'
                    AND business_id='vite-ai' AND environment='production' AND enabled=1""").fetchone(),
                    'Missing operator production grant')
        return pilot(src,action,payload,service,migration)
    if action=='trends':
        return trend_report(src,int(time.time()*1000))
    if action=='restore-check':
        return restore_check(tx, service, migration)
    if action=='status':
        return test_state(src)
    if action=='backup':
        report=service.offline(migration, BASE, ROOT, tx, 'backup', 'operator')
        return dict(report,archivesCopied=capture_archives(service,migration,tx))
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
