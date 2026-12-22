"""Attended owner flow for vite-ai / production / wecom-bot-notify. No interactive shell."""
from pathlib import Path
import base64
import fcntl
import http.client
import json
import os
import re
import runpy
import shutil
import subprocess as sp
import sys
import time

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from local import terminal, fixed_program, save
from compat import install_check
from review import ROOT, RELEASE, APPROVER, MANIFEST, PINS, DEB, verify, require, read, sha

KIT=ROOT/'artifacts/e049-platform'
BOT=ROOT/'artifacts/e049-bot'
PRIVATE=ROOT/'.local/e049'
PIN='8f82356e42b7f48a433af3aed164d9b262619f4359928c089adad35852f97925'
FIELD='7d84ed60d2e58d1e961035e93c01ed4f70e1cf5f6063569f28c5d2e3cd8d366e'
BOOT="""import json,base64,tempfile,sys,os,subprocess as sp,hashlib
from pathlib import Path
package=json.loads(sys.stdin.buffer.read(160000))
with tempfile.TemporaryDirectory(dir='/run',prefix='mily-e049-') as d:
    path=Path(d)
    for name in ('SHA256SUMS','SHA256SUMS.sig','register.py','bot-cli.mjs'):
        (path/name).write_bytes(base64.b64decode(package[name],validate=True))
    if hashlib.sha256((path/'SHA256SUMS').read_bytes()).hexdigest()!='@PIN@':sys.exit(78)
    sp.run(['openssl','pkeyutl','-verify','-pubin','-inkey','test-signing-public.pem','-rawin','-in',
             path/'SHA256SUMS','-sigfile',path/'SHA256SUMS.sig'],check=True,stdout=sp.DEVNULL)
    for line in (path/'SHA256SUMS').read_text().splitlines():
        digest,name=line.split('  ')
        if name!='owner.mjs' and hashlib.sha256((path/name).read_bytes()).hexdigest()!=digest:sys.exit(78)
    for name in ('bot-cli.mjs','register.py'):os.chmod(path/name,0o444)
    os.chmod(d,0o755)
    sp.run(['/usr/bin/python3','-I','-B',path/'register.py','@ACTION@'],check=True,
           input=base64.b64decode(package['payload'],validate=True))
"""


def use_dashboard():
    # Only change the platform maintenance kit. Keep the sender's signed
    # E049 review, original operator lock, and private receipt directory.
    global RELEASE,KIT,BOT,PIN,FIELD
    RELEASE='e050-c6ef1ebff0667346cead9d03'
    KIT=ROOT/'artifacts/e050-platform'
    BOT=ROOT/'artifacts/e050-bot'
    PIN='69b93b8c33225203ff45d11474903d835dbcc520da44e3aff3b239894aad765c'
    FIELD='6cdcad083013f005cda2f513df4c575338fb2f64be960bc3e7a6d9e359f7f93b'


def verified():
    require(sha((KIT/'field.py').read_bytes())==FIELD)
    field=runpy.run_path(str(KIT/'field.py'))
    info,host=field['verified']()
    require(info['releaseId']==RELEASE and host=='64.176.43.239' and info['productionOperatorKey']==APPROVER)
    require(sha(read(BOT/'SHA256SUMS'))==PIN)
    sp.run([field['OPENSSL'],'pkeyutl','-verify','-pubin','-inkey',KIT/'test-signing-public.pem','-rawin',
            '-in',BOT/'SHA256SUMS','-sigfile',BOT/'SHA256SUMS.sig'],check=True,stdout=sp.DEVNULL)
    files={name:read(BOT/name) for name in ('SHA256SUMS','SHA256SUMS.sig','register.py','bot-cli.mjs','owner.mjs')}
    for line in files['SHA256SUMS'].decode().splitlines():
        h,name=line.split('  ')
        require(sha(files[name])==h)
    package={n:base64.b64encode(data).decode() for n,data in files.items() if n!='owner.mjs'}
    prefix,ending=field['remote']('status',info).rsplit('exec /usr/bin/python3 -I -B ./upgrade.py status',1)
    require(not ending.strip())
    return prefix,package


