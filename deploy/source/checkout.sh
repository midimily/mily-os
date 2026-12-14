#!/bin/sh
set -eu
[ "$#" -eq 2 ] || { echo 'Usage: checkout.sh main-or-tag-or-full-SHA new-source-directory' >&2; exit 2; }
[ "$(id -u)" -ne 0 ] || { echo 'Use a dedicated non-root build user.' >&2; exit 2; }
case "$1" in ''|-*|*[!A-Za-z0-9._/-]*) echo 'Invalid source ref' >&2; exit 2;; esac
[ ! -e "$2" ] && [ ! -L "$2" ] || { echo 'Destination already exists.' >&2; exit 2; }
git clone --no-checkout --filter=blob:none https://github.com/midimily/mily-os.git "$2"
git -C "$2" fetch --no-tags origin "$1"
sha=$(git -C "$2" rev-parse 'FETCH_HEAD^{commit}')
git -C "$2" checkout --detach "$sha"
printf 'Pinned source commit: %s\n' "$sha"
