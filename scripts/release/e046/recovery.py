"""Interactive Mac-only front end for the existing E045 isolation check. No live restore."""
from contextlib import redirect_stdout
from datetime import datetime, timezone, timedelta
from io import StringIO
import json
import os
from pathlib import Path
import re
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'e043'))
import cold
from cold import obs, require

ZONE=timezone(timedelta(hours=8))


def candidates(raw,now):
    require(0<len(raw)<=4096)
    rows=cold.decode(raw)
    require(type(rows) is list and len(rows)<=5)
    seen=set()
    result=[]
    for row in rows:
        require(type(row) is dict and set(row)=={'backupAtMs','transaction'})
        tx=row['transaction']
        stamp=obs.count(row['backupAtMs'])
        require(0<stamp<=now and re.fullmatch(cold.TX,tx) and tx not in seen)
        seen.add(tx)
        label=datetime.fromtimestamp(stamp/1000,ZONE).isoformat(timespec='milliseconds')
        result.append((tx,label,stamp))
    require(len({r[1] for r in result})==len(result))
    return result


def choose(rows,folder,ask=input):
    require(rows)
    print('B 候选副本 · UTC+8 · 仅目录时间。请对照原升级记录，无法确认请回车停止。')
    for i,(tx,label,_) in enumerate(rows,1):
        saved=os.path.lexists(folder/(tx+'.json'))
        print(i,label,'本机已有封存记录' if saved else '未找到本机封存记录')
    choice=ask('选择已核实的副本序号 > ')
    if not choice:
        return
    require(choice in [str(i+1) for i in range(len(rows))])
    tx,label,stamp=rows[int(choice)-1]
    sealed=os.path.lexists(folder/(tx+'.json'))
    print('选定',label,'仅核对隔离副本，在线服务保持运行。')
    if sealed:
        if ask('输入 VERIFY 复核已封存的副本 > ')!='VERIFY':
            return
    else:
        print('首次封存会在 B 新建独立费用副本并在 Mac 留存首份摘要，随后再次登录复核。')
        if ask('确认维护权限和备份来源后输入 SEAL-VERIFY > ')!='SEAL-VERIFY':
            return
    return tx,stamp,sealed


def verify(selection,folder):
    tx,stamp,sealed=selection
    # Run the fixed operator in-process. Keep its private transaction and pins off stdout and argv.
    if not sealed:
        print('正在封存。若连接中断先查本机和 B 的封存状态，勿重复创建。',flush=True)
        with redirect_stdout(StringIO()):
            cold.main(['--e045','seal',tx])
    witness=cold.recall(folder,tx)
    require(witness['backupAtMs']==stamp)
    print('正在隔离复核，核对首次摘要、归档和费用账本。',flush=True)
    with redirect_stdout(StringIO()) as capture:
        cold.main(['--e045','verify',tx])
        result=cold.decode(capture.getvalue().splitlines()[-1].encode())
    require(result['witness']==witness and result['isolated'] is True and result['cutover'] is False
            and result['ledger']=='matched_at_check')
    complete=(witness['databases']==cold.DATABASES+['resources/platform.sqlite']
              and witness['archives']>=2 and witness['pending'] is False)
    print(json.dumps(dict(isolated=True,cutover=False,ledger='matched_at_check',
                          archives=witness['archives'],pending=witness['pending'],
                          beforeFirstGrantComplete=complete,offsite='not_checked',decision='hold')))
    print('隔离复核已记录。' if complete else '复核结束，数据库范围、归档或费用未决项仍需核对。')
    return 0 if complete else 2


def main():
    require(len(sys.argv)==1 and sys.stdin.isatty() and sys.stdout.isatty())
    obs.select_receiver_release()
    field,info=obs.verified_operator()
    folder=obs.ROOT/'.local/e045/cold'
    cold.private_dir(folder)
    print('只读列出 B 最近五份候选副本。不自动选择，不执行接管。',flush=True)
    rows=candidates(obs.fetch(cold.list_command(field,info)),time.time_ns()//1000000)
    if not rows:
        print('未找到候选副本。')
        return 2
    choice=choose(rows,folder)
    if not choice:
        print('已停止，未执行封存或复核。')
        return 2
    return verify(choice,folder)


if __name__=='__main__':
    os.umask(0o077)
    try:
        status=main()
    except (Exception,SystemExit,KeyboardInterrupt):
        print('未完成。请核对原 Mac、本机首份摘要、B 的副本和费用状态，不自动重试。',file=sys.stderr)
        status=1
    sys.exit(status)