def remote(call,kit,action='status',activation=None):
    require(action in ('status','enroll','rotate','revoke'))
    prefix,package=kit
    raw=json.dumps(activation).encode() if activation else b''
    command=prefix+fixed_program(BOOT.replace('@PIN@',PIN).replace('@ACTION@',action))
    body=json.dumps(dict(package,payload=base64.b64encode(raw).decode())).encode()
    output=call(command,body=body,timeout=360)
    rows=[json.loads(line) for line in output.splitlines() if line.startswith(b'{')]
    result=rows[-1]
    require(result['release']==RELEASE and abs(result['observedAt']-time.time()*1000)<90000)
    if action!='status':require(any(r.get('backupVerified') is True for r in rows))
    bot=result['bot']
    require(bot['state'] in ('absent','configured','expired','revoked'))
    require(set(bot)<={'state','generation','issuedAt','expiresAt','used','remaining','window'})
    if bot.get('window') is not None:
        w=bot['window']
        require(set(w)=={'end','received','sent','failed','unknown','current'} and
                type(w['current']) is bool and
                all(type(v) is int and v>=0 for k,v in w.items() if k!='current') and
                w['end']%300000==0 and w['sent']+w['failed']+w['unknown']<=2000)
    for k in ('generation','issuedAt','expiresAt','used','remaining'):
        if k in bot:require(type(bot[k]) is int)
    require(result['wechat'] in ('absent','configured','expired','revoked') and
            type(result['wechatReceived']) in (int,type(None)) and result['test'] in ('1.2.0',None))
    projected={k:result[k] for k in ('release','observedAt','bot','wechat','wechatReceived','test')}
    save(PRIVATE,'registry',projected)
    print('mily-os · 公众号',result['wechat'],'· 测试',result['test'],'· 机器人',json.dumps(bot),flush=True)
    return bot


def owner(op,issued):
    require(op in ('read','issue'))
    node=shutil.which('node')
    require(node and sp.check_output([node,'-v']).startswith(b'v22.'))
    raw=sp.check_output([node,BOT/'owner.mjs'],cwd=ROOT,input=json.dumps(dict(op=op,issuedAt=issued)).encode(),
                        timeout=12,env=dict(PATH='/usr/bin:/bin',HOME=str(Path.home())))
    require(0<len(raw)<=4096)
    return json.loads(raw)


def probe(entry,rejected=False):
    a=entry['grant']['approval']
    token=entry['token']
    require(re.fullmatch('[0-9a-f]{64}',token) and sha(token.encode())==a['collectorDigest'])
    conn=http.client.HTTPSConnection('mily.midimily.com',8447,timeout=12)
    try:
        conn.request('GET','/v2/plans/active',headers={'Authorization':'Bearer '+token})
        r=conn.getresponse()
        if rejected:
            require(r.status in (401,403))
            return
        require(r.status==200 and a['expiresAt']>time.time()*1000+300000)
        require(json.loads(r.read(4097))==dict(format=1,project_key='vite-ai',environment='production',
            base_sha256=None,revision='1.0.0',state='active',reason=None,manifest_sha256=MANIFEST,
            plan_revision=a['planRevision']))
    finally:conn.close()


def register(call,kit,mode):
    state=remote(call,kit)
    current=state['state']
    if mode=='status':return state
    if mode=='revoke':
        require(current in ('configured','expired'))
        prior=owner('read',state['issuedAt'])
        require(remote(call,kit,'revoke')['state']=='revoked')
        probe(prior,True)
        return
    old=None
    if current=='absent' or mode=='rotate':
        if mode=='rotate':
            require(current in ('configured','expired'))
            old=owner('read',state['issuedAt'])
        print('即将备份并短暂停写 mily-os，保持公众号和测试授权。',flush=True)
        activation=owner('issue',state.get('issuedAt'))
        state=remote(call,kit,'rotate' if old else 'enroll',activation)
        require(state['issuedAt']==activation['approval']['issuedAt'])
    require(state['state']=='configured')
    entry=owner('read',state['issuedAt'])
    probe(entry)
    if old:probe(old,True)
    print('机器人独立生产计划 1.0.0 · HTTPS 已读回 · 每日 320 点。',flush=True)
    save(PRIVATE,'confirmed',dict(issuedAt=state['issuedAt'],expiresAt=state['expiresAt'],
                                 resource='wecom-bot-notify',scope='vite-ai/production',planReadback=True))
    return entry,old

DELIVER="""import os,sys,json,stat,fcntl,subprocess,tempfile,hashlib
from pathlib import Path
def check(ok):
    if not ok:sys.exit(78)
os.umask(0o077)
root=Path('/etc/viteai-e049')
check(root.resolve()==root and root.stat().st_uid==0 and root.stat().st_mode&0o777==0o700)
with open('/run/lock/viteai-e049.lock','a') as lock:
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    check(not os.path.lexists(root/'confirmed') and (root/'mysql.cnf').is_file())
    check(subprocess.run(['systemctl','is-enabled','viteai-e049.timer'],capture_output=True).stdout.strip()==b'disabled')
    request=json.loads(sys.stdin.buffer.read(8193))
    data={'grant.json':request['grant'].encode(),'collector-token':request['token'].encode()}
    for name,b in data.items():
        path=root/name
        if os.path.lexists(path):
            s=path.lstat()
            check(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_mode&0o777==0o600 and s.st_nlink==1)
            check(path.read_bytes()==b or hashlib.sha256(path.read_bytes()).hexdigest()==request['previous'].get(name))
    with tempfile.TemporaryDirectory(dir=root) as d:
        for name,b in data.items():
            with (Path(d)/name).open('xb') as f:
                f.write(b)
                os.fsync(f.fileno())
        for name in data:os.replace(Path(d)/name,root/name)
        fd=os.open(root,os.O_DIRECTORY)
        os.fsync(fd)
        os.close(fd)
print('delivered')
"""


