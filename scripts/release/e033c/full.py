"""Isolated signed platform exercise. No VPS access, production data or host mounts."""
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import tempfile
import subprocess as sp
import sys
import time


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def report(rows, mode, state):
    samples = [r for r in rows if r.get('event') == 'sample']
    expected = 1441 if mode == 'day' else 3
    complete = (len(samples) == expected and state['Status'] == 'exited' and state['ExitCode'] == 0
                and not state['OOMKilled'] and rows[-1].get('event') == 'finished')
    trend=load('trend',Path(__file__).with_name('trend.py')).summarize(samples) if mode=='day' else None
    if mode=='day':
        complete = (complete and trend['state']=='observed' and trend['durationSec']>=86400 and
                    all(r['sequence']==n and r['dualStored'] and not r['oom'] and not r['oomKill']
                        for n,r in enumerate(samples,1)))
    result = dict(mode=mode, state=state['Status'], exit=None if state['Running'] else state['ExitCode'],
                  trend=trend,oomKilled=state['OOMKilled'],
                  samples=len(samples), expected=expected, capacityValidated=False, complete=complete,
                  clockRechecks=sum(row.get('event')=='clock_recheck' for row in rows))
    if samples:
        first, last = samples[0], samples[-1]
        gaps = [b['at']-a['at'] for a,b in zip(samples, samples[1:])]
        result.update(first=first, last=last, elapsedSec=last['at']-first['at'], maxGapSec=max(gaps,default=None),
                      memoryDelta=last['current']-first['current'], storageDelta=last['storage']-first['storage'],
                      worstRoundMs=max(r['roundMs'] for r in samples),
                      fresh=(0 <= time.time()-last['at'] < 90) if state['Running'] else None)
    return result


def transfer(docker,launch):
    # The second guest never mounts the first volume or the Mac's filesystem.
    with tempfile.TemporaryDirectory() as stage:
        local=Path(stage)
        key=local/'test.key'
        key.write_bytes(secrets.token_bytes(32))
        common=[(key,'test.key')]
        start=time.monotonic()
        for mode in ('export','import'):
            name=launch(mode,common)
            print(json.dumps(dict(event='container',name=name,mode=mode)),flush=True)
            exit_code=sp.check_output([*docker,'wait',name],timeout=300).strip()
            rows=[json.loads(line) for line in sp.check_output([*docker,'logs',name]).splitlines()
                  if line.startswith(b'{"event":')]
            assert exit_code==b'0' and rows[-1]['event']=='finished'
            if mode=='export':
                assert rows[-2]['event']=='export'
                for filename in ('vault.enc','fixture.enc'):
                    target=local/filename
                    sp.run([*docker,'cp',name+':/lab/'+filename,target],timeout=30,check=True)
                    assert not target.is_symlink() and target.is_file() and target.stat().st_size<32*1024**2
                    common.append((target,filename))
                print(json.dumps(rows[-2]))
            else:
                restored=rows[-2]
                assert restored['event']=='restored' and restored['sequence']==4 and restored['dualStored']
                print(json.dumps(dict(event='cold_transfer',hostTransit=True,newVolume=True,
                    elapsedSec=round(time.monotonic()-start,2),result=restored,offsite=False)))
            # Remove only the finished, randomly named disposable container created here.
            sp.run([*docker,'container','rm',name],check=True,stdout=sp.DEVNULL)
            sp.run([*docker,'volume','rm',name+'-data'],check=True,stdout=sp.DEVNULL)


