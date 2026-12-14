#!/bin/bash
# Mac -> the designated E025 VPS. Compatible with the system Bash 3.2.
set -euo pipefail
umask 077
export LC_ALL=C
unset CDPATH

batch=no
if [[ ${1-} == --batch ]]; then
  batch=yes
  export SSH_ASKPASS_REQUIRE=never
  shift
fi
if (( $# )); then
  printf 'Usage: bash scripts/release/e025/publish.sh [--batch]\n' >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/../../.." && pwd -P)
cd "$root/artifacts/e025-direct"
archive=mily-os-platform_0.1.0-alpha.1-test.e025_linux_amd64.tar.gz
endpoint=$(python3 -I -B "$root/scripts/release/e025/target.py" "$root/.local/e025-ssh/target")
read -r ip host_pin <<< "$endpoint"
target=root@$ip
url=https://mily.midimily.com:8447/

# Feed this verifier over stdin. Never execute code from the upload until the
# public key, both inventories, archive signature and release identity agree.
e025_verifier() {
  cat <<'PY'
import hashlib, json, os, re, shutil, subprocess, sys, tarfile
from pathlib import Path

pin = '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160'
version = '0.1.0-alpha.1-test.e025'
package = f'mily-os-platform_{version}_linux_amd64.tar.gz'
public = 'test-signing-public.pem'
index = 'release-index.json'
sums = 'SHA256SUMS'
outer = {package, package + '.sig', public, index}

def require(ok, reason):
    if not ok:
        raise SystemExit('E025 verification failed: ' + reason)

def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()

def verify(directory, name):
    subprocess.run(['openssl', 'pkeyutl', '-verify', '-rawin', '-pubin',
                    '-inkey', public, '-in', directory / name,
                    '-sigfile', directory / (name + '.sig')],
                   check=True, stdout=subprocess.DEVNULL)

def inventory(directory, expected):
    verify(directory, sums)
    records = {}
    for line in (directory / sums).read_text('ascii').splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})  ([A-Za-z0-9_./-]+)', line)
        require(match, 'invalid checksum record')
        checksum, name = match.groups()
        require(name in expected and name not in records, 'unexpected or duplicate path ' + name)
        require(digest(directory / name) == checksum, 'checksum mismatch ' + name)
        records[name] = checksum
    require(records.keys() == expected, 'incomplete checksums')
    return records

def unpack():
    # USTAR created by archive.py, in parent-first order. Write once under
    # a fresh directory. Never follow links, restore ownership or setuid bits.
    files = set()
    with tarfile.open(package, 'r|gz') as archive:
        for member in archive:
            name = member.name
            parts = name.split('/')
            require(parts[0] == 'E025' and not {'', '.', '..'}.intersection(parts)
                    and member.uid == member.gid == 0, 'invalid tar path or owner')
            path = Path(name)
            if member.isdir():
                require(member.mode == 0o755, 'invalid directory mode')
                path.mkdir()
            else:
                require(len(parts) > 1 and member.isfile(), 'invalid tar member')
                item = name[5:]
                executable = item in ('bin/node', 'bin/workerd') or (len(parts) == 2 and item.endswith('.py'))
                require(member.mode == (0o755 if executable else 0o644), 'invalid mode ' + name)
                with archive.extractfile(member) as source, path.open('xb') as dest:
                    shutil.copyfileobj(source, dest, 1024 * 1024)
                files.add(item)
            path.chmod(member.mode)
    return files

remote = sys.argv[1] == 'apply'
require((remote and len(sys.argv) == 3) or sys.argv[1:] == ['verify'], 'invalid operation')
if remote:
    require(os.getuid() == 0 and Path.cwd().stat().st_mode & 0o777 == 0o700, 'private staging required')
    require(set(os.listdir()) == outer | {sums, sums + '.sig'}, 'unexpected staging contents')
for name in outer | {sums, sums + '.sig'}:
    require(Path(name).is_file() and not Path(name).is_symlink(), 'missing or unsafe ' + name)
der = subprocess.check_output(['openssl', 'pkey', '-pubin', '-in', public, '-outform', 'DER'])
require(hashlib.sha256(der).hexdigest() == pin, 'untrusted signing key')
inventory(Path('.'), outer)
verify(Path('.'), package)
release = json.loads(Path(index).read_bytes())
expected = dict(format=1, role='platform', version=version, archive=package,
                sourceReleaseId='e024-a3973327e68936685c942f8c', targetVersion='0.1.0-alpha.1',
                debian='12', arch='amd64', origin='https://mily.midimily.com:8447',
                publicKeyFingerprintSha256DER=pin)
require(all(release.get(k) == v for k, v in expected.items()), 'release target mismatch')
require(re.fullmatch(r'e025-[a-f0-9]{24}', release['releaseId']), 'invalid release ID')
identity = release['releaseId'] + '-' + digest(Path(sums))
if not remote:
    print(identity)
    sys.exit(0)
require(identity == sys.argv[2], 'received a different build')
files = unpack()
app = Path('E025')
for name in (index, public):
    require((app / name).read_bytes() == Path(name).read_bytes(), 'inner/outer mismatch ' + name)
payload = inventory(app, files - {sums, sums + '.sig'})
payload.pop(index)
data = json.dumps({'version': version, 'payload': dict(sorted(payload.items()))}, indent=2) + '\n'
require(release['releaseId'] == 'e025-' + hashlib.sha256(data.encode()).hexdigest()[:24],
        'release ID does not match payload')
print('Verified E025 package', release['releaseId'], flush=True)
os.chdir(app)
os.execv('/usr/bin/python3', ['/usr/bin/python3', '-I', '-B', './deploy.py', 'apply'])
PY
}

