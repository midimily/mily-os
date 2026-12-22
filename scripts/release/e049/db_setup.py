"""Fixed DBA operation. Loaded with source_check definitions in an attended vite-ai terminal."""
import fcntl
import secrets
import string
import stat

CONF=Path('/etc/viteai-e049')
CNF=CONF/'mysql.cnf'
NEXT=CONF/'.mysql.cnf.pending'


def demand(v):
    if not v:raise ValueError()


phase=40

waits=0

def capacity(readiness=None):
    global waits
    while True:
        try:
            if readiness is not None:return readiness()
            return guard()
        except InterruptedError:
            if waits>=18:raise
            waits+=1
            print('vite-ai 资源保护，10 秒后重新检查。',flush=True)
            time.sleep(10)


def apply(proc):
    global phase
    phase=41
    def meta(statement):
        # fetch only raises InterruptedError in its pre-query pressure guard.
        return capacity(lambda:fetch(proc,statement))
    result={}
    inspect(meta,result)
    phase=42
    demand(result['columns'] and result['innodb'] and result['primary'] and result['index'] in ('ready','missing'))
    demand(result['account'] in ('ready','missing'))
    if result['account']=='ready':
        demand(result['leastPrivilege'])
        if not os.path.lexists(CNF):
            st=NEXT.lstat()
            demand(st.st_uid==0 and st.st_nlink==1 and stat.S_ISREG(st.st_mode) and st.st_mode&0o777==0o600)
            NEXT.rename(CNF)
        demand(CNF.is_file())
    else:
        demand(not os.path.lexists(CNF) and not os.path.lexists(NEXT))
    def write_fixed(text,seconds=6):
        if seconds==180:capacity()
        proc.stdin.write(("SET SESSION TRANSACTION READ WRITE;\n"+text+"\nSELECT 'E049_OK';\n").encode())
        demand(select.select([proc.stdout],[],[],seconds)[0] and proc.stdout.readline()==b'E049_OK\n')
    if result['index']=='missing':
        phase=43
        print('正在在线添加创建时间索引。仅允许 INPLACE 与 LOCK=NONE，元数据锁等待 1 秒。',flush=True)
        write_fixed(INDEX_DDL,180)
        phase=44
        inspect(meta,result)
        demand(result['index']=='ready')
    print('创建时间索引与关联主键已核实。',flush=True)
    if result['account']=='missing':
        phase=45
        demand(meta(USER)==['0\t0\t1'])
        password=''.join(secrets.choice(part) for part in (string.ascii_uppercase,string.ascii_lowercase,string.digits))+'_'+secrets.token_hex(28)
        capacity()
        with NEXT.open('x') as f:
            f.write('[client]\nuser=viteai_e049_ro\npassword='+password+'\n')
            f.flush()
            os.fsync(f.fileno())
        phase=46
        write_fixed("CREATE USER 'viteai_e049_ro'@'localhost' IDENTIFIED BY '"+password+"' WITH MAX_USER_CONNECTIONS 1;\n"+COLUMN_GRANTS)
        phase=47
        inspect(meta,result)
        demand(result['account']=='ready' and result['leastPrivilege'] and not os.path.lexists(CNF))
        NEXT.rename(CNF)
        fd=os.open(CONF,os.O_DIRECTORY)
        os.fsync(fd)
        os.close(fd)
    s=CNF.lstat()
    demand(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and s.st_mode&0o777==0o600)
    print('专用账号、三表 11 列只读权限、单连接已核对。',flush=True)


def setup():
    global phase
    os.umask(0o077)
    demand(os.getuid()==0 and CONF.resolve()==CONF and CONF.stat().st_uid==0 and CONF.stat().st_mode&0o777==0o700)
    demand(not os.path.lexists(CONF/'confirmed'))
    capacity()
    if not CNF.is_file():
        print('请等候密码输入提示，字符不回显。',flush=True)
        args=['/usr/bin/mysql','--no-defaults','--protocol=SOCKET','--socket=/run/mysqld/mysqld.sock',
              '--user=root','--password','--connect-timeout=1','--skip-reconnect','--batch',
              '--skip-column-names','--unbuffered','--no-auto-rehash','--local-infile=0']
        # Native mysql reads the password on its controlling TTY. Never log SQL or server diagnostics.
        with sp.Popen(args,env=ENV,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.PIPE,bufsize=0) as p:
            try:
                time.sleep(.25)
                demand(p.poll() is None)
                print('现在输入 vite-ai 的 MySQL root 密码并回车（隐藏输入，85 秒内） > ',end='',flush=True)
                apply(p)
            except Exception:
                if select.select([p.stderr],[],[],.3)[0]:
                    err=os.read(p.stderr.fileno(),2048)
                    for code,num in [(1045,51),(1205,52),(1061,53),(1846,54),(1819,55),(1064,56),(1142,57),(1290,58),(1396,59)]:
                        if ('ERROR '+str(code)+' ').encode() in err:phase=num
                raise
            finally:
                p.stdin.close()
                try:p.wait(3)
                except sp.TimeoutExpired:p.kill()
    else:
        s=CNF.lstat()
        demand(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and s.st_mode&0o777==0o600)
    capacity()
    phase=48
    # Reuse the authenticated sender's own column privilege and query-plan checker.
    prog="""import {mysql,checkPlan,checkProbe,windowSQL,step,probeSQL} from 'file:///usr/lib/viteai-e049/source.mjs';
const query=s=>mysql('/etc/viteai-e049/mysql.cnf',s);
checkProbe(query(probeSQL));
const until=Math.floor(Date.now()/step)*step;
checkPlan(query('EXPLAIN FORMAT=TRADITIONAL '+windowSQL({from:until-step,until,limit:2001})));"""
    sp.run(['/usr/bin/node','--input-type=module','-e',prog],env=ENV,check=True,
           stdin=sp.DEVNULL,stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=10)
    print('vite-ai · EXPLAIN OK，未查询通知内容，机器人仍关闭。',flush=True)


try:
    with open('/run/lock/viteai-e049.lock','a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        setup()
except InterruptedError:
    print('资源保护，暂停。',flush=True)
    raise SystemExit(50)
except Exception:
    print('未确认数据库准备完成，阶段',phase,flush=True)
    raise SystemExit(phase)