def envelope(entry):
    require(set(entry)=={'grant','token'} and set(entry['grant'])=={'approval','signature'})
    return {'grant':json.dumps(entry['grant'],separators=(',',':'))+'\n','token':entry['token']}


def deliver(call,entry,old):
    body=envelope(entry)
    body['previous']={}
    if old:
        prior=envelope(old)
        body['previous']={'grant.json':sha(prior['grant'].encode()),'collector-token':sha(prior['token'].encode())}
    require(call(fixed_program(DELIVER),body=json.dumps(body).encode()).strip()==b'delivered')
    print('vite-ai · 两份采集文件已独立交接，正在验证授权、压力、权限和查询计划。',flush=True)
    for attempt in range(7):
        try:
            out=call('/usr/sbin/viteai-e049 check',timeout=40)
            require(b'EXPLAIN OK' in out)
            break
        except sp.CalledProcessError as exc:
            if attempt==6 or exc.output.strip() not in (b'E049 deferred pressure',b'E049 deferred pool'):raise
            print('vite-ai 资源或连接池保护，20 秒后复核。',flush=True)
            time.sleep(20)
    enable(call,entry)


def active(raw):
    # systemctl prints the timer first and the one-shot service second.
    states=re.findall(rb'^ActiveState=([a-z-]+)$',raw,re.M)
    return bool(states and states[0]==b'active' and b'confirmed=yes' in raw.splitlines()
                and b'UnitFileState=enabled' in raw.splitlines())


def enable(call,entry):
    global phase
    phase='enable'
    for attempt in range(6):
        for wait in range(25):
            try:
                call('nice -n 15 ionice -c 3 /usr/bin/python3 -I -B /usr/lib/viteai-e049/guard.py pressure',timeout=6)
                break
            except sp.CalledProcessError as exc:
                if wait==24 or exc.output.strip()!=b'E049 deferred pressure':raise
                print('资源保护生效。10 秒后再次只读检查，期间无需输入。',flush=True)
                time.sleep(10)
        print('请在 Type ENABLE 提示后输入 ENABLE E049 ALL。',flush=True)
        try:
            call('/usr/sbin/viteai-e049 enable',tty=True,timeout=180)
            break
        except sp.CalledProcessError as exc:
            if exc.returncode!=1 or attempt==5:raise
            check=call('/usr/sbin/viteai-e049 status')
            require(b'confirmed=no' in check and b'UnitFileState=disabled' in check)
            print('未启用，保留本次连接。若刚才提示压力退让，请等候新的确认提示。其他错误请 Ctrl+C。',flush=True)
            time.sleep(20)
    raw=call('/usr/sbin/viteai-e049 status')
    require(active(raw))
    save(PRIVATE,'timer',dict(issuedAt=entry['grant']['approval']['issuedAt'],enabled=True,firstReceipt='pending'))
    print('已核实机器人定时器运行。首个完整窗口需约 5 至 11 分钟。',flush=True)


def sender_status(source):
    for attempt in range(3):
        try:
            return source('/usr/sbin/viteai-e049 status',timeout=20)
        except sp.CalledProcessError as exc:
            if exc.returncode!=75 or attempt==2:raise
            time.sleep(2)