# macOS ships LibreSSL. Prefer the OpenSSL 3 from Homebrew for Ed25519.
identity=$(e025_verifier | PATH="/opt/homebrew/opt/openssl@3/bin:/usr/local/opt/openssl@3/bin:$PATH" \
  python3 -I -B - verify)
[[ $identity =~ ^e025-[0-9a-f]{24}-[0-9a-f]{64}$ ]] || exit 1
printf 'Verified local build %s\n' "$identity"
tmp=$(mktemp -d /tmp/mily-e025.XXXXXXXXXX)
owned=no
control="$root/.local/e025-ssh/control"
e025_cleanup() {
  if [[ $owned == yes && -S $control ]]; then
    ssh -F /dev/null -o BatchMode=yes -S "$control" -O exit "$target" >/dev/null 2>&1 || true
  fi
  rm -f "$tmp/known_hosts"
  rmdir "$tmp" 2>/dev/null || true
}
trap e025_cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# Require the pinned ED25519 record in the operator's existing known_hosts.
ssh-keygen -F "$ip" -f "$HOME/.ssh/known_hosts" | awk '$2=="ssh-ed25519"' >"$tmp/known_hosts"
if [[ $(ssh-keygen -l -E sha256 -f "$tmp/known_hosts" | awk '{print $2}') != "$host_pin" ]]; then
  printf 'Stopped: trusted VPS host key missing or changed.\n' >&2
  exit 1
fi
options=(-F /dev/null -o StrictHostKeyChecking=yes -o UpdateHostKeys=no
  -o UserKnownHostsFile="$tmp/known_hosts" -o GlobalKnownHostsFile=/dev/null
  -o HostKeyAlgorithms=ssh-ed25519 -o ClearAllForwardings=yes
  -o ForwardX11=no -o ForwardAgent=no -o ConnectTimeout=10 -o ConnectionAttempts=1
  -o ServerAliveInterval=15 -o ServerAliveCountMax=3)
if [[ -S $control && ! -L $control ]] && ssh "${options[@]}" -o BatchMode=yes \
    -S "$control" -O check "$target" >/dev/null 2>&1; then
  printf 'Reusing the existing E025 SSH connection.\n'
else
  control="$tmp/control"
  owned=yes
  ssh "${options[@]}" -o BatchMode="$batch" -o NumberOfPasswordPrompts=1 \
    -S "$control" -M -fNT "$target"
fi
# Fail closed if the selected master exits between commands. No fallback SSH
# session, password prompt, port forwarding or mutation of a shared master.
client=("${options[@]}" -o BatchMode=yes -o ControlMaster=no -o ControlPath="$control" -o ProxyCommand=false)
nonce=$(python3 -I -B -c 'import secrets; print(secrets.token_hex(12))')
[[ $nonce =~ ^[0-9a-f]{24}$ ]] || exit 1
stage="/root/mily-e025-input.$nonce"
printf 'Staging at %s:%s\n' "$target" "$stage"
# Generate the path locally. No SSH login banner is ever parsed as a path.
ssh "${client[@]}" -T "$target" /bin/bash -s -- "$host_pin" "$stage" <<'REMOTE'
set -euo pipefail
umask 077
[[ $(id -u) == 0 ]]
[[ $(ssh-keygen -l -E sha256 -f /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}') == "$1" ]]
mkdir -m 0700 -- "$2"
REMOTE
scp -B "${client[@]}" "$archive" "$archive.sig" test-signing-public.pem \
  SHA256SUMS SHA256SUMS.sig release-index.json "$target:$stage/"
e025_verifier | ssh "${client[@]}" -T "$target" \
  "cd '$stage' && umask 077 && PATH=/usr/bin:/bin /usr/bin/python3 -I -B - apply '$identity'"

if ! status=$(curl -q --noproxy '*' --proto '=https' --connect-timeout 5 --max-time 20 \
  -sS -o /dev/null -w '%{http_code}' "$url") || [[ $status != 200 ]]; then
  printf 'Remote apply completed. Mac HTTPS verification failed for %s (HTTP %s).\n' "$url" "$status" >&2
  exit 1
fi
printf 'Mac verified HTTPS certificate and HTTP 200 at %s\n' "$url"
