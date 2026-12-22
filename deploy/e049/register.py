"""Signed, fixed-scope E049 maintenance. No mount change or edits to current application."""
import contextlib
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess as sp
import sys
import tempfile
import time

ROOT=Path('/opt/mily-os/e049-8991974bfd505950d7657794')
HERE=Path(__file__).resolve().parent
BASE=Path('/srv/mily-platform-e025')
ACTIONS=('status','enroll','rotate','revoke')


def check(condition):
    if not condition:
        raise ValueError('e049_bot_refused')


def module(name):
    spec=importlib.util.spec_from_file_location(name,ROOT/(name+'.py'))
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def worker(action,payload,commit):
    w=module('worker')
    src=w.private(w.private(BASE,True)/'instance',True)
    if action in ('enroll','rotate'):
        with contextlib.closing(sqlite3.connect(w.private(src/'identity.sqlite').as_uri()+'?mode=ro',uri=True,timeout=1)) as db:
            db.execute('PRAGMA trusted_schema=OFF')
            check(db.execute("""SELECT 1 FROM grants JOIN users USING(subject) WHERE subject='operator'
                AND business_id='vite-ai' AND environment='production' AND enabled=1""").fetchone())
    def call(stage=None):
        cmd=[w.ROOT/'bin/node',HERE/'bot-cli.mjs',action,src]
        if stage:cmd.append(stage)
        return json.loads(sp.check_output(cmd,input=payload,timeout=35))
    if not commit:return call()
    check(action!='status')
    migration=w.load(w.ROOT/'migrate.py')
    service=w.load(ROOT/'instance.py')
    with migration.stopped(src), tempfile.TemporaryDirectory(dir=BASE,prefix='e049-bot-') as temp:
        folder=w.directory(src,'resources-bot')
        stage=Path(temp)/'resources-bot'
        report=call(stage)
        check(w.directory(Path(temp),'resources-bot')==stage)
        for item in stage.iterdir():service.sync(item)
        service.sync(stage)
        if folder:service.exchange(stage,folder)
        else:
            stage.rename(src/'resources-bot')
            service.sync(src)
        return report


def maintain(action,payload):
    signal.signal(signal.SIGHUP,signal.SIG_IGN)
    u=module('upgrade')
    os.environ.clear()
    os.environ.update(u.core.ENV)
    check(Path.cwd()==ROOT and u.selection()==ROOT)
    with contextlib.ExitStack() as locks:
        for name in ('/run/mily-e031-management.lock','/run/mily-platform-e025.lock'):
            f=locks.enter_context(open(name,'a'))
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        old,_=u.core.baseline()
        fd=os.open('/etc/mily-os/e025-tls',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        locks.callback(os.close,fd)
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        check(u.selection()==ROOT and u.core.verify_unit(old,True)=='active')
        def invoke(verb,commit=False):
            args=['runuser','-u',old.USER,'--',*old.PYTHON,HERE/'register.py',verb,'commit' if commit else 'validate']
            return json.loads(old.output(*args,cwd='/',input=payload if verb!='status' else b'',timeout=65))
        before=invoke('status')
        test=u.worker(old,'status')
        queue=u.worker(old,'production-status')
        if action!='status':
            if action!='revoke':
                check(queue['production']=='configured' and type(queue['lastReceivedMs']) is int and
                      0<=int(time.time()*1000)-queue['lastReceivedMs']<900000)
                u.platform(old,ROOT)
                u.retention(old)
                old.preflight()
            check(invoke(action)=={'validated':True})
            u.emit(phase='stopping',operation='e049-bot-'+action)
            try:
                old.run('systemctl','stop',u.SERVICE)
                check(old.show(u.SERVICE,'ActiveState')['ActiveState'] in ('inactive','failed'))
                old.free(8447)
                old.free(3011)
                backup=u.worker(old,'backup')
                check(backup['backupVerified'] and not backup['changed'])
                u.emit(backupVerified=True)
                after=invoke(action,True)
            finally:
                if old.show(u.SERVICE,'ActiveState')['ActiveState']=='failed':
                    old.run('systemctl','reset-failed',u.SERVICE)
                old.run('systemctl','start',u.SERVICE)
            u.platform(old,ROOT,fresh=True)
            check(u.same_production(queue,u.worker(old,'production-status')))
            current=u.worker(old,'status')
            check(all(current.get(k)==test.get(k) for k in ('issuedAt','planRevision','manifestSha256')))
            before=invoke('status')
            check(all(before.get(k)==after.get(k) for k in ('state','issuedAt','generation')))
        u.emit(bot=before,wechat=queue.get('production'),wechatReceived=queue.get('lastReceivedMs'),
               test=test.get('revision'),release=ROOT.name,observedAt=int(time.time()*1000))


if __name__=='__main__':
    os.umask(0o077)
    try:
        action=sys.argv[1]
        payload=sys.stdin.buffer.read(4097)
        check(action in ACTIONS and len(payload)<=4096 and bool(payload)==(action in ('enroll','rotate')))
        if os.getuid()==0:
            check(len(sys.argv)==2)
            maintain(action,payload)
        else:
            check(len(sys.argv)==3 and sys.argv[2] in ('commit','validate'))
            print(json.dumps(worker(action,payload,sys.argv[2]=='commit')))
    except Exception as exc:
        sys.exit('E049 bot maintenance not confirmed. Check status. '+type(exc).__name__)
