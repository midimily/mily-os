#!/bin/sh
set -eu
[ "$#" -eq 0 ] || [ "$#" -eq 2 ] || { echo 'Usage: preflight.sh [SDK-directory trusted-SDK-public-key]' >&2; exit 2; }
[ "$(id -u)" -ne 0 ] || { echo 'Run as the non-root build/service user.' >&2; exit 2; }
[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] || { echo 'Linux amd64 required.' >&2; exit 2; }
sdk_dir=${1:-/opt/mily-sdk/e022-1}
sdk_key=${2:-/etc/mily-os/sdk-public.pem}
case "$sdk_dir" in /*) ;; *) echo 'Use an absolute SDK path.' >&2; exit 2;; esac
case "$sdk_key" in /*) ;; *) echo 'Use an absolute public-key path.' >&2; exit 2;; esac
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd -- "$source_dir"
python3 - <<'PY'
import pathlib, shutil
fields={k:v.strip('"') for k,v in (line.split('=',1) for line in pathlib.Path('/etc/os-release').read_text().splitlines() if '=' in line)}
if fields.get('ID')!='debian' or fields.get('VERSION_ID')!='12':raise SystemExit('Debian 12 required')
missing=[name for name in ['git','openssl','tar','systemctl','python3'] if not shutil.which(name)]
if missing:raise SystemExit('Missing host commands: '+','.join(missing))
if shutil.disk_usage('.').free < 3*1024**3:raise SystemExit('Reserve at least 3 GiB free for initial SDK/build work; data/backups need additional space')
PY
# Host tools verify the SDK before its runtime executes the shared memory policy.
python3 "$source_dir/deploy/source/sdk.py" verify "$source_dir/config/platform-build-lock.json" "$sdk_key" "$sdk_dir"
exec "$sdk_dir/runtime/bin/node" "$source_dir/scripts/release/source/resource-preflight.mjs"
