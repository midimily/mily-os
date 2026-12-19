"""Read-only B diagnostic. Report evidence separately, never a release authorization."""
import hashlib
import json
from pathlib import Path
import re
import subprocess as sp

UNIT = 'mily-platform-e025.service'
DROP = Path('/etc/systemd/system') / (UNIT+'.d') / '30-mily-overview.conf'
HOST = 'mily.midimily.com:8447'
ORIGIN = 'https://'+HOST
# Pinned public artifacts, independent of the installed index.
VERSIONS = {
    'E042': ('e042-90577ec204895ece92b71553', 'alpha-e042-f2f5b90f63d2ab117ce5cb19',
             '54fa8014575d562ad1462e3a2b8919309c9fb78ce15b9cfebd79195c3fdc8c35',
             '96d5130390af7e2d6632ddff75a027df73772f2cb8b61d536efef977a6c1687f'),
    'E041': ('e041-d28893078c0d57e2c3b3dc33', 'alpha-e041-c5a0cb1ab9771508feb9cc26',
             '41077f0dbc607f2204abf95d0ba917c8c1f92c7876013ce2b5341e23350dc528',
             '57eafd19dd09357b56bcc30a56d00b06163bb363452b3436b52395f6fdc4e19d'),
    'E038': ('e038-d7ab1f6d10314276799f3974', 'alpha-e038-bb8bf6cf65857fe57dff9e73',
             'a19c0c13e153b5631b2cd2c0f08581dab401cbdf15324ddbf0581c449bae87c7',
             '77c9ec658ea891b2f08f76edf12d41f6e3c19851f363131e813141793bdeef28'),
    'E037': ('e037-09abad1b0313dddacd1786fa', 'alpha-e037-9b4a0e6e35c9c8320705f1fd',
             'ec0f4ab1fa9eb8b8bebca40a04ece6633a50004c5c80939b7e1794b2744f3f7f',
             '655cfda91534f1071bd6d23b6e06d11eae5451476cebe577f51eae0bbe0b474c'),
    'E036': ('e036-4f56844f321c9f2eef86c61e', 'alpha-e036-c0cc5a5b763ca4204af905e8',
             '14638dceefdd4da1e39aa33adc50dce9ba9363a8961266219428658ce9e3c78e',
             '28dd23c972398d6756079382bb960910a21477d1d82552722e87be65d052619e'),
    'E035': ('e035-b78096a094b1767c45f80d9d', 'alpha-e035-1837828b56774b278b7ca840',
             '37dff66f3e8515365887872eec3b4653434761178cc03c8d44953f1c71175ade',
             '9f1152b3594df17fdb614e9c3406392c532a189138a483d2c3f321487c101c21'),
    'E030-B': ('e030b-c353755f8a5c36386535eb9a', 'alpha-e030b-12d4fbc34847f05288bbc525',
               '0272c81a2c134af6c41e3bdc101a2bc5a8c55e330e31a8351fcc3a87c9e34fa3',
               '4456d90cacc45ed19238809581cbe273b706afbc34213a2730e1bc639f927239'),
    'E034': ('e034-9b292c80c36ff3befbfb120e', 'alpha-e034-949ca317f670ead737783a74',
             'f5c06635b73c5410e37b40f6428d4f64179dda7711c97e3e47f658a65aadc6f9',
             '43c0c65524e064b9c70bddea05e014529dc9e2e2b6df3b56fd54e11d6ba4d39e')
}


def query(*args):
    try:
        return sp.check_output(args, stdin=sp.DEVNULL, stderr=sp.DEVNULL, timeout=10,
                               env={'LANG':'C.UTF-8','PATH':'/usr/bin:/usr/sbin:/bin:/sbin'})
    except (OSError, sp.SubprocessError):
        return None


def service():
    raw = query('systemctl','show',UNIT,'--property=ActiveState,MainPID,InvocationID,NRestarts')
    return dict(line.split('=',1) for line in (raw or b'').decode(errors='replace').splitlines() if '=' in line)


