"""Read-only E041-A ledger projection. No identity, key, prompt, request or scope is published."""
from contextlib import closing
from datetime import date, timedelta
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import tempfile
import time

LEDGER = Path('/var/lib/mily-analysis/cost.sqlite')
OUT = Path('/run/mily-ai-usage/summary.json')


def require(ok):
    if not ok:
        raise ValueError('invalid ledger')


def project(file, now):
    today = date(1970,1,1) + timedelta(days=now//86400000)
    start = (today.replace(day=1)-timedelta(days=1)).replace(day=1)
    st = file.lstat()
    require(file.resolve()==file and stat.S_ISREG(st.st_mode) and st.st_nlink==1 and
            st.st_uid==os.getuid() and st.st_mode & 0o077 == 0 and 0 < st.st_size <= 16*1024*1024)
    with closing(sqlite3.connect(file.as_uri()+'?mode=ro', uri=True, timeout=.1)) as db:
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('BEGIN')
        require(db.execute("SELECT type FROM sqlite_schema WHERE name='analysis_cost'").fetchone()==('table',))
        pending, = db.execute('SELECT count(*) FROM analysis_cost WHERE pending=1').fetchone()
        require(pending in (0,1))
        rows = db.execute('''SELECT day,model,count(*),sum(pending),coalesce(sum(input),0),coalesce(sum(output),0),
            sum(CASE WHEN pending=0 THEN amount ELSE 0 END),sum(CASE WHEN pending=1 THEN amount ELSE 0 END),
            sum(CASE WHEN pending IN (0,1) AND amount>=0 AND input_rate>0 AND output_rate>0 AND
            ((pending=0 AND input BETWEEN 0 AND limit_input AND output BETWEEN 0 AND 256
              AND amount=input*input_rate+output*output_rate) OR
             (pending=1 AND input IS NULL AND output IS NULL AND amount=limit_input*input_rate+256*output_rate))
              THEN 0 ELSE 1 END)
            FROM analysis_cost WHERE day>=? GROUP BY day,model ORDER BY day DESC,model LIMIT 257''',
            (start.isoformat(),)).fetchall()
        require(len(rows)<=256)
        values = []
        for day,model,calls,held,inp,out,settled,reserved,errors in rows:
            require(not errors and start.isoformat() <= day <= today.isoformat() and date.fromisoformat(day).isoformat()==day)
            require(re.fullmatch(r'[a-z0-9.-]{2,72}-[0-9]{4}-[0-9]{2}-[0-9]{2}',model))
            require(all(type(x) is int and 0<=x<2**53 for x in (calls,held,inp,out,settled,reserved)))
            values.append(dict(day=day,model=model,calls=calls,held=held,input=inp,output=out,
                               settled=settled,reserved=reserved))
        return dict(format=1,asOf=now,pending=bool(pending),rows=values)


def export(file, dest):
    try:
        result = project(file, time.time_ns()//1000000)
        data = json.dumps(result,separators=(',',':')).encode()
        require(len(data)<=65536)
        with tempfile.NamedTemporaryFile(dir=dest.parent,delete=False) as tmp:
            try:
                tmp.write(data)
                tmp.flush()
                os.fchmod(tmp.fileno(),0o640)
                os.replace(tmp.name,dest)
            finally:
                Path(tmp.name).unlink(missing_ok=True)
    except Exception:
        dest.unlink(missing_ok=True)
        raise


if __name__=='__main__':
    try:
        require(os.getuid()!=0 and len(sys.argv)==1)
        export(LEDGER,OUT)
    except Exception:
        sys.exit('AI usage unavailable')
