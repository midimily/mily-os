"""Mac maintenance CLI. Check E042 from outside and on B without deploying another release."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent/'e039'))
import observe as obs

obs.select_diagnosis_release()
require = obs.require
ORIGIN = 'https://mily.midimily.com:8447'
ASSETS = {'/':'index.html','/app.js':'app.js','/style.css':'style.css'}
LIMIT = 10_000_000_000
WARNING = 6_000_000_000
HOME = obs.ROOT/'.local/e043'
DELIMITER = '__E043_USAGE__'


def decode(data):
    return json.loads(data, object_pairs_hook=obs.unique)


def manifest(info, raw):
    require(info['origin'] == ORIGIN and hashlib.sha256(raw).hexdigest() == info['application'])
    app = decode(raw)
    require(app['buildId'] == info['buildId'])
    files = {path:app['files'][name] for path,name in ASSETS.items()}
    require(all(re.fullmatch('[0-9a-f]{64}', value) for value in files.values()))
    return files


def public(files):
    checks = {}
    for path, digest in files.items():
        try:
            result = subprocess.run(['curl','-q','--noproxy','*','--proto','=https','--connect-timeout','6',
                '--max-time','15','--max-filesize','524288','-fsS','-w','\n%{response_code}|%{remote_ip}',
                ORIGIN+path], stdin=subprocess.DEVNULL, capture_output=True, timeout=18)
            body, _, meta = result.stdout.rpartition(b'\n')
            code, _, peer = meta.partition(b'|')
            if result.returncode or code != b'200':
                state = 'unavailable'
            elif hashlib.sha256(body).hexdigest() != digest:
                state = 'digest_mismatch'
            elif peer != obs.HOST.encode():
                state = 'peer_unconfirmed'
            else:
                state = 'matched'
        except (OSError, subprocess.TimeoutExpired):
            state = 'unavailable'
        checks[ASSETS[path]] = state
    good = len(checks) == len(ASSETS) and set(checks.values()) == {'matched'}
    return dict(release=obs.RELEASE, checkedAt=time.time_ns()//1000000, assets=checks,
                state='matched' if good else 'review', login='not_checked')


def command():
    base = obs.command()
    field, info = obs.verified_operator()
    usage = field.remote('usage-status', info)
    end = 'exec /usr/bin/python3 -I -B ./upgrade.py usage-status\n'
    require(usage.endswith(end) and base.startswith(usage[:-len(end)]) and base.endswith(obs.STAMP))
    reader = (HERE/'snapshot.py').read_text()
    commands = [end.removeprefix('exec ').strip()]
    for user, source in [('mily-platform','web'), ('mily-analysis','ledger')]:
        commands.append(shlex.join(['runuser','-u',user,'--','timeout','12','nice','-n','15','/usr/bin/python3','-I','-B',
                                    '-c',reader,source]))
    # A missing timer must not suppress valid platform observations. Bracket ALL
    # checks with the same service identity to reject a concurrent restart.
    return (base[:-len(obs.STAMP)] + 'echo '+DELIMITER+'\n' +
            'if (\n' + ' &&\n'.join(commands) + '\n); then echo OK; else echo FAILED; fi\n' + obs.STAMP)


def bill(lines, start, end):
    if len(lines) != 4 or lines[-1] != b'OK':
        return dict(state='unavailable')
    control, web, ledger = map(decode, lines[:3])
    unit = control['usage']
    require(unit['timer'] == 'active' and unit['snapshot'] == 'readable' and obs.count(unit['modelRequests']) == 0)
    require(start <= obs.count(ledger['asOf']) <= end and
            obs.count(unit['asOf']) <= obs.count(web['asOf']) <= ledger['asOf'])
    for row, source in [(web,'web'),(ledger,'ledger')]:
        require(row['source'] == source and type(row['pending']) is bool and
                re.fullmatch('[0-9a-f]{64}', row['digest']))
        for k in ('calls','input','output','held','settled','reserved'):
            obs.count(row[k])
        require(row['held'] <= min(int(row['pending']), row['calls']) and
                bool(row['held']) == bool(row['reserved']) and row['settled']+row['reserved'] <= 100_000_000_000)
    if end-web['asOf'] >= 240000 or web['asOf']//obs.DAY != end//obs.DAY:
        return dict(state='stale')
    month = datetime.fromtimestamp(end//1000, timezone.utc).strftime('%Y-%m')
    require(ledger['month'] == month)
    if any(web[k] != v for k,v in ledger.items() if k not in ('source','asOf')):
        return dict(state='mismatch')
    settled, reserved = ledger['settled'],ledger['reserved']
    remaining = max(0, LIMIT-settled-reserved)
    return dict(state='matched', month=month, asOf=web['asOf'], calls=ledger['calls'],
                inputTokens=ledger['input'], outputTokens=ledger['output'], pending=ledger['pending'],
                settledNanoUsd=settled, reservedNanoUsd=reserved, remainingNanoUsd=remaining,
                limitNanoUsd=LIMIT, warningThresholdNanoUsd=WARNING, warningActive=settled>=WARNING,
                budgetHold=ledger['pending'] or remaining==0, modelRequests=0)


def assess(raw, local_ms, outside):
    require(0 < len(raw) <= 73728)
    lines = [line for line in raw.splitlines() if line.strip()]
    require(len(lines) >= 10 and lines[7] == DELIMITER.encode() and lines.count(DELIMITER.encode()) == 1)
    report = obs.assess(b'\n'.join(lines[:7]+lines[-1:]), local_ms)
    now = report['observedAt']
    try:
        costs = bill(lines[8:-1], decode(lines[0])['now'], now)
    except (KeyError, ValueError, TypeError, OverflowError):
        costs = dict(state='invalid')
    require(outside['release'] == report['release'])
    gaps = list(report['gaps'])
    if outside['state'] != 'matched' or abs(now-outside['checkedAt']) > 300000:
        gaps.append('public_recheck')
    if costs['state'] != 'matched':
        gaps.append('cost_'+costs['state'])
    elif costs['pending']:
        gaps.append('cost_pending')
    elif costs['month'] == '2026-12' and (not costs['calls'] or costs['settledNanoUsd'] < 444000
            or costs['inputTokens'] < 202 or costs['outputTokens'] < 65):
        gaps.append('review_known_trial')
    return dict(format=1, observedAt=now, public=outside, platform=report, costs=costs, gaps=gaps,
                review='needed' if gaps else 'observed', login='not_checked', productionHealth='unknown',
                capacityValidated=False, approvalMonitoring='not_checked', coldRecovery='not_checked')


def private_dir(folder):
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    s = folder.stat()
    require(folder.resolve(strict=True) == folder and s.st_uid == os.getuid() and not s.st_mode & 0o077)


def save(report, folder):
    private_dir(folder)
    path = folder/(datetime.fromtimestamp(report['observedAt']/1000,timezone.utc).strftime('%Y%m%dT%H%M%S')
                   + f"{report['observedAt']%1000:03d}Z.json")
    with path.open('x') as fp:
        json.dump(report,fp,ensure_ascii=False,separators=(',',':'))
        fp.write('\n')
    return path


def usd(amount):
    return f'${amount//10**9}.{amount%10**9:09d}'


def describe(result):
    platform = result['platform']
    obs.describe(platform)
    sizes = platform['operating'].get('MiB',{})
    for key, label in [('memory','服务内存'),('swap','服务交换空间'),('available','主机可用内存')]:
        v = sizes.get(key)
        if v:
            print(f"{label} · 最近 24 小时已有采样 {v['min']}–{v['max']} MiB · 最新 {v['last']} MiB")
    if not platform['gaps']:
        print('B 的本轮连续性与轮换记录已齐，可执行 pnpm --silent platform:e042:continuous check 1848 核对 A 与 B。')
    elif set(platform['gaps']) <= {'day_short','rotation_missing_host','rotation_missing_application'}:
        print('保留 B 当前进程，等待全天窗口和自然轮换，不需要再次发布。')
    else:
        print('B 仍有待核项，先检查采样窗口、资源及轮换记录。')


def main(args):
    require(args in (['check'], ['public'], ['verify']))
    _, info = obs.verified_operator()
    files = manifest(info,(obs.BUNDLE/'E042/app/release.json').read_bytes())
    if args == ['verify']:
        subprocess.run(['/bin/bash','-n'],input=command().encode(),check=True)
        print('E043 本地验签通过',obs.RELEASE)
        return
    outside = public(files)
    print('公网核对',json.dumps(outside,separators=(',',':')),flush=True)
    if args == ['public']:
        sys.exit(0 if outside['state']=='matched' else 2)
    print('只读检查 B',obs.HOST,'，不重启，不调用模型。',flush=True)
    raw = obs.fetch(command())
    result = assess(raw, time.time_ns()//1000000, outside)
    path = save(result,HOME/'reviews')
    describe(result)
    costs = result['costs']
    if costs['state'] == 'matched':
        print(f"平台费用 · UTC {costs['month']} · {costs['calls']} 次 · 输入 {costs['inputTokens']} · 输出 {costs['outputTokens']}")
        print('已结算估算',usd(costs['settledNanoUsd']),'预留',usd(costs['reservedNanoUsd']),
              '剩余',usd(costs['remainingNanoUsd']),'月上限 $10 · 预警 $6')
        if costs['budgetHold']:
            print('已触发预算或待核限制，保持停用。')
    else:
        print('费用核对',costs['state'],'。检查 R3、定时器和账本，禁止重建账本。')
    print('脱敏报告',path.relative_to(obs.ROOT))
    print(json.dumps(dict(review=result['review'],release=obs.RELEASE,gaps=result['gaps'],costs=costs,login='not_checked',
                          capacityValidated=False,productionHealth='unknown'),separators=(',',':')))
    # A short window is a valid observation. Do not make pnpm report it as a collection failure.


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main(sys.argv[1:])
    except Exception as exc:
        sys.exit('E043 未获得可核验的报告。检查 E042 签名包、B 服务、时钟和 SSH。'+type(exc).__name__)
