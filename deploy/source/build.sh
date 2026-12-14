#!/bin/sh
set -eu
[ "$#" -eq 3 ] || { echo 'Usage: build.sh SDK-directory trusted-SDK-public-key new-output-directory' >&2; exit 2; }
[ "$(id -u)" -ne 0 ] || { echo 'Build as a dedicated non-root user.' >&2; exit 2; }
[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] || { echo 'Linux amd64 required.' >&2; exit 2; }
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
python3 "$source_dir/deploy/source/sdk.py" verify "$source_dir/config/platform-build-lock.json" "$2" "$1"
exec "$1/runtime/bin/node" "$source_dir/scripts/release/source/build-platform.mjs" "$1" "$2" "$3"
