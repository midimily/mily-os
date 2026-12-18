#!/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8
[[ $EUID == 0 && $# == 1 && $(uname -m) == x86_64 && -d /opt/viteai-product ]]
grep -qx 'ID=debian' /etc/os-release
grep -qx 'VERSION_ID="13"' /etc/os-release
unit=mily-e030-passive.service
account=mily-collector
lock=/run/mily-e029-a.lock
current=/srv/mily-collector-e029/private/current
base=$(pwd -P)
node=$(cat node-path)
[[ "$node" =~ ^/opt/mily-e029-a-[0-9a-f]{16}/agent/bin/node$ && $(realpath -e "$node") == "$node" ]]
[[ $(id -u "$account") != 0 && $(id -gn "$account") == "$account" && $(id -G "$account") == "$(id -g "$account")" ]]
[[ $(stat -c '%u:%a' "$node") == 0:755 && $(realpath -e "$current/data") == "$current/data" ]]
case "$1" in
  check) seconds=45 ;;
  15|60|1440) seconds=$((60*$1)) ;;
  *) exit 2 ;;
esac
# Only the fixed flock/setpriv launcher starts as root. All other work runs with the collector uid.
exec 9>>"$lock"
flock -n 9 || { echo 'E029/E030 busy' >&2; exit 1; }
[[ ! -e /sys/fs/cgroup/system.slice/$unit ]]
awk '/^MemAvailable:/ {ok=($2>=524288)} END {exit !ok}' /proc/meminfo
flock -u 9
run_unit(){
  systemd-run --unit="$unit" --service-type=exec --collect --quiet "$@" \
    -p "RuntimeMaxSec=$seconds" -p TimeoutStopSec=5 -p Restart=no -p KillMode=control-group \
    -p Nice=15 -p IOSchedulingClass=idle -p CPUWeight=10 -p IOWeight=10 -p CPUQuota=10% \
    -p MemoryHigh=96M -p MemoryMax=128M -p MemorySwapMax=0 -p TasksMax=32 \
    -p NoNewPrivileges=yes -p PrivateTmp=yes -p ProtectSystem=strict -p ProtectHome=yes \
    -p ProtectControlGroups=yes -p ProtectKernelTunables=yes -p ProtectKernelModules=yes \
    -p UMask=0077 -p "ReadWritePaths=$current/data" -p "ReadWritePaths=$lock" \
    -- /usr/bin/flock --nonblock --no-fork "$lock" /usr/bin/setpriv --reuid="$account" --regid="$account" \
    --clear-groups --no-new-privs /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 \
    /bin/bash -ec 'cd "$1"; sha256sum --check --strict --status node.sha256; exec "$2" ./deploy/e030/agent.mjs "$3"' \
    e030 "$base" "$node" "$operation"
}
operation=$1
if [[ $operation == check ]]; then
  run_unit --wait --pipe
else
  run_unit
  sleep 5
  systemctl is-active --quiet "$unit" || { echo 'Unit exited early. Check status.' >&2; exit 1; }
  echo "Started $unit for up to $operation minutes. Verify both receipts with status."
fi
