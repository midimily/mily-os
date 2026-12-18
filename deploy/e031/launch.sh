#!/bin/bash
set -euo pipefail
[[ $EUID != 0 && $# == 1 && ( $1 == check || $1 == run ) ]] || exit 78
node=$(cat node-path)
[[ "$node" =~ ^/opt/mily-e029-a-[0-9a-f]{16}/agent/bin/node$ && $(realpath -e "$node") == "$node" ]] || exit 78
[[ $(stat -c '%u:%a' "$node") == 0:755 ]] || exit 78
sha256sum --check --strict --status node.sha256 || exit 78
exec "$node" ./deploy/e031/collector.mjs "$1"
