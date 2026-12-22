"""Boot the exact signed app with E031 storage, real login, rotation and rollback in the isolated lab."""
from contextlib import closing
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import subprocess as sp
import sys
import tarfile
import tempfile
import time


def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    result=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


def host():
    here=Path(__file__).resolve()
    root=here.parents[3]
    path=Path(sys.argv[1]).resolve()
    field=load('field',path/'field.py')
    info,_=field.verified()
    old=here.parents[1]/'e030b/linux-smoke.py'
    extras=[(old,'baseline.py'),(here.parents[1]/'e033c/full.py','full.py'),
            (root/'deploy/e031/rotate.py','rotate.py'),(root/'docs/integration/wire/batch.json','batch.json')]
    assert hashlib.sha256((root/'deploy/e031/rotate.py').read_bytes()).hexdigest()=='8b61f700c9d87dda2a92ad997a62255b29d8dce8a22e77a247e98f3c0e51a847'
    with tempfile.TemporaryDirectory() as tmp:
        folder=Path(tmp).resolve()
        with tarfile.open(path/field.ARCHIVE) as archive:
            archive.extractall(folder,filter='data')
        previous=root/('artifacts/e049-platform' if info['releaseId'].startswith('e050-') else 'artifacts/e048-platform' if info['releaseId'].startswith('e049-') else 'artifacts/e047-platform' if info['releaseId'].startswith('e048-') else 'artifacts/e045-platform' if info['releaseId'].startswith('e047-') else 'artifacts/e042-platform' if info['releaseId'].startswith('e045-') else 'artifacts/e038-platform')
        prior=load('prior',previous/'field.py')
        assert prior.verified()[0]['releaseId']==info['from']
        with tarfile.open(previous/prior.ARCHIVE) as archive:
            archive.extractall(folder,filter='data')
        extra=folder/'secret'
        extra.mkdir(mode=0o700)
        raw=sp.check_output(['node',path/'issue.mjs',root/'.local/e034-owner',extra,info['operatorKey']])
        (extra/'approval').write_bytes(raw)
        renewed=folder/'presigned'
        renewed.mkdir(mode=0o700)
        (renewed/'approval').write_bytes(sp.check_output(['node',path/'issue.mjs',
            root/'.local/e034-owner',renewed,info['operatorKey']]))
        drill=sys.argv[2:]==['--e043']
        if drill:
            if info['releaseId'].startswith(('e045-','e047-','e048-','e049-','e050-')):
                sp.run(['node',here.parents[1]/'e045/recovery-fixture.mjs'],cwd=folder,check=True)
            rehearsal=here.parents[1]/'e043'
            sp.run(['node',rehearsal/'build-fixture.mjs',folder/'fixture.mjs'],check=True)
            extras.extend([(rehearsal/'rehearsal.py','rehearsal.py'),
                           (here.parents[1]/'e033c/cold.py','crypt.py'),
                           (here.parents[1]/'e033c/seal.mjs','seal.mjs')])
        (extra/'pace').write_text(str(int(sys.argv[2]) if len(sys.argv)==3 and not drill else 0))
        if (extra/'pace').read_text()=='60':
            # Build an isolated fixture with the same grant generations and timestamps
            # as the reviewed request. The guest checks it again after real writes.
            seed=folder/'seed'
            seed.mkdir(mode=0o700)
            control=['node',path/info['releaseId'][:4].upper()/'control.mjs']
            sp.run([*control,'authorize-test',seed],input=raw,check=True,stdout=sp.DEVNULL)
            draft=folder/'draft.json'
            examples=root/'docs/integration/examples'
            draft.write_bytes(sp.check_output(['node',root/'tools/monitoring-kit/plan-cli.mjs','prepare',
                info['plan'],examples/'vite-ai.manifest.json',examples/'vite-ai.queue-demo.json']))
            review=json.loads(sp.check_output([*control,'review-test',seed],input=draft.read_bytes()))
            change=folder/'change'
            change.mkdir(mode=0o700)
            (change/'approval').write_bytes(sp.check_output(['node',path/'issue.mjs',root/'.local/e034-owner',
                change,info['operatorKey'],draft,review['reviewId']]))
        extras.extend((f,f.relative_to(folder).as_posix()) for f in folder.rglob('*') if f.is_file())
        def phase_input(phase):
            if phase!='new' or (extra/'pace').read_text()!='0':
                return None
            # Grant timestamps use the guest clock. Wait for the Mac to pass
            # the previous commit before signing, without relaxing replay checks.
            guest_ms=int(sp.check_output(['colima','ssh','--profile','mily-os-p0','--','date','+%s%3N']))
            skew=guest_ms-time.time_ns()//1000000
            if abs(skew)>30000: raise RuntimeError('Review isolated guest clock')
            if skew>=0: time.sleep((skew+50)/1000)
            dest=folder/'renewal'
            dest.mkdir(mode=0o700)
            signed=sp.check_output(['node',path/'issue.mjs',root/'.local/e034-owner',dest,info['operatorKey']])
            return signed+b'\n'+(dest/'collector-token').read_bytes()
        load('baseline',old).stage(old,root/'artifacts/e030-overview','qemu-900',here,extras,phase_input=phase_input)