def configured():
    try:
        text = DROP.read_text()
    except (OSError, UnicodeError):
        return 'unknown'
    # R2 changes only the management tool. Both mounts serve the exact E034 app.
    if text == '[Service]\nBindReadOnlyPaths=/opt/mily-os/e034-97bd3d89c18cdd2eb4d09604/app:/opt/mily-os/e025/app\n':
        return 'E034'
    for version,(release,*_) in VERSIONS.items():
        if text == f'[Service]\nBindReadOnlyPaths=/opt/mily-os/{release}/app:/opt/mily-os/e025/app\n':
            return version
    return 'unknown'


def evidence(lines, version):
    # Same event order as E025 identity_ready. Never return logs or arbitrary fields.
    result = {'identityEvent':'not_observed'}
    for line in lines:
        try:
            entry = json.loads(line)
        except (ValueError, RecursionError):
            continue
        if not isinstance(entry,dict):
            continue
        event = entry.get('event')
        if event == 'identity_unavailable' or (event == 'ready' and entry.get('identityAvailable') is not True):
            failure = entry.get('identityFailure')
            result = {'identityEvent':'unavailable', 'failure':failure if failure in
                      ('startup_timeout','process_exit','spawn_error') else 'unspecified'}
        elif event == 'ready':
            build = next((v for v,meta in VERSIONS.items() if meta[1]==entry.get('buildId')), 'unknown')
            result = {'identityEvent':'reported_ready', 'journalBuild':build}
            if entry.get('origin') != ORIGIN:
                result['identityEvent'] = 'origin_mismatch'
            elif build == 'unknown' or build != version:
                result['identityEvent'] = 'build_unconfirmed' if version == 'unknown' else 'build_mismatch'
    return result


def journal(invocation, version):
    if not re.fullmatch('[a-f0-9]{32}',invocation):
        return {'identityEvent':'no_invocation'}
    # Stream the current launch only. Do not limit to a recent tail that may omit startup.
    try:
        with sp.Popen(['timeout','10','journalctl','-b','--quiet','--no-pager','-o','cat',
                       '_SYSTEMD_INVOCATION_ID='+invocation], stdin=sp.DEVNULL, stdout=sp.PIPE,
                      stderr=sp.DEVNULL,env={'LANG':'C.UTF-8','PATH':'/usr/bin:/bin'}) as proc:
            result = evidence(proc.stdout,version)
            if proc.wait()==0:
                return result
    except OSError:
        pass
    return {'identityEvent':'journal_error'}


def listeners():
    data = query('ss','-H','-ltn','( sport = :8447 or sport = :3011 )')
    if data is None:
        return {'listeners':'unknown'}
    addresses = [line.split()[3] for line in data.splitlines() if len(line.split()) >= 4]
    return {'listeners': 'expected' if sorted(addresses)==[b'0.0.0.0:8447',b'127.0.0.1:3011'] else 'unexpected',
            'public8447':b'0.0.0.0:8447' in addresses,'loopback3011':b'127.0.0.1:3011' in addresses}


def web():
    assets = []
    for path in ('/','/app.js'):
        data = query('curl','-q','--noproxy','*','--resolve',HOST+':127.0.0.1',
                     '--max-time','5','--max-filesize','524288','-sS','-w','%{http_code}',ORIGIN+path)
        if not data or data[-3:] != b'200':
            return {'localHttps':'unconfirmed','servedAssets':'unknown'}
        assets.append(hashlib.sha256(data[:-3]).hexdigest())
    version = next((v for v,meta in VERSIONS.items() if list(meta[2:])==assets),'unknown')
    return {'localHttps':'200','servedAssets':version}


def report():
    before = service()
    version = configured()
    invocation = before.get('InvocationID','')
    state = before.get('ActiveState')
    result = {'configured':version,'service':state if state in ('active','inactive','failed') else 'unknown',
              'login':'not_checked','productionHealth':'unknown'}
    result.update(journal(invocation,version))
    result.update(listeners())
    result.update(web())
    result['stable'] = bool(invocation and before==service() and version==configured())
    return result


if __name__=='__main__':
    inventory = Path('/opt/mily-os/e025/SHA256SUMS')
    if not inventory.is_file() or hashlib.sha256(inventory.read_bytes()).hexdigest()!=(
            'd82e8271148524a2d5c4ca9f63534b80bcd832a4f750e9e7807ea22b1bc4dc09'):
        raise SystemExit('Expected E025 baseline on B')
    print(json.dumps(report()))
