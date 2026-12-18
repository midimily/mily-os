"""Exercise signed E025 and E030-B in an isolated amd64 container, without the systemd host."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import subprocess as sp
import sys
import tarfile
import tempfile
import time


def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def stage(here,folder,profile,suite,extra=(),background=None,phase_input=None):
    root=here.parents[3]
    old=root/'artifacts/e025-direct/E025'
    assert profile in ('qemu-900','e025-512')
    shared=here.parents[1]/'e025/linux-smoke.py'
    lab=load('lab',shared)
    field=load('field',folder/'field.py')
    info,_=field.verified()
    assert hashlib.sha256((old/'SHA256SUMS').read_bytes()).hexdigest()==info['baseInventory']
    files=[*lab.inputs(old,folder/'test-signing-public.pem',False),(suite,'suite.py'),(shared,'lab.py'),*extra]
    with tempfile.TemporaryDirectory() as tmp:
        with tarfile.open(folder/field.ARCHIVE) as archive:
            archive.extractall(tmp,filter='data')
        for path in (Path(tmp)/'E030B').rglob('*'):
            if path.is_file():
                files.append((path,path.relative_to(tmp).as_posix()))
        return lab.run_lab(root,files,profile,background=background,phase_input=phase_input)


def host():
    here=Path(__file__).resolve()
    stage(here,Path(sys.argv[1]).resolve(),sys.argv[2],here)


def prepare(root,lab,phase,days=1):
    release=root/'release'
    tls=root/'tls'
    data=root/'data'
    src=data/'instance'
    app=release/'app'
    node=release/'bin/node'
    migration=load('migration',release/'migrate.py')
    service=load('worker',root/'E030B/instance.py')
    service.TLS=tls
    prod={'businessId':'vite-ai','environment':'production'}
    def save(name,value):
        Path(name).write_text(json.dumps(value))
    def cli(action,*args):
        sp.run([node,app/'cli.mjs',action,*args],check=True,timeout=150,stdout=sp.DEVNULL)
    if phase=='old':
        data.mkdir()
        key,cert=lab.certificate(tls,lab.DOMAIN,'DNS',days=days)
        save('config',migration.settings(release))
        save('accounts',{'accounts':[{'username':'operator','passwordHash':secrets.token_hex(32)}],
             'businesses':[{'id':'vite-ai','name':'Lab','environment':e} for e in ['production','test']],
             'grants':[{'subject':'operator',**prod},{'subject':'operator',**prod,'environment':'test'}]})
        cli('init',app,src,'config','accounts',key,cert)
        save('install',{'id':'vite-ai-production-a',**prod,'ttlMs':180000})
        cli('install-collector',src,'install','token')
        save('plan',{'installationId':'vite-ai-production-a','plan':{'serviceUnit':'viteai-product.service',
              'healthProfile':'product-v1','taskKey':'approval-notice','ttlMs':180000,'heartbeatTtlMs':180000,
              'successTtlMs':3600000,'maxBacklog':10,'maxPendingAgeSeconds':900}})
        cli('configure-application',src,'plan')
        for file in (key,cert):
            (src/file.name).unlink()
            (src/file.name).symlink_to(file)
    return release,app,tls,src


def guest():
    lab=load('lab','lab.py')
    phase,mib=sys.argv[1:]
    root=Path('/lab')
    assert Path.cwd()==root and os.getuid()==1000 and {p.name for p in Path('/sys/class/net').iterdir()}=={'lo'}
    assert 'VERSION_ID="12"' in Path('/etc/os-release').read_text().splitlines()
    group=Path('/sys/fs/cgroup')
    for key,value in {'memory.max':str(int(mib)*1024**2),'cpu.max':'100000 100000',
                      'memory.swap.max':'536870912','pids.max':'256'}.items():
        assert (group/key).read_text().strip()==value
    release,app,tls,src=prepare(root,lab,phase)
    # Empty disposable volume only. The systemd read-only namespace switch is tested separately.
    if phase=='new':
        app.rename(root/'prior-app')
        (root/'E030B/app').rename(app)
    elif phase=='rollback':
        app.rename(root/'E030B/app')
        (root/'prior-app').rename(app)
    index=json.loads((root/('E030B/index.json' if phase=='new' else 'release/release-index.json')).read_text())
    account=json.loads(Path('accounts').read_text())['accounts'][0]
    credential=Path('token').read_text().strip()
    sequence=['old','new','rollback'].index(phase)+1
    def checks(api,cookie,ready):
        assert ready['buildId']==index['buildId']
        base='/monitor/api/businesses/vite-ai/production/'
        def get(endpoint):
            status,_,raw=api(base+endpoint,cookie=cookie)
            assert status==200
            return json.loads(raw)
        def uptime():
            return next(c['value'] for c in get('host')['checks'] if c['checkId']=='uptime')
        assert uptime()==(sequence-1 or None)
        assert api('/monitor/api/businesses/other/test/overview',cookie=cookie)[0]==404
        if phase=='new':
            assert api('/monitor/api/businesses',cookie=Path('cookie').read_text())[0]==200
            assert get('overview')['coverage']['fresh']==8
            assert json.loads(api('/monitor/api/businesses/vite-ai/test/overview',cookie=cookie)[2])['coverage']['fresh']==0
        elif phase=='rollback':
            assert api('/monitor/api/businesses',cookie=Path('cookie').read_text())[0]==401
            assert api(base+'overview',cookie=cookie)[0]==404
        else:
            Path('cookie').write_text(cookie)
        probe={'state':'unknown','reason':'not_configured'} if phase=='new' else {'state':'pass','reason':'ok'}
        for channel,values in [('host',{'cpu':0.1,'memory':0.2,'disk':0.3,'inode':0.4,'uptime':sequence}),
            ('application',{'healthProfile':'product-v1','service':{'unit':'viteai-product.service','state':'pass',
             'reason':'ok','restarts':0},'live':probe,'ready':probe,'task':None,'taskError':'not_configured'})]:
            sample={'schema_version':1,'sequence':sequence,'stream_id':'b'*32,'observed_at':int(time.time()*1000),'values':values}
            code,_,receipt=api('/collector/v1/'+channel,sample,collector=True)
            assert code==200 and json.loads(receipt)['status']=='stored'
        assert uptime()==sequence
        if phase=='new':
            r=get('overview')
            assert r['coverage']['fresh']==6 and r['health']=='unknown'
            assert api('/monitor/api/logout',cookie=Path('cookie').read_text(),method='POST')[0]==200
        print(json.dumps(dict(phase=phase,build=ready['buildId'],health='unknown',login=200,dualStored=True,sequence=sequence)))
    lab.exercise(src,tls/'tls-cert.pem',account,credential,[],on_session=checks)
    if phase=='old':
        report=service.offline(migration,data,release,'a'*32,'backup','operator')
        assert report['backupVerified']
        print('E029 stopped backup verified')
    report=load('probe',root/'E030B/inspect.py').inspect(src)
    assert report['hostRows']==report['applicationRows']==sequence
    print(json.dumps(report))
    assert dict(line.split() for line in (group/'memory.events').read_text().splitlines())['oom']=='0'


if __name__=='__main__':
    if not __debug__:
        sys.exit('Assertions required')
    if __file__=='/lab/suite.py':
        try:
            guest()
        finally:
            group=Path('/sys/fs/cgroup')
            print(json.dumps(dict(peak=int((group/'memory.peak').read_text()),events=dict(
                line.split() for line in (group/'memory.events').read_text().splitlines()))))
    else:
        host()
