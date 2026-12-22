"""Fixed metadata-only check. Runs interactively under the vite-ai operator's terminal."""
import json
import os
from pathlib import Path
import re
import select
import subprocess as sp
import time

SCHEMA='viteai_beta_prod'
GATE='viteai_wecom'
TABLES={(SCHEMA,'bot_monitor_deliveries'):{'created_at','dispatch_id','run_id','simulation','status'},
        (SCHEMA,'bot_monitor_runs'):{'id','tenant_id'},
        (GATE,'wecom_bot_dispatches'):{'id','simulation','status','tenant_id'}}
TARGETS="""(TABLE_SCHEMA='viteai_beta_prod' AND TABLE_NAME IN ('bot_monitor_deliveries','bot_monitor_runs'))
OR (TABLE_SCHEMA='viteai_wecom' AND TABLE_NAME='wecom_bot_dispatches')"""
START="""SET SESSION TRANSACTION READ ONLY;
SET SESSION lock_wait_timeout=1,max_execution_time=1000,time_zone='+00:00';
SELECT VERSION() LIKE '8.%',@@session.transaction_read_only,@@session.max_execution_time"""
COLUMNS='SELECT TABLE_SCHEMA,TABLE_NAME,COLUMN_NAME FROM information_schema.columns WHERE '+TARGETS+' LIMIT 128'
ENGINES="SELECT COUNT(*) FROM information_schema.tables WHERE ENGINE='InnoDB' AND ("+TARGETS+')'
INDEXES="""SELECT TABLE_NAME,INDEX_NAME,COLUMN_NAME,IS_VISIBLE FROM information_schema.statistics
WHERE SEQ_IN_INDEX=1 AND SUB_PART IS NULL AND INDEX_TYPE='BTREE' AND ("""+TARGETS+') LIMIT 96'
USER="""SELECT COUNT(*),COALESCE(SUM(Host='localhost' AND max_user_connections=1 AND
account_locked='N' AND password_expired='N'),0),@@global.mandatory_roles=''
FROM mysql.user WHERE User='viteai_e049_ro'"""
GRANTS="SHOW GRANTS FOR 'viteai_e049_ro'@'localhost'"
ENV=dict(PATH='/usr/bin:/bin',HOME='/nonexistent',MYSQL_TEST_LOGIN_FILE='/nonexistent/.mylogin.cnf',LC_ALL='C')


def rights(rows):
    found={}
    for row in rows:
        text=row.lower().replace(chr(96),'').replace("'","")
        if text=='grant usage on *.* to viteai_e049_ro@localhost':
            continue
        m=re.fullmatch(r'grant select\s*\(([a-z_, ]+)\) on ([a-z_]+)\.([a-z_]+) to viteai_e049_ro@localhost',text)
        if not m or (m[2],m[3]) in found:
            return False
        found[m[2],m[3]]={s.strip() for s in m[1].split(',')}
    return found==TABLES


def guard():
    def psi(kind,line='full'):
        text=Path('/proc/pressure',kind).read_text()
        return float(re.search('^'+line+r' avg10=([0-9.]+)',text,re.M)[1])
    disk=os.statvfs('/var/lib')
    mem=Path('/proc/meminfo').read_text()
    free=lambda field:int(re.search('^'+field+r':\s+(\d+)',mem,re.M)[1])
    if (disk.f_bavail*disk.f_frsize<2**30 or disk.f_favail/disk.f_files<.05 or
            free('MemAvailable')<max(262144,free('MemTotal')//10) or psi('memory')>=1 or
            psi('cpu','some')>=20 or os.getloadavg()[0]>2*len(os.sched_getaffinity(0)) or psi('io')>=1):
        raise InterruptedError()


def fetch(proc,statement):
    if statement not in (START,COLUMNS,ENGINES,INDEXES,USER,GRANTS):
        raise ValueError()
    guard()
    end=time.monotonic()+(85 if statement==START else 3)
    proc.stdin.write((statement+";\nSELECT 'E049_END';\n").encode())
    buf=bytearray()
    while not buf.endswith(b'E049_END\n'):
        left=end-time.monotonic()
        if left<=0 or len(buf)>16384 or not select.select([proc.stdout],[],[],left)[0]:
            raise TimeoutError()
        chunk=os.read(proc.stdout.fileno(),4096)
        if not chunk:
            raise EOFError()
        buf.extend(chunk)
    return buf.decode().splitlines()[:-1]


def inspect(query,result):
    if query(START)!=['1\t1\t1000']:
        raise ValueError()
    columns={tuple(row.split('\t')) for row in query(COLUMNS)}
    result['columns']=all((db,table,col) in columns for (db,table),cols in TABLES.items() for col in cols)
    result['innodb']=query(ENGINES)==['3']
    idx=[r.split('\t') for r in query(INDEXES)]
    if len(idx)>=96:
        raise ValueError()
    name='bot_monitor_deliveries_created_at_idx'
    candidates=[r for r in idx if r[0]=='bot_monitor_deliveries']
    result['index']=('ready' if ['bot_monitor_deliveries',name,'created_at','YES'] in candidates else
                     'review' if any(r[1]==name or r[2]=='created_at' for r in candidates) else 'missing')
    result['primary']=all([table,'PRIMARY','id','YES'] in idx for table in ('bot_monitor_runs','wecom_bot_dispatches'))
    users=query(USER)
    result['account']='ready' if users==['1\t1\t1'] else 'missing' if len(users)==1 and users[0].startswith('0\t') else 'review'
    if result['account']=='ready':
        result['leastPrivilege']=rights(query(GRANTS))
    result['state']='checked'


def run():
    result=dict(state='unknown',columns=None,innodb=None,index='unknown',primary=None,
                account='unknown',leastPrivilege=None,installed=False,cnf=False,enabled=False,wechatActive=False)
    try:
        if os.getuid()!=0 or 'VERSION_ID="13"' not in Path('/etc/os-release').read_text() or not Path('/etc/viteai-product').is_dir():
            raise ValueError()
        result['installed']=Path('/usr/sbin/viteai-e049').is_file()
        cnf=Path('/etc/viteai-e049/mysql.cnf')
        result['cnf']=cnf.is_file() and cnf.resolve()==cnf and cnf.stat().st_uid==0 and cnf.stat().st_mode&0o777==0o600
        for name,k in [('viteai-e039.timer','wechatActive'),('viteai-e049.timer','enabled')]:
            result[k]=sp.run(['systemctl','is-active','--quiet',name],env=ENV,timeout=3).returncode==0
        guard()
        args=['/usr/bin/mysql','--no-defaults','--protocol=SOCKET','--socket=/run/mysqld/mysqld.sock',
              '--user=root','--password','--connect-timeout=1','--skip-reconnect','--batch','--skip-column-names',
              '--unbuffered','--no-auto-rehash','--local-infile=0']
        with sp.Popen(args,env=ENV,stdin=sp.PIPE,stdout=sp.PIPE,bufsize=0) as p:
            try:
                inspect(lambda sql:fetch(p,sql),result)
            finally:
                p.stdin.close()
                try:p.wait(1)
                except sp.TimeoutExpired:p.kill()
    except InterruptedError:
        result['state']='pressure'
    except Exception:
        result['state']='unconfirmed'
    result['at']=int(time.time()*1000)
    print('E049_META '+json.dumps(result),flush=True)


if __name__=='__main__':
    run()
