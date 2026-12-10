#!/bin/sh
set -eu
kit_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
[ "$#" -eq 2 ] || { echo 'Usage: install.sh /new/absolute/prefix /absolute/trusted-signing-public.pem' >&2; exit 2; }
[ "$(id -u)" -ne 0 ] || { echo 'Install as the dedicated non-root service user.' >&2; exit 2; }
[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] || { echo 'This test kit requires Linux amd64.' >&2; exit 2; }
"$kit_dir/verify.sh" "$2"
exec "$kit_dir/bin/node" "$kit_dir/tools/manage.mjs" install "$1" "$2"
