"""E028 B operator diagnostics over SSH stdin. Only emit fixed, redacted fields."""
import hashlib
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path('/opt/mily-os/e025')
INDEX = 'd37eb567df0d416a4e9f9c008da4022be45d1adc9b92585db6be1ba47d954922'
HOST = 'mily.midimily.com:8447'


def query(*args, timeout=5):
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL, check=True).stdout
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return None


def status():
    output = query('/usr/bin/python3', '-I', '-B', str(ROOT / 'deploy.py'), 'status', timeout=25)
    identity = 'unconfirmed'
    for line in (output or '').splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict) and event.get('identityReady') is True and event.get('https') == 200:
            identity = 'reported_ready'
    listeners = query('ss', '-H', '-ltn', '( sport = :8447 )')
    addresses = [row.split()[3] for row in (listeners or '').splitlines() if len(row.split()) >= 4]
    bind = 'unknown' if listeners is None else 'expected' if addresses == ['0.0.0.0:8447'] else 'unexpected'
    https = None
    if bind == 'expected':
        https = query('curl', '-q', '--noproxy', '*', '--resolve', HOST + ':127.0.0.1',
                      '--max-time', '4', '-sS', '-o', '/dev/null', '-w', '%{http_code}', 'https://' + HOST + '/')
    return {'identity': identity, 'listener8447': bind, 'localHttps': https if https and
            re.fullmatch('[1-5][0-9]{2}', https) else 'unconfirmed'}


def policies():
    # These are hints, never compute an effective verdict from a partial ruleset.
    ufw = query('ufw', 'status', 'verbose') or ''
    active = re.search(r'^Status: (active|inactive)$', ufw, re.M)
    default = re.search(r'^Default: (deny|reject|allow) \(incoming\)', ufw, re.M)
    # A rule scoped to B's IPv4 is displayed as "<address> 8447/tcp".
    # Report the action only. Do not infer a source match or an effective verdict.
    refs = re.findall(r'^(?:[0-9.]+(?:/[0-9]+)?[ \t]+)?8447(?:/tcp)?(?: on [^\s]+)?'
                      r'[ \t]+(ALLOW|DENY|REJECT|LIMIT)[ \t]+IN\b', ufw, re.M)
    rules = query('iptables', '-w', '1', '-S', 'INPUT') or ''
    ipt = re.search(r'^-P INPUT (ACCEPT|DROP)$', rules, re.M)
    nft = query('nft', '-j', 'list', 'chains')
    hooks = None
    if nft:
        try:
            chains = (item.get('chain', {}) for item in json.loads(nft)['nftables'])
            hooks = [c['policy'] for c in chains if c.get('hook') == 'input'
                     and c.get('family') in ('ip', 'inet') and c.get('policy') in ('accept', 'drop')]
        except (KeyError, ValueError, TypeError, AttributeError):
            pass
    return {'ufw': active[1] if active else 'unknown', 'ufwIncoming': default[1] if default else 'unknown',
            'ufw8447Actions': refs[:8] if active and active[1] == 'active' else None,
            'iptablesInputPolicy': ipt[1] if ipt else 'unknown', 'nftInputPolicies': hooks}


def handshake(connection):
    # Observe only handshake headers between this SSH peer and this local 8447 listener.
    try:
        peer, _, local, _ = connection.split()
        peer, local = IPv4Address(peer), IPv4Address(local)
    except ValueError:
        return {'observation': 'no_ipv4_session'}
    if not shutil.which('tcpdump') or not shutil.which('timeout'):
        return {'observation': 'tool_missing'}
    filt = (f'ip and tcp and ((src host {peer} and dst host {local} and dst port 8447 '
            'and tcp[13] & 18 = 2) or '
            f'(src host {local} and src port 8447 and dst host {peer} and tcp[13] & 18 = 18))')
    received = sent = 0
    started = False
    with subprocess.Popen(['timeout', '-s', 'INT', '-k', '2s', '10s', 'tcpdump', '-i', 'any', '-p',
                           '-nn', '-l', '-t', '-s', '80', '-c', '24', filt], text=True,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
        for line in proc.stdout:
            if 'listening on any' in line and not started:
                started = True
                print('E028_SYN_READY', flush=True)
            elif started and f' > {local}.8447: Flags [S' in line:
                received += 1
            elif started and f'{local}.8447 > {peer}.' in line and 'Flags [S' in line:
                sent += 1
        result = proc.wait()
    if not started or result not in (0, 124):
        return {'observation': 'unavailable'}
    return {'observation': 'ssh_peer_only', 'synIn': received, 'synAckOut': sent}


if __name__ == '__main__':
    connection = os.environ.get('SSH_CONNECTION', '')
    os.environ.clear()
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C')
    if (sys.argv[1:] not in (['status'], ['syn']) or not connection or os.geteuid() != 0 or
            hashlib.sha256((ROOT / 'release-index.json').read_bytes()).hexdigest() != INDEX):
        sys.exit('Expected the E028 reference E025 installation and an administrator SSH session')
    platform = status()
    print(json.dumps({'role': 'B', **platform, **policies()}), flush=True)
    if sys.argv[1] == 'syn':
        result = (handshake(connection) if platform['listener8447'] == 'expected'
                  else {'observation': 'listener_unconfirmed'})
        print(json.dumps(result))
