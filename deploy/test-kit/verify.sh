#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
[ "$#" -eq 1 ] || { echo 'Usage: verify.sh /absolute/trusted-signing-public.pem' >&2; exit 2; }
case "$1" in /*) ;; *) echo 'Absolute independently trusted public key required' >&2; exit 2;; esac
openssl pkeyutl -verify -pubin -inkey "$1" -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig >/dev/null
sha256sum --strict -c SHA256SUMS >/dev/null
printf '%s\n' 'Signed package checksums verified.'
