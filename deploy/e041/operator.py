"""Manual B-only runbook commands. Never place a key in argv, environment or an on-disk file."""
import getpass
import time
import secrets
import json
import os
from pathlib import Path
import re
import resource
import subprocess as sp
import sys
import warnings

BASE = Path('/opt/mily-e041a')
STATE = Path('/var/lib/mily-analysis')
USER = 'mily-analysis'
# USD billionths per token, standard short-context text. Do not assume cached discounts.
FIRST = ('gpt-5.4-mini-2026-03-17', '750', '4500', '10000000')
RESERVE = 8192 * int(FIRST[1]) + 256 * int(FIRST[2])


def require(ok):
    if not ok:
        raise ValueError('refused')


def invoke(action, *args, data=b'', quiet=False):
    # Systemd supplies a pipe only during the explicitly authorized command.
    props = ['User='+USER, 'UMask=0077', 'MemoryMax=128M', 'CPUQuota=30%', 'TasksMax=32',
             'PrivateTmp=yes', 'PrivateDevices=yes', 'ProtectSystem=strict', 'ProtectHome=yes',
             'NoNewPrivileges=yes', 'ReadWritePaths='+str(STATE), 'LimitCORE=0', 'RuntimeMaxSec=25',
             'Restart=no', 'CapabilityBoundingSet=', 'RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX',
             'UnsetEnvironment=NODE_TLS_REJECT_UNAUTHORIZED NODE_OPTIONS NODE_EXTRA_CA_CERTS NODE_USE_ENV_PROXY']
    if action != 'send-once':
        props.append('PrivateNetwork=yes')
    command = ['systemd-run', '--quiet', '--pipe', '--wait', '--collect', '--unit=mily-ai-trial-'+secrets.token_hex(6)+'.service']
    for prop in props:
        command += ['-p', prop]
    result = sp.run([*command, str(BASE/'bin/node'), str(BASE/'deploy/e041/trial.mjs'), action, *args],
                    input=data, stdout=sp.PIPE, timeout=40)
    if result.stdout and (not quiet or result.returncode):
        print(json.dumps(json.loads(result.stdout)), flush=True)
    require(result.returncode == 0)
    return json.loads(result.stdout)


def first_trial():
    require(sys.stdin.isatty() and sys.stdout.isatty())
    if not os.path.lexists(STATE):
        print('B 上未找到平台账本。如有待恢复账本、未核销费用或不确定，请直接回车停止。')
        require(input('仅限首次建账，确认请输入 NEW-LEDGER > ') == 'NEW-LEDGER')
        main(['initialize-new-ledger'])
    balance = invoke('budget', quiet=True)
    if balance['pending'] or balance['todayCalls'] or balance['remainingNanoUsd'] < RESERVE:
        print('已有未核销预留、今日调用记录或余额不足。保持停用，先查 status。')
        raise ValueError('budget')
    plan = invoke('prepare', *FIRST, quiet=True)
    trial, digest = plan['trialId'], plan['digest']
    require(re.fullmatch('[a-f0-9]{32}',trial) and re.fullmatch('[a-f0-9]{64}',digest))
    require(invoke('review',trial,quiet=True) == plan)
    require(plan['scope']=='synthetic_only' and plan['budget']['policyCheck']=='matched')
    require(plan['budget']['maxReservationNanoUsd']==RESERVE and
            (plan['model'], str(plan['inputRate']), str(plan['outputRate']), str(plan['dailyLimitNanoUsd']))==FIRST)
    print('试验编号',trial, '审批摘要', digest, flush=True)
    print('仅向 OpenAI 发送三个合成问题代码和临时引用。无生产数据，无工具，禁用存储。')
    print('模型', FIRST[0], '· 标准价每百万输入 $0.75、输出 $4.50 · 最高预留 $0.007296 · UTC 日限 $0.01')
    print('请确认该模型和标准费率适用于当前 API 项目。如有额外费率或尚未获准，请回车退出。')
    require(input('只批准一次付费试验，输入 SEND-ONCE > ') == 'SEND-ONCE')
    require(plan['validUntil'] > time.time()*1000 + 5000)
    try:
        response = send_secret(trial,digest)
    finally:
        receipt = invoke('receipt',trial)
        after = invoke('budget')
    require(response.get('status')=='ranked' and response.get('httpStatus')==200 and
            response.get('dispatched') is True and receipt==response.get('receipt') and
            receipt.get('state')=='settled' and receipt['model']==FIRST[0] and receipt['trialId']==trial)
    amount=receipt['inputTokens']*int(FIRST[1])+receipt['outputTokens']*int(FIRST[2])
    require(0<amount<=RESERVE and receipt['amountNanoUsd']==amount and
            after['pending'] is False and after['month']==balance['month'] and
            after['settledNanoUsd']-balance['settledNanoUsd']==amount and
            after['calls']==balance['calls']+1)
    print('PASS · 合成排序完成，平台账本已核对。估算费用 $%.9f，仍请核对服务商用量。' % (amount/1e9))


def send_secret(trial, digest):
    warnings.simplefilter('error', getpass.GetPassWarning)
    key = getpass.getpass('B only · OpenAI API key (hidden): ')
    require(re.fullmatch('sk-[a-zA-Z0-9_-]{20,512}', key))
    return invoke('send-once',trial,digest,data=key.encode('ascii'))


def main(argv):
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    require(os.getuid() == 0 and Path(__file__).resolve() == BASE/'deploy/e041/operator.py')
    require(Path('/srv/mily-platform-e025').is_dir())
    require(argv)
    action, *args = argv
    if action == 'first' and not args:
        first_trial()
    elif action == 'initialize-new-ledger' and not args:
        # Only after the operator has established this is the first ledger.
        # Refuse even an empty directory on subsequent runs.
        STATE.mkdir(mode=0o700)
        import pwd
        user = pwd.getpwnam(USER)
        require(user.pw_uid != 0)
        os.chown(STATE, user.pw_uid, user.pw_gid)
        invoke(action)
    elif action == 'prepare' and len(args) == 4:
        require(re.fullmatch(r'[a-z0-9.-]{2,72}-\d{4}-\d{2}-\d{2}', args[0]))
        require(all(re.fullmatch('[1-9][0-9]{0,9}', n) for n in args[1:]))
        invoke(action, *args)
    elif action == 'budget' and not args:
        invoke(action)
    elif action in ('review', 'receipt') and len(args) == 1 and re.fullmatch('[a-f0-9]{32}', args[0]):
        invoke(action, *args)
    elif action == 'send-once' and len(args) == 2:
        require(sys.stdin.isatty() and sys.stdout.isatty())
        require(re.fullmatch('[a-f0-9]{32}', args[0]) and re.fullmatch('[a-f0-9]{64}', args[1]))
        review = invoke('review', args[0])
        require(review['digest'] == args[1] and review['budget']['policyCheck'] == 'matched')
        require(input('Approve ONE paid synthetic request? Type SEND-ONCE to confirm: ') == 'SEND-ONCE')
        send_secret(*args)
    else:
        raise ValueError('usage')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (Exception, KeyboardInterrupt):
        raise SystemExit('Stopped. Check budget and receipt. No automatic retry.') from None
