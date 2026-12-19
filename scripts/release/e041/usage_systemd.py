"""Verify the summary job and rollback in the dedicated VM with disposable paths and users."""
import hashlib
import json
from pathlib import Path
import subprocess as sp
import sys

folder=Path(sys.argv[1]).resolve()
root=Path(__file__).resolve().parents[3]
sp.run(['bash',folder/'field.sh','verify'],check=True)
info=json.loads((folder/'release-index.json').read_bytes())
files={}
for name in ['upgrade.py','core.py','usage.py','mily-ai-usage.service','mily-ai-usage.timer']:
    data=(folder/'E042'/name).read_bytes()
    assert hashlib.sha256(data).hexdigest()==info['tooling'][name]
    files[name]=data.decode()
files['old.py']=(root/'deploy/e025/deploy.py').read_text()
if sys.argv[2:] == ['--e043']:
    files['snapshot.py']=(root/'scripts/release/e043/snapshot.py').read_text()
script=r"""
import os,secrets,time,subprocess,json,sqlite3,importlib.util,tempfile,shutil
from pathlib import Path
def load(file):
    spec=importlib.util.spec_from_file_location(file.stem,file)
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
assert Path('/run/systemd/system').is_dir()
name='mily-cost-lab-'+secrets.token_hex(5)
out=Path('/run')/name
with tempfile.TemporaryDirectory(dir='/run',prefix='mily-bill-') as tmp:
    work=Path(tmp)
    work.chmod(0o755)
    private=work/'ledger'
    private.mkdir(mode=0o700)
    os.chown(private,65534,65534)
    db=private/'cost.sqlite'
    with sqlite3.connect(db) as con:
        con.execute('CREATE TABLE analysis_cost(day,model,pending,amount,input_rate,output_rate,input,output,limit_input)')
        con.execute("INSERT INTO analysis_cost VALUES(date('now'),'fixture-2026-03-17',0,444000,750,4500,202,65,8192)")
    con.close()
    os.chown(db,65534,65534)
    db.chmod(0o600)
    for file,src in inputs.items():
        if file not in ('old.py','core.py'):
            src=src.replace('/var/lib/mily-analysis',str(private)).replace('/opt/mily-os/RELEASE_ID',str(work))
            src=src.replace('mily-analysis','nobody').replace('mily-platform','daemon').replace('mily-ai-usage',name)
            src=src.replace('90s','4s').replace('AccuracySec=5s','AccuracySec=1s')
        (work/file.replace('mily-ai-usage',name)).write_text(src)
    old=load(work/'old.py')
    old.USER='daemon'
    upgrade=load(work/'upgrade.py')
    assert not any(p.exists() for p in upgrade.usage_units())
    assert not out.exists()
    try:
        upgrade.start_usage(old)
        report=out/'summary.json'
        first=json.loads(report.read_text())
        assert first['rows'][0]['settled']==444000
        assert subprocess.run(['runuser','-u','daemon','--','test','-r',db]).returncode!=0
        for _ in range(30):
            if json.loads(report.read_text())['asOf']>first['asOf']: break
            time.sleep(.5)
        else: raise RuntimeError('missed second sync')
        upgrade.start_usage(old)
        status=old.show(upgrade.USAGE_SERVICE,'Result','PrivateNetwork','CPUUsageNSec','MemoryPeak')
        print(status)
        assert status['Result']=='success' and status['PrivateNetwork']=='yes'
        if 'snapshot.py' in inputs:
            reader=(work/'snapshot.py').read_text()
            def read(user,source):
                return subprocess.run(['runuser','-u',user,'--','nice','-n','15','/usr/bin/python3','-I','-B',
                                       '-c',reader,source],cwd=work,capture_output=True,timeout=8)
            web=read('daemon','web')
            ledger=read('nobody','ledger')
            assert web.returncode==ledger.returncode==0, (web.stderr,ledger.stderr)
            a,b=map(json.loads,[web.stdout,ledger.stdout])
            assert a['digest']==b['digest'] and a['settled']==b['settled']==444000
            assert a['calls']==1 and a['input']==202 and a['output']==65 and b['pending'] is False
            assert b'fixture' not in web.stdout+ledger.stdout
            assert read('daemon','ledger').returncode and read('nobody','web').returncode
            print('PASS E043 projected monthly totals, private reader identities and denied cross-reads')
    finally:
        upgrade.stop_usage(old)
        if out.exists(): shutil.rmtree(out)
    assert not any(p.exists() for p in upgrade.usage_units())
    print('PASS original mode 0600, web restricted to summary, repeated sync and rollback')
"""
sp.run(['colima','ssh','--profile','mily-os-p0','--','sudo','-n','/usr/bin/python3','-I','-B','-'],
    input='inputs='+repr(files)+'\n'+script,text=True,check=True,timeout=100)
