#!/bin/bash
# Never mount a worktree, production data, Docker socket or credentials into the guest.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-accelerated}" in accelerated|quick|day) ;; *) exit 2;; esac
export COPYFILE_DISABLE=1
tar --format=ustar -cf - scripts/platform-soak.mjs p0/platform/*.mjs \
  p0/collector/protocol.mjs p0/collector/application-protocol.mjs p0/identity/policy.mjs \
  tools/monitoring-kit/*.mjs tools/monitoring-kit/schema/*.json \
  docs/integration/examples/*.json docs/integration/wire/batch.json |
docker --context colima-mily-os-p0 run --rm --pull=never -i --network none --read-only \
  --memory=128m --memory-swap=128m --cpus=0.25 --pids-limit=32 \
  --cap-drop=ALL --security-opt=no-new-privileges --user=1000:1000 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=96m,mode=1777 \
  --entrypoint /bin/sh node:24.19.0-bookworm-slim -ec \
  'cd /tmp && tar -xf - && exec node --max-old-space-size=48 scripts/platform-soak.mjs "$1"' sh "${1:-accelerated}"
