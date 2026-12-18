"""Mac operator check for the fixed E025 homepage. No login, upload or SSH."""
import json
from pathlib import Path
import runpy
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
HOST = 'mily.midimily.com'
ADDRESS = HOST + ':8447'


def resolver(ip):
    """Compare macOS resolver evidence, without printing the machine's DNS records."""
    try:
        output = subprocess.run(['/usr/bin/dscacheutil', '-q', 'host', '-a', 'name', HOST],
                                capture_output=True, text=True, timeout=6, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return 'unknown'
    addresses = {line.split(':', 1)[1].strip() for line in map(str.strip, output.splitlines())
                 if line.startswith(('ip_address:', 'ipv6_address:'))}
    if not addresses:
        return 'unknown'
    return 'target_only' if addresses == {ip} else 'unexpected_addresses'


def homepage(ip, pinned):
    # Keep the TLS server name and HTTP Host unchanged. Only override address resolution.
    args = ['/usr/bin/curl', '-q', '--noproxy', '*', '--connect-timeout', '8', '--max-time', '15',
            '-sS', '-o', '/dev/null', '-w',
            '%{http_code}|%{remote_ip}|%{time_namelookup}|%{time_connect}|%{time_appconnect}|%{time_total}']
    if pinned:
        args.extend(['-4', '--resolve', ADDRESS + ':' + ip])
    try:
        p = subprocess.run([*args, 'https://' + ADDRESS + '/'], capture_output=True, text=True,
                           timeout=18, stdin=subprocess.DEVNULL)
        code, peer, dns, tcp, tls, total = p.stdout.strip().split('|')
        return {'curl': p.returncode, 'http': code,
                'peer': 'target' if peer == ip else 'other' if peer else 'unknown',
                'dnsSec': float(dns), 'tcpSec': float(tcp), 'tlsSec': float(tls), 'totalSec': float(total)}
    except (OSError, subprocess.SubprocessError, ValueError):
        return {'error': 'measurement_unavailable'}


def compare(ip):
    report = {'resolver': resolver(ip), 'domain': homepage(ip, False), 'fixedIPv4': homepage(ip, True)}
    ok = report['resolver'] == 'target_only' and all(
        row.get('curl') == 0 and row.get('http') == '200' and row.get('peer') == 'target'
        for row in (report['domain'], report['fixedIPv4']))
    return report, 0 if ok else 2


if __name__ == '__main__':
    if len(sys.argv) != 1 or sys.platform != 'darwin':
        sys.exit('Run on the E025 Mac with no arguments.')
    endpoint = runpy.run_path(str(ROOT / 'scripts/release/e025/target.py'))['endpoint']
    try:
        ip = endpoint(ROOT / '.local/e025-ssh/target').split()[0]
    except (OSError, ValueError, RuntimeError):
        sys.exit('Check the existing E025 target file and its permissions before continuing.')
    result, status = compare(ip)
    print(json.dumps(result, separators=(',', ':')))
    sys.exit(status)