def host():
    here = Path(__file__).resolve()
    root = here.parents[3]
    runner = here.parents[1]/'e030b/linux-smoke.py'
    args = sys.argv[1:]
    docker = ['docker','--config',root/'.local/p0/docker','--host',
              'unix://'+str(Path.home()/'.colima/mily-os-p0/docker.sock')]
    def launch(mode,extra):
        files = [(runner, 'baseline.py'),*extra]
        if mode!='day':
            files.extend([(here.with_name('cold.py'),'cold.py'),(here.with_name('seal.mjs'),'seal.mjs')])
        return load('baseline',runner).stage(runner,root/'artifacts/e030-overview','qemu-900',here,files,mode)
    if args==['transfer']:
        return transfer(docker,launch)
    if args in (['day'], ['drill']):
        mode=args[0]
        print(json.dumps(dict(started=launch(mode,[]),mode=mode,capacityValidated=False)))
        return
    if len(args)!=2 or args[0] not in ('status','clean') or not re.fullmatch('mily-e033c-[a-f0-9]{16}',args[1]):
        sys.exit('Usage: full.py day | drill | transfer | status NAME | clean NAME')
    action,name = args
    info = json.loads(sp.check_output([*docker,'container','inspect',name]))[0]
    mode = info['Config']['Labels']['mily.e033c']
    if mode not in ('day','drill','export','import') or info['Name']!='/'+name or not any(
            m.get('Name')==name+'-data' and m['Destination']=='/lab' for m in info['Mounts']):
        sys.exit('Unrecognized lab')
    state = info['State']
    rows = [json.loads(line) for line in sp.check_output([*docker,'logs',info['Id']]).splitlines()
            if line.startswith(b'{"event":')]
    result = report(rows, mode, state)
    directory = root/'.local/e033c'
    directory.mkdir(mode=0o700,parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile('w',dir=directory,delete=False) as fp:
        json.dump(dict(report=result,observations=rows),fp,indent=2)
        fp.write('\n')
    os.replace(fp.name,directory/(name+'.json'))
    if mode=='day':
        page=load('chart',here.with_name('chart.py')).page(rows,result)
        if page:
            with tempfile.NamedTemporaryFile('w',dir=directory,delete=False) as fp:
                fp.write(page)
            os.replace(fp.name,directory/(name+'.html'))
    print(json.dumps(result))
    if action=='clean':
        if state['Status']!='exited':
            sys.exit('Refusing to remove a running lab')
        sp.run([*docker,'container','rm',info['Id']],check=True)
        sp.run([*docker,'volume','rm',name+'-data'],check=True)
    elif state['Status']=='exited' and not result['complete']:
        sys.exit(2)


def values(seq):
    probe = {'state':'unknown','reason':'not_configured'}
    return [('host',dict(cpu=0.1,memory=0.2,disk=0.3,inode=0.4,uptime=seq)),
            ('application',dict(healthProfile='product-v1',service=dict(unit='viteai-product.service',
             state='pass',reason='ok',restarts=0),live=probe,ready=probe,task=None,taskError='not_configured'))]


def verify_overview(read,seq,sleep=time.sleep):
    # A guest clock step between the two commits can put receivedAt temporarily
    # ahead of evaluatedAt. Re-read only, never write again or modify timestamps.
    expected={'cpu','memory','disk','inode','uptime','service'}
    for attempt in range(2):
        view=read()
        rows=[c for c in view['checks'] if c['checkId'] in expected]
        assert {c['checkId'] for c in rows}==expected and len(rows)==6
        assert view['health']=='unknown' and view['coverage']['failed']==0
        if view['coverage']['fresh']==6 and all(c['reason']=='fresh' for c in rows):
            return
        stale=[c for c in rows if c['reason']!='fresh']
        if attempt or not stale or any(c['reason']!='clock_skew' or
                not 0<c['receivedAt']-view['evaluatedAt']<=5000 for c in stale):
            raise AssertionError('Unexpected coverage or persistent clock skew')
        lag=max(c['receivedAt']-view['evaluatedAt'] for c in stale)
        print(json.dumps(dict(event='clock_recheck',sequence=seq,lagMs=lag,fresh=view['coverage']['fresh'])))
        sleep((lag+100)/1000)


def guest():
    lab = load('lab','lab.py')
    base = load('baseline','baseline.py')
    mode = sys.argv[1]
    root = Path('/lab')
    assert Path.cwd()==root and os.getuid()==1000 and {p.name for p in Path('/sys/class/net').iterdir()}=={'lo'}
    assert 'VERSION_ID="12"' in Path('/etc/os-release').read_text().splitlines()
    group = Path('/sys/fs/cgroup')
    def read(name):
        return (group/name).read_text().strip()
    def counts(name):
        return {k:int(v) for k,v in (line.split() for line in read(name).splitlines())}
    assert [read(k) for k in ['memory.max','cpu.max','memory.swap.max','pids.max']]==[
        str(900*1024**2),'100000 100000',str(512*1024**2),'256']
    release,app,tls,src = base.prepare(root,lab,'new' if mode=='import' else 'old',days=3)
    app.rename(root/'prior-app')
    (root/'E030B/app').rename(app)
    build = json.loads(Path('E030B/index.json').read_text())['buildId']
    if mode=='import':
        assert not src.exists() and not tls.exists()
        lab.certificate(tls,lab.DOMAIN,'DNS',days=3)
        dest,token,fixture=load('cold','cold.py').import_copy(root,release,tls,base)
        account,credential=fixture['account'],fixture['credential']
    else:
        account = json.loads(Path('accounts').read_text())['accounts'][0]
        credential = Path('token').read_text().strip()
    ca = tls/'tls-cert.pem'
    limit = 1441 if mode=='day' else 3
    def run(instance, token, old, count, start):
        def checks(api,cookie,ready):
            assert ready['buildId']==build
            path = '/monitor/api/businesses/vite-ai/production/'
            def overview():
                code,_,raw = api(path+'overview',cookie=cookie)
                assert code==200
                return json.loads(raw)
            def last():
                code,_,raw = api(path+'host',cookie=cookie)
                assert code==200
                return next(c['value'] for c in json.loads(raw)['checks'] if c['checkId']=='uptime')
            assert last()==(start or None)
            assert api('/monitor/api/businesses/other/test/overview',cookie=cookie)[0]==404
            assert json.loads(api('/monitor/api/businesses/vite-ai/test/overview',cookie=cookie)[2])['coverage']['fresh']==0
            if old:
                assert overview()['coverage']['fresh']==6
                assert api('/collector/v1/host',{'schema_version':1},collector=True,
                           extra={'Authorization':'Bearer '+credential})[0]==401
            period=60 if mode=='day' else 3
            for i in range(count):
                if i:
                    # Require a full interval on both clocks. Never catch up a missed sample.
                    previous,prior_tick=now,began
                    while True:
                        wait=max(previous+period-time.time(),prior_tick+period-time.monotonic())
                        if wait<=0:
                            break
                        assert time.monotonic()+wait-prior_tick<period+30
                        time.sleep(wait)
                began,now = time.monotonic(),time.time()
                if i:
                    assert period<=now-previous<period+30 and began-prior_tick<period+30
                if i and i%30==0:
                    assert api('/monitor/api/logout',cookie=cookie,method='POST')[0]==200
                    code,session,_ = api('/monitor/api/login',account)
                    assert code==200
                    cookie=session.split(';',1)[0]
                seq = i+start+1
                for channel,data in values(seq):
                    message = dict(schema_version=1,sequence=seq,stream_id='b'*32,
                                   observed_at=int(time.time()*1000),values=data)
                    code,_,receipt = api('/collector/v1/'+channel,message,collector=True)
                    assert code==200 and json.loads(receipt)['status']=='stored'
                verify_overview(overview,seq)
                assert last()==seq
                events=counts('memory.events')
                assert events['oom']==events['oom_kill']==0
                print(json.dumps(dict(event='restored' if old else 'sample', at=round(now,3),sequence=seq,
                      current=int(read('memory.current')),peak=int(read('memory.peak')),swap=int(read('memory.swap.current')),
                      oom=events['oom'],oomKill=events['oom_kill'],memoryHigh=events['high'],memoryMax=events['max'],
                      cpuUsec=counts('cpu.stat')['usage_usec'],pids=int(read('pids.current')),
                      storage=sum(p.stat().st_size for p in instance.rglob('*') if p.is_file() and not p.is_symlink()),
                      roundMs=round(1000*(time.monotonic()-began)), dualStored=True, coverage=6, health='unknown')))
            return cookie
        return lab.exercise(instance,ca,account,token,old,on_session=checks)
    print(json.dumps(dict(event='starting',build=build,mode=mode)))
    if mode=='import':
        run(dest,token,[fixture['cookie']],1,limit)
    else:
        prior=run(src,credential,[],limit,0)
    if mode=='export':
        load('cold','cold.py').drill(root,src,release,tls,base,None,
            dict(account=account,credential=credential,cookie=prior))
    if mode=='drill':
        load('cold','cold.py').drill(root,src,release,tls,base,lambda dest,token:run(dest,token,[prior],1,limit))
    print(json.dumps(dict(event='finished',mode=mode,capacityValidated=False)))


if __name__=='__main__':
    if not __debug__:
        sys.exit('Assertions required')
    if __file__=='/lab/suite.py':
        guest()
    else:
        host()
