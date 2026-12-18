#!/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8
base=$(cd -- "$(dirname -- "$0")" && pwd -P)
user=mily-collector
root=/srv/mily-collector-e029
private=$root/private
current=$private/current
unit=mily-e029-once.service
die(){ printf 'E029 A stopped: %s\n' "$*" >&2; exit 1; }
[[ $# == 1 && $EUID == 0 && $(uname -m) == x86_64 ]] || die 'Expected root, Debian 13 amd64 and one operation'
grep -qx 'ID=debian' /etc/os-release && grep -qx 'VERSION_ID="13"' /etc/os-release || die 'Wrong OS'
[[ -d /opt/viteai-product && -f /etc/ssl/certs/ca-certificates.crt ]] || die 'Product or CA bundle missing'
exec 9>/run/mily-e029-a.lock
flock -n 9 || die 'Another A operation is running'
run(){ runuser -u "$user" -- /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 "$@"; }
node(){ run "$base/agent/bin/node" "$base/collector.mjs" "$1"; }
cfg(){ [[ ! -L $1 && $(realpath -e -- "$1") == "$1" && $(stat -c %u:%a "$1") == "$2" ]]; }
wip(){ [[ ! -e "$1" && ! -L "$1" ]]; }
if [[ $1 == install ]]; then
  wip /srv/mily-collector/current || die 'Existing E021 installation found, review before installing'
  if ! id "$user" &>/dev/null; then
    useradd --system --user-group --home-dir "$root" --no-create-home --shell /usr/sbin/nologin "$user"
  fi
  if wip "$root"; then install -d -m 0755 -o root -g root "$root"; fi
fi
uid=$(id -u "$user")
[[ $uid != 0 && $(id -gn "$user") == "$user" && $(id -G "$user") == "$(id -g "$user")" ]] || die 'Require a dedicated collector user and group'
cfg "$root" 0:755 || die 'Check collector root'
cd /
if [[ $1 == install ]] && wip "$private"; then
  install -d -m 0700 -o "$user" -g "$user" "$private"
fi
cfg "$private" "$uid:700" || die 'Check private collector directory'
if [[ $1 == install ]] && wip "$current"; then
  run "$base/agent/install.sh" "$current" "$base/test-signing-public.pem"
fi
archive(){
  local saved
  saved=$root/archive-$(date -u +%Y%m%dT%H%M%S)-$$
  wip "$saved" || die 'Archive already exists'
  mv -T -- "$private" "$saved"
  printf 'Collector archived without deleting its configuration or queues: %s\n' "$saved"
}
if [[ $1 == rollback ]]; then
  rc=0
  state=$(systemctl show --all -p LoadState -p ActiveState "$unit") || rc=$?
  if [[ $rc != 0 ]]; then
    [[ $rc == 4 && $state == *LoadState=not-found* ]] || die 'Cannot check one-shot service'
  fi
  [[ $state == *ActiveState=inactive* || $state == *ActiveState=failed* ]] || die 'Wait for the active one-shot to exit'
  archive
  exit 0
fi
cfg "$current" "$uid:700" || die 'Unexpected collector installation'
ctl(){ run "$current/milyctl" "$@"; }
binding(){
  local pid row
  pid=$(systemctl show -p MainPID --value viteai-product.service)
  [[ $pid =~ ^[1-9][0-9]*$ ]] || die 'Product is not running'
  row=$(ss -H -ltnp 'sport = :3002')
  [[ "$row" != *$'\n'* && $(awk '{print $4}' <<<"$row") == 127.0.0.1:3002 && $row == *"pid=$pid,"* ]] ||
    die 'Review the Product loopback binding'
  [[ $(systemctl show -p MainPID --value viteai-product.service) == "$pid" ]] || die 'Product changed'
}
case "$1" in
  install|status) ctl diagnose ;;
  check) binding; node probe; binding ;;
  receive) node receive ;;
  backup)
    dest="$current/backups/e029-$(date -u +%Y%m%dT%H%M%S)-$$"
    ctl backup "$dest"
    printf 'Collector backup %s\n' "$dest"
    ;;
  once)
    node verify
    binding; node probe; binding
    systemd-run --unit="$unit" --wait --collect --pipe --quiet --uid="$user" --gid="$user" \
      -p NoNewPrivileges=yes -p PrivateTmp=yes -p ProtectSystem=strict -p ProtectHome=yes \
      -p "ReadWritePaths=$current/data" -p UMask=0077 -p MemoryMax=128M -p CPUQuota=10% \
      -p TasksMax=32 -p RuntimeMaxSec=120 -p Restart=no -- "$current/milyctl" once | node receipt
    ;;
  *) die 'Expected install, check, receive, once, status, backup or rollback' ;;
esac
