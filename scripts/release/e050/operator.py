"""Attended E050 switch and credential-free public asset check."""
import hashlib
import json
from pathlib import Path
import runpy
import subprocess as sp
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[3]
KIT = ROOT / 'artifacts/e050-platform'
RELEASE = 'e050-c6ef1ebff0667346cead9d03'
FIELD = '6cdcad083013f005cda2f513df4c575338fb2f64be960bc3e7a6d9e359f7f93b'
ARCHIVE = '89a202bdc68410d79b4d788c43f2b87f155b623a4502f943fe062f70896683f7'
base = runpy.run_path(str(ROOT / 'scripts/release/e048/operator.py'))
require = base['require']


def project(rows, now, release):
    data = base['project'](rows, now, release)
    bot = next(row['robot'] for row in reversed(rows) if 'robot' in row)
    require(bot['state'] in ('configured', 'expired', 'revoked', 'absent'))
    data['robot'] = {'state': bot['state']}
    for name in ('generation', 'issuedAt', 'expiresAt', 'lastReceivedMs'):
        value = bot[name]
        require(value is None or type(value) is int and value >= 0)
        data['robot'][name] = value
    data['backupVerified'] = any(row.get('backupVerified') is True for row in rows)
    data['alreadyActive'] = any(row.get('alreadyActive') is True for row in rows)
    for row in rows:
        if 'usage' in row:
            data['usageReadable'] = (row['usage'].get('snapshot') == 'readable' and
                                     row['usage'].get('timer') == 'active')
        if row.get('scope') == data['scope'] and type(row.get('timer')) is bool:
            require(row['state'] in ('ranked', 'pending', 'key', 'invalid', 'limit', 'unconfirmed'))
            data['aiTimer'] = row['timer']
            data['aiState'] = row['state']
            if type(row.get('observedAt')) is int:
                data['aiObservedAt'] = row['observedAt']
    return data


def public():
    field = KIT / 'field.py'
    require(hashlib.sha256(field.read_bytes()).hexdigest() == FIELD)
    info, _ = runpy.run_path(str(field))['verified']()
    require(info['releaseId'] == RELEASE and info['sha256'] == ARCHIVE)
    matches = {}
    with tarfile.open(KIT / info['archive']) as archive:
        for name in ('index.html', 'style.css', 'app.js'):
            url = 'https://mily.midimily.com:8447/' + ('' if name == 'index.html' else name)
            body = sp.check_output(['curl', '-q', '--proto', '=https', '--fail', '-sS',
                                    '--max-time', '18', '--max-filesize', '524288',
                                    '-w', '%{http_code}', url], timeout=24)
            contents = archive.extractfile('E050/app/' + name).read()
            matches[name] = body[-3:] == b'200' and body[:-3] == contents
    print(json.dumps({'expectedRelease': RELEASE, 'publicMatches': matches, 'login': 'not_checked'}))
    require(all(matches.values()))


def main(action):
    if action == 'public':
        return public()
    require(action in ('publish', 'status'))
    print('仅在此终端输入 mily-os 服务器 64.176.43.239 的 SSH 密码。输入时不显示字符。')
    result = base['run'](action, release=RELEASE, kit=KIT, pin=FIELD,
                         archive_digest=ARCHIVE, projector=project)
    print('企微机器人', result['robot']['state'], '· 测试计划', result['testRevision'])
    if action == 'publish':
        require(result['backupVerified'] or result['alreadyActive'])
        print('AI 定时器', result.get('aiTimer'), '· 分析状态', result.get('aiState'))
        print('已完成版本切换核对。请刷新 mily-os。')


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2)
        main(sys.argv[1])
    except (Exception, KeyboardInterrupt):
        if sys.argv[1:] == ['public']:
            sys.exit('尚未确认公网资源与签名版本一致。')
        sys.exit('操作结果待确认。请先执行 pnpm --silent platform:e050:status，勿重复发布。')
