#!/bin/bash
set -eu
umask 077
[[ -t 0 && -t 1 && $# -eq 0 && ! -L "$0" ]] || exit 64
cd -P -- "$(dirname "$0")/../../.."
exec python3 -I -B scripts/release/e049/credential_check.py