def populate(db,rotation):
    old=int(time.time()*1000)-86400000
    for table in rotation.CHANNELS.values():
        sample=json.loads(db.execute('SELECT body FROM '+table).fetchone()[0])
        def rows():
            for seq in range(1,3601):
                sample.update(stream_id='a'*32,sequence=seq,observed_at=old+seq)
                body=json.dumps(sample,separators=(',',':'))
                yield (rotation.INSTALL,'a'*32,seq,old+seq,old+seq,hashlib.sha256(body.encode()).hexdigest(),body)
        with db:
            db.executemany('INSERT INTO '+table+' VALUES(?,?,?,?,?,?,?)',rows())


def guest():
    root=Path('/lab')
    group=Path('/sys/fs/cgroup')
    phase,memory=sys.argv[1:]
    assert memory=='900' and os.getuid()==1000 and Path.cwd()==root
    assert {p.name for p in Path('/sys/class/net').iterdir()}=={'lo'}
    assert 'VERSION_ID="12"' in Path('/etc/os-release').read_text().splitlines()
    assert [(group/k).read_text().strip() for k in ['memory.max','cpu.max','memory.swap.max','pids.max']]==[
        str(900*1024**2),'100000 100000',str(512*1024**2),'256']
    lab=load('lab','lab.py')
    base=load('baseline','baseline.py')
    full=load('full','full.py')
    rotation=load('rotate','rotate.py')
    release,app,tls,src=base.prepare(root,lab,phase)
    dual=(root/'E049').is_dir() or (root/'E045').is_dir() or (root/'E048').is_dir()
    before,after=('E049','E050') if (root/'E050').is_dir() else ('E048','E049') if (root/'E049').is_dir() else ('E047','E048') if (root/'E048').is_dir() else ('E045','E047') if (root/'E047').is_dir() else ('E042','E045') if dual else ('E038','E042')
    if phase=='new':
        usage=load('usage',after+'/usage.py')
        with closing(sqlite3.connect('example.sqlite')) as con:
            con.execute('CREATE TABLE analysis_cost(day,model,pending,amount,input_rate,output_rate,input,output,limit_input)')
            con.execute("INSERT INTO analysis_cost VALUES(date('now'),'fixture-2026-03-17',0,444000,750,4500,202,65,8192)")
            con.commit()
        usage.export(root/'example.sqlite',usage.OUT)
    if phase=='old':
        app.rename(root/'e025-app')
        (root/before/'app').rename(app)
    elif phase=='new':
        app.rename(root/'prior-app')
        (root/after/'app').rename(app)
    else:
        app.rename(root/after/'app')
        (root/'prior-app').rename(app)
    index=json.loads((root/(after if phase=='new' else before)/'index.json').read_text())
    upgrade=load('upgrade',after+'/upgrade.py')
    worker=load('worker',after+'/worker.py')
    worker.ROOT,worker.BASE=release,src.parent
    def service_module(path):
        mod=load('staged',path)
        mod.TLS=tls
        return mod
    worker.load=service_module
    tx='c'*32
    def work(action,payload=b''):
        return worker.run(action,tx,payload)
    def retention():
        with closing(sqlite3.connect(src/'receiver.sqlite')) as db:
            return rotation.rotate(db,src.parent/'e031-vite-ai-production',lambda:2*1024**3)
    def authorize():
        assert work('backup')['backupVerified']
        assert work('status')['test']=='absent'
        auth=Path('secret/approval').read_bytes()
        assert work('validate',auth)['ok']
        assert work('authorize-test',auth)['test']=='configured'
    account=json.loads(Path('accounts').read_text())['accounts'][0]
    token=Path('token').read_text().strip()
    key='Bearer '+Path('secret/collector-token').read_text()
    api_root='/monitor/api/businesses/vite-ai/'
    extra={'Authorization':key}
    step=int(Path('secret/pace').read_text())
    assert step in (0,60)
    rounds=3 if step else 16
    if phase=='new':
        if dual:
            assert index['productionDefault']=='off' and work('production-status')=={'production':'absent'}
            try:
                work('validate-authorize-production',Path('secret/approval').read_bytes())
            except sp.CalledProcessError:
                assert work('production-status')=={'production':'absent'}
            else:
                raise AssertionError('Accepted test grant as production')
        if step:
            (src/'resources').mkdir(mode=0o700)
            for name in ['platform.sqlite','activation.json']:
                dest=src/'resources'/name
                dest.write_bytes(Path('seed',name).read_bytes())
                dest.chmod(0o600)
            assert work('status')['test']=='configured'
        else:
            fresh,new_key=sys.stdin.buffer.read(4200).split(b'\n')
            assert len(new_key)==64 and work('validate',fresh)['ok']

    previous_sample=0
    def sample_time():
        # This fixture specifically tests advancing observations. If the VM clock
        # goes backward, wait for actual time. Never forge a newer timestamp or
        # relax the readback assertion. Separate ingest tests cover late arrivals.
        nonlocal previous_sample
        stamp=time.time_ns()//1000000
        if stamp<previous_sample:
            gap=previous_sample-stamp
            print(json.dumps(dict(event='fixture_clock_regression',lagMs=gap)))
            if gap>5000: raise RuntimeError('Check isolated clock')
            time.sleep((gap+100)/1000)
            stamp=time.time_ns()//1000000
            assert stamp>=previous_sample,'Persistent isolated clock regression'
        previous_sample=stamp
        return stamp
    def session(api,cookie,ready):
        assert ready['buildId']==index['buildId']
        upgrade.identity_probe()
        print(json.dumps(dict(identityProbe='expected_refusal',phase=phase)))
        def get(name):
            code,_,data=api(api_root+name,cookie=cookie)
            assert code==200
            return json.loads(data)
        def last():
            return next(c['value'] for c in get('production/host')['checks'] if c['checkId']=='uptime')
        previous_pulse=[0]
        def v1(seq):
            for channel,values in full.values(seq):
                sample=dict(schema_version=1,stream_id='b'*32,sequence=seq,observed_at=sample_time(),values=values)
                code,_,ack=api('/collector/v1/'+channel,sample,collector=True)
                assert code==200 and json.loads(ack)['status']=='stored'
            full.verify_overview(lambda:get('production/overview'),seq)
            # A wall-clock correction during HTTPS can temporarily invalidate
            # the sample. Re-read without resending or fabricating evidence.
            observed=last()
            if observed!=seq:
                time.sleep(1.25)
                observed=last()
            assert observed==seq,(observed,seq)
            if phase=='new':
                diagnostic=get('production/diagnostics')
                assert diagnostic['extension'] is None and diagnostic['platform']['pulse']['committedAt']
                assert all(stream['lastStoredAt'] for stream in diagnostic['streams'])
                assert diagnostic['platform']['archive']=={'files':2 if seq>=3 else 0}
                if step:
                    committed=diagnostic['platform']['pulse']['committedAt']
                    if not restart and seq>2:
                        assert committed>previous_pulse[0]
                    previous_pulse[0]=committed
        def v2(batch,status):
            code,_,ack=api('/collector/v2/batches',batch,collector=True,extra=extra)
            assert code==200 and json.loads(ack)['status']==status
            data=get('test/resources')
            if phase=='new':
                delivery=get('test/diagnostics')['extension']
                assert len(delivery['series'])==2 and delivery['utcPoints']['used']>=2
            assert data['health']=='unknown' and data['planRevision']==index['plan']
            assert next(c for c in data['checks'] if c['template']=='ratio.v1')['value']['ratio']==0.85
            selected=next(c for c in data['checks'] if c['template']=='task.v1')['observedAt']
            incoming=batch['events'][0]['sample']['observed_at']
            assert selected==incoming,(batch['sequence'],selected,incoming)
        code,_,html=api('/')
        assert code==200 and hashlib.sha256(html).hexdigest()==json.loads((app/'release.json').read_text())['files']['index.html']
        if phase=='new':
            status,_,body=api('/monitor/api/platform/ai-usage',cookie=cookie)
            assert status==200 and json.loads(body)['periods'][0]['settled']==444000,(status,body[:150])
            assert json.loads(body)['limit']==10000000000 and json.loads(body)['periods'][0]['remaining']==9999556000
            assert get('production/diagnostics')['diagnosis']['mode']=='local'
            assert index['releaseId'].encode() in html and index['builtAt'].encode() in html
        else:
            assert (after.lower()+'-').encode() not in html and index['releaseId'].encode() in html
        assert hashlib.sha256(api('/app.js')[2]).hexdigest()==json.loads((app/'release.json').read_text())['files']['app.js']
        if phase=='old':
            v1(1)
            assert retention()['guards']
            with closing(sqlite3.connect(src/'receiver.sqlite')) as db:
                populate(db,rotation)
        elif phase=='new' and not restart:
            assert last()==1
            previous=get('production/trends/1h')['groups'][0]['series'][4]['points']
            assert sum(p['count'] for p in previous if p)==1, 'E038 history missing before first E042 write'
            assert api('/v2/plans/active')[0]==403  # browser metadata is not a collector
            code,_,data=api('/v2/plans/active',collector=True,extra=extra)
            assert code==200 and json.loads(data)['plan_revision']==index['plan']
            assert api(api_root+'production/resources',cookie=cookie)[0]==404
            batch=json.loads(Path('batch.json').read_text())
            batch['plan_revision']=index['plan']
            task,ratio=[e['sample'] for e in batch['events']]
            ratio['observed_at']=ratio['window_end']=int(time.time()*1000)
            ratio['window_start']=ratio['window_end']-900000
            measurements=[]
            for i in range(rounds):
                if i and step:
                    time.sleep(step)
                started=time.monotonic()
                if i:
                    batch['events']=batch['events'][:1]
                task['observed_at']=task['last_heartbeat_at']=sample_time()
                batch['sequence']=i+1
                v2(batch,'stored')
                if i==1:
                    rotated=retention()
                    assert rotated['guards'] and rotated['archiveFiles']==2
                    assert all(rotated['rotated'][k]=={'retired':720,'archived':True} for k in rotation.CHANNELS)
                v1(i+2)
                measurements.append(dict(at=int(time.time()),ms=round((time.monotonic()-started)*1000),
                    memory=int((group/'memory.current').read_text()),swap=int((group/'memory.swap.current').read_text())))
            Path('batch-retry').write_text(json.dumps(batch))
            print(json.dumps(dict(mixed=rounds,interval=step,archivedPerStream=720,first=measurements[0],
                last=measurements[-1],worstMs=max(m['ms'] for m in measurements))))
        elif phase=='new':
            assert last()==rounds+1
            host=get('production/trends/1h')['groups'][0]['series']
            # E038 already recorded the baseline observation before the switch.
            retained=sum(x['count'] for x in host[4]['points'] if x)
            assert retained==rounds+1, (retained,rounds+1)
            history=get('test/trends/7d')['groups']
            ratio=next(s for g in history for s in g['series'] if s['id']=='ratio')
            assert [p['value'] for p in ratio['points'] if p]==[.85]
            stats=work('trends')
            assert stats['state']=='recent' and stats['windows'][0]['samples']>=1
            assert stats['lostHistoryGroups']==0 and not stats['capacityValidated']
            print(json.dumps(dict(history=True,samples=stats['windows'][0]['samples'],lost=stats['lostHistoryGroups'])))
            if not step:
                assert api('/v2/plans/active',collector=True,extra={'Authorization':key})[0]==401
                assert api('/v2/plans/active',collector=True,extra=extra)[0]==200
            v2(json.loads(Path('batch-retry').read_text()),'duplicate')
            v1(rounds+2)
        else:
            assert last()==rounds+2
            assert api('/monitor/api/platform/ai-usage',cookie=cookie)[0]==(200 if dual else 404)
            history=get('production/trends/1h')['groups'][0]['series'][4]['points']
            assert sum(p['count'] for p in history if p)==rounds+2
            assert api(api_root+'test/resources',cookie=cookie)[0]==(200 if dual else 404)
            if dual:
                assert get('production/diagnostics')['extension'] is None
                assert get('test/diagnostics')['extension']['plan']['revision']==('1.1.1' if step else '1.1.0')
            v1(rounds+3)
            assert retention()['guards']
        v1_sequence=last()
        if after in ('E048','E049','E050') and phase=='new' and not restart:
            # Disposable operator only. Verify old sessions and the old password,
            # then require a new login after restart and again on rollback.
            import secrets
            password='/monitor/api/password'
            login='/monitor/api/login'
            session_path='/monitor/api/session'
            code,second,_=api(login,account)
            assert code==200
            ref={'X-Mily-Session-Ref':json.loads(api(session_path,cookie=cookie)[2])['sessionRef']}
            body=dict(passwordHash=account['passwordHash'],newPasswordHash=secrets.token_hex(32))
            assert api(password,dict(body,passwordHash=secrets.token_hex(32)),cookie=cookie,extra=ref)[0]==403
            code,drop,answer=api(password,body,cookie=cookie,extra=ref)
            assert code==200 and 'Max-Age=0' in drop and json.loads(answer)==dict(changed=True),code
            assert api(session_path,cookie=cookie)[0]==401
            assert api(session_path,cookie=second.split(';',1)[0])[0]==401
            assert api(login,account)[0]==401
            account['passwordHash']=body['newPasswordHash']
            accounts=json.loads(Path('accounts').read_text())
            accounts['accounts'][0]=account
            Path('accounts').write_text(json.dumps(accounts))
            time.sleep(3)
            print(json.dumps(dict(passwordChanged=True,oldPassword=401,oldSessions=[401,401])))
        print(json.dumps(dict(phase=phase,build=ready['buildId'],login=200,v1Sequence=v1_sequence,restart=restart)))
        return cookie
    for restart in ([False,True] if phase=='new' else [False]):
        if restart and not step:
            assert work('rotate-test',fresh)['test']=='configured'
            extra={'Authorization':'Bearer '+new_key.decode()}
        cookie=lab.exercise(src,tls/'tls-cert.pem',account,token,[],on_session=session)
    if phase=='old' and not step:
        # Prepare a first grant while the old service is stopped. A second
        # approval issued before this commit must never replace it.
        authorize()
        stale=Path('presigned/approval').read_bytes()
        assert work('validate',stale)['ok']
        try:
            work('rotate-test',stale)
        except sp.CalledProcessError:
            assert work('status')['test']=='configured'
            print(json.dumps(dict(presignedRotationRejected=True)))
        else:
            raise AssertionError('rotation predating enrollment was accepted')
    if phase=='new':
        if step:
            draft=Path('draft.json').read_bytes()
            payload=Path('change/approval').read_bytes()
            preview=work('review-test',draft)
            assert preview['remainingPoints']==176 and preview['reviewId']==json.loads(payload)['reviewId']
            assert work('validate-change',payload)['ok']
            tx='a'*32
            assert work('backup')['backupVerified']
            updated=work('approve-test',payload)
            assert updated['revision']=='1.1.1' and updated['series']==2
            def after_change(api,cookie,ready):
                assert api('/v2/plans/active',collector=True,extra=extra)[0]==401
                current={'Authorization':'Bearer '+Path('change/collector-token').read_text()}
                code,_,data=api('/v2/plans/active',collector=True,extra=current)
                assert code==200 and json.loads(data)['plan_revision']==updated['planRevision']
                def diagnostics():
                    status,_,body=api(api_root+'test/diagnostics',cookie=cookie)
                    assert status==200
                    return json.loads(body)['extension']
                code,_,response=api(api_root+'test/trends/7d',cookie=cookie)
                assert code==200 and all(not any(s['points']) for g in json.loads(response)['groups'] for s in g['series'])
                report=diagnostics()
                assert report['plan']['revision']=='1.1.1' and len(report['series'])==3
                assert report['utcPoints']['used']==preview['todayUsed']
                batch=json.loads(Path('batch.json').read_text())
                batch['plan_revision']=updated['planRevision']
                event=batch['events'][0]
                event.update(definition_id='wechat_execution',resource_key='wechat-execution',
                    sample=json.loads(draft)['proposal']['samples'][2])
                event['sample']['observed_at']=int(time.time()*1000)
                batch['events']=[event]
                for result in ('stored','duplicate'):
                    code,_,ack=api('/collector/v2/batches',batch,collector=True,extra=current)
                    assert code==200 and json.loads(ack)['status']==result
                assert diagnostics()['utcPoints']['used']==preview['todayUsed']+1
                print(json.dumps(dict(dynamicPlan='1.1.1',oldKey=401,carried=2,added=1,replay='duplicate')))
            lab.exercise(src,tls/'tls-cert.pem',account,token,[],on_session=after_change)
        # Only seed a separate synthetic store after web shutdown for the cold rehearsal.
        fixture=dual and (root/'rehearsal.py').is_file()
        if fixture:
            (src/'resources-production').mkdir(mode=0o700)
            for name in ('activation.json','platform.sqlite'):
                dest=src/'resources-production'/name
                dest.write_bytes((root/'synthetic/resources-production'/name).read_bytes())
                dest.chmod(0o600)
        tx='d'*32
        assert work('backup')['backupVerified']
        restored=work('restore-check')
        assert restored['restoreVerified'] and len(restored['verifiedDatabases'])==5+int(fixture)
        assert restored['credentials']=='sessions_tickets_and_collectors_disabled'
        assert restored['archivesVerified']==2 and all(restored['lastReceived'].values())
        print(json.dumps(restored))
        if (root/'rehearsal.py').is_file():
            assert not step
            load('rehearsal','rehearsal.py').exercise(root,release,tls,src,worker,base,lab,full,account,
                token,cookie,extra,restored,usage,index['buildId'])
        if fixture:
            assert 'resources-production/platform.sqlite' in restored['verifiedDatabases']
            assert (src/'resources-production/activation.json').is_file()
            (src/'resources-production').rename(root/'unused-fixture')
        archive=next((worker.BASE/('e029-'+tx)/'archives').glob('*.gz'))
        with archive.open('ab') as f: f.write(b'damaged')
        try: work('restore-check')
        except RuntimeError as e: assert 'compressed file changed' in str(e)
        else: raise RuntimeError('Accepted corrupted archive')
        assert work('status')['series']==(3 if step else 2)
        if dual:
            assert work('status')['test']=='configured'
        else:
            assert work('disable-test')['test']=='disabled' and work('status')['series']==(3 if step else 2)
        print(json.dumps(dict(backup=True,isolatedRestore=True,rotatedKey=not step,v2Disabled=not dual,
                              productionV2=False,evidenceKept=True,replay='duplicate')))
    events=dict(line.split() for line in (group/'memory.events').read_text().splitlines())
    assert events['oom']==events['oom_kill']=='0'
    print(json.dumps(dict(phase=phase,peak=int((group/'memory.peak').read_text()),events=events)))


if __name__=='__main__':
    if not __debug__:
        sys.exit('Assertions required')
    if __file__=='/lab/suite.py':
        guest()
    else:
        host()
