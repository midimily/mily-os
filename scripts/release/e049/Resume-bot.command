#!/bin/bash
set -eu
umask 077
[[ -t 0 && -t 1 && $# -eq 0 && ! -L "$0" ]] || exit 64
cd -P -- "$(dirname "$0")/../../.."
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
exec python3 -I -B scripts/release/e049/activate.py resume
