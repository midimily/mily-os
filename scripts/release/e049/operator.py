"""Local attended launcher. Passwords and API keys never pass through this process."""
from pathlib import Path
import sys
import subprocess as sp
import importlib.util

ROOT=Path(__file__).resolve().parents[3]
KIT=ROOT/'artifacts/e049-platform'
RELEASE='e049-8991974bfd505950d7657794'
PIN='7d84ed60d2e58d1e961035e93c01ed4f70e1cf5f6063569f28c5d2e3cd8d366e'
spec=importlib.util.spec_from_file_location('platform_operator',ROOT/'scripts/release/e048/operator.py')
operator=importlib.util.module_from_spec(spec)
spec.loader.exec_module(operator)

def run(action):
    operator.require(action in ('status','publish','start') and sys.stdin.isatty() and sys.stdout.isatty())
    if action=='start':
        print('保留公众号队列。mily-os 备份并切换到 E049，网站会短暂停写。')
        print('第一步使用 mily-os 的 SSH 密码。第二步单独确认每 5 分钟付费分析。')
        if input('输入 PUBLISH 继续，回车取消 > ')!='PUBLISH':
            return
    data=operator.run('status' if action=='status' else 'publish',release=RELEASE,kit=KIT,pin=PIN)
    if action=='start':
        operator.require(data.get('receivedAfterRotation') and data['state']=='configured')
        print('已核实生产计划和入库。再次输入 mily-os SSH 密码，随后按提示确认费率和 API Key。',flush=True)
        sp.run(['python3','-I','-B',KIT/'field.py','ai-enable'],check=True)

if __name__=='__main__':
    try:
        operator.require(len(sys.argv)==2)
        run(sys.argv[1])
    except (Exception,KeyboardInterrupt):
        sys.exit('未确认完成。先看网页版本与 ai-status，勿重复发放凭据。')