def observe(source,platform,kit):
    seen=[]
    start=time.monotonic()
    while time.monotonic()-start<1080:
        status=sender_status(source)
        require(active(status))
        report=json.loads(next(line for line in status.splitlines() if line.startswith(b'{"status":')))
        require(set(report)=={'status','halt','slot','sequence','windowEnd','failures'})
        require(all(type(report[k]) is int and report[k]>=0 for k in ('slot','sequence','windowEnd','failures')))
        require(re.fullmatch('[a-z_]{2,24}',report['status']) and type(report['halt']) is bool)
        reason=re.search(rb'^lastDeferred=(pressure|pool|switch|clock|unknown)$',status,re.M)
        deferred=reason[1].decode() if reason else None
        save(PRIVATE,'sender',dict(report,deferred=deferred))
        print('vite-ai ·',report['status'],'· 序号',report['sequence'],'· 最近退让',deferred or '无',flush=True)
        if report['halt']:print('机器人发送已暂停，请保留队列，核对 '+report['status']+'。',flush=True)
        require(not report['halt'])
        if (not deferred and report['status'] in ('stored','duplicate') and report['sequence'] and
            report['windowEnd'] and report['windowEnd']%300000==0 and report['windowEnd']<=report['slot'] and
            (not seen or (report['sequence']>seen[-1]['sequence'] and report['windowEnd']>seen[-1]['end']))):
            reg=remote(platform,kit)
            win=reg.get('window')
            if (reg['state']=='configured' and win and win['end']==report['windowEnd'] and win['current']
                and win['end']-300000>=reg['issuedAt'] and win['received']>=reg['issuedAt']):
                seen.append(dict(sequence=report['sequence'],**win))
                save(PRIVATE,'matched',dict(scope='vite-ai/production',metric='bot_delivery',windows=seen))
                count=win['sent']+win['failed']+win['unknown']
                print('已核对自然窗口，','样本 '+str(count) if count else '无样本','· 未知',win['unknown'],flush=True)
                if len(seen)>=2 and seen[-1]['end']>seen[0]['end']:return
        time.sleep(60)
    print('本次观察结束。定时器保持原状，后续可只读核对。')


def main(mode):
    global phase
    os.umask(0o077)
    require(sys.stdin.isatty() and sys.stdout.isatty() and mode in ('start','status','rotate','revoke','watch','resume'))
    os.chdir(ROOT)
    kit=verified()
    if mode=='resume':
        verify()
        import setup
        _,check,_=setup.payload()
        last=json.loads(read(sorted(PRIVATE.glob('confirmed-*.json'))[-1]))
        entry=owner('read',last['issuedAt'])
        probe(entry)
        print('mily-os 已核实生效计划，保持原授权。只恢复 vite-ai 定时器启用。',flush=True)
        phase='resume'
        with terminal('vite-ai',True) as source:
            raw=source('/usr/sbin/viteai-e049 status')
            if b'confirmed=no' in raw:
                require(b'UnitFileState=disabled' in raw)
                source(install_check(check))
                body=envelope(entry)
                for name,value in [('grant.json',body['grant']),('collector-token',body['token'])]:
                    require(source('sha256sum /etc/viteai-e049/'+name).split()[0].decode()==sha(value.encode()))
                enable(source,entry)
            else:
                require(b'confirmed=yes' in raw and b'UnitFileState=enabled' in raw)
            phase='observe'
            print('请登录 mily-os，只读核对入库。保留窗口即可。',flush=True)
            with terminal('mily-os',True) as platform:observe(source,platform,kit)
        return
    if mode=='watch':
        with terminal('vite-ai',True) as source, terminal('mily-os',True) as platform:
            observe(source,platform,kit)
        return
    if mode=='status':
        with terminal('mily-os') as platform:register(platform,kit,mode)
        return
    if mode!='revoke':verify()
    print('vite-ai 全部生产企业（含新增） · 企微机器人自动通知 · 仅成功、失败、未知计数。')
    print('独立 30 天授权，每日最多 320 点。切换前自动校验副本，mily-os 短暂停写。')
    confirm={'start':'BOT E049','rotate':'ROTATE E049','revoke':'REVOKE E049'}[mode]
    if input('确认操作请输入 '+confirm+' > ')!=confirm:return
    phase='sender'
    with terminal('vite-ai',True) as source:
        if mode=='revoke':
            source('/usr/sbin/viteai-e049 stop',tty=True)
        raw=source('/usr/sbin/viteai-e049 status')
        require(b'confirmed=no' in raw and b'UnitFileState=disabled' in raw)
        if mode!='revoke':
            import setup
            _,check,_=setup.payload()
            source(install_check(check)+'test -s /etc/viteai-e049/mysql.cnf\n')
            require(shutil.which('node'))
        phase='registry'
        with terminal('mily-os',True) as platform:
            result=register(platform,kit,mode)
            if mode!='revoke':
                phase='handoff'
                deliver(source,*result)
                phase='observe'
                observe(source,platform,kit)
            else:print('机器人已单独停用，已核实生产采集凭据被拒。')


phase='initial'
if __name__=='__main__':
    try:
        require(len(sys.argv)==2 or len(sys.argv)==3 and sys.argv[2]=='--e050')
        if len(sys.argv)==3:
            use_dashboard()
        with (PRIVATE/'registration.lock').open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            main(sys.argv[1])
    except (Exception,KeyboardInterrupt) as exc:
        save(PRIVATE,'activation-stage',dict(phase=phase,kind=type(exc).__name__))
        sys.exit('未确认完成，阶段 '+phase+'。先核对现有登记及定时器，勿重复轮换。')
