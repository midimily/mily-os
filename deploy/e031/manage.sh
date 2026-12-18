#!/bin/bash
# Invoked only after verification of the signed fixed-role inventory.
set -euo pipefail
umask 077
base=$(pwd -P)
role=$(cat role)
op=$1
units=/etc/systemd/system
[[ $EUID == 0 && $# == 2 && $op =~ ^(check|enable|disable|status|ready)$ ]]
[[ $base =~ ^/opt/mily-e031-[ab]-[0-9a-f]{16}$ && $role == "$2" ]] 2>/dev/null || exit 1
exec 8>>/run/mily-e031-management.lock
flock -n 8 || { echo 'Another E031 operation is running' >&2; exit 1; }
if [[ $role == A ]]; then
  service=mily-e031-passive.service
  controller=$service
  names=("$service")
  user=mily-collector
else
  [[ $role == B ]]
  service=mily-e031-rotate.service
  controller=mily-e031-rotate.timer
  names=("$service" "$controller")
  user=mily-platform
fi
die(){ echo "E031 $role: $*" >&2; exit 1; }
run(){ runuser -u "$user" -- /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 "$@"; }
render(){ sed "s|@ROOT@|$base|g" "$1"; }
state(){ systemctl show "$1" -p "$2" --value; }
owns(){
  local path=$units/$1
  [[ -f $path && ! -L $path && $(stat -c '%u:%a:%h' "$path") == 0:644:1 ]] && render "$1" | cmp -s - "$path"
}
loaded(){
  [[ $(state "$1" FragmentPath) == "$units/$1" && -z $(state "$1" DropInPaths) && $(state "$1" NeedDaemonReload) == no ]]
}
[[ $(id -u "$user") != 0 && $(id -G "$user") == "$(id -g "$user")" && $(id -gn "$user") == "$user" ]]
for name in "${names[@]}"; do
  if [[ -e $units/$name || -L $units/$name ]]; then
    owns "$name" || die "Unexpected $name. Inspect before continuing."
  else
    [[ $op == check || $op == enable ]] || die "$name not installed"
    [[ $(systemctl show "$name" -p LoadState --value || true) == not-found ]] || die 'Conflicting unit'
  fi
done
if [[ $op == disable ]]; then
  for name in "${names[@]}"; do loaded "$name" || die 'Check unit configuration'; done
  systemctl disable --now "$controller"
  if systemctl is-active --quiet "$controller"; then die 'Controller still active'; fi
  echo "Disabled $controller. Retained queues, history, archives and retired-sequence protection."
  exit 0
fi
report(){
  systemctl show "$controller" -p ActiveState -p SubState -p UnitFileState -p NextElapseUSecMonotonic
  systemctl show "$service" -p Result -p ExecMainStatus -p MemoryCurrent -p NRestarts -p CPUUsageNSec
  journalctl -b -u "$service" --no-pager -n 12 -o short-iso
  if [[ $role == B ]]; then run /usr/bin/python3 -I -B ./rotate.py status; fi
}
if [[ $op == status ]]; then report; exit 0; fi
if [[ $role == B ]]; then
  old=mily-platform-e025.service
  systemctl is-active --quiet "$old" || die 'Platform is not active'
  mount=$units/$old.d/30-mily-overview.conf
  [[ $(state "$old" DropInPaths) == "$mount" && $(state "$old" NeedDaemonReload) == no ]]
  grep -Fxq 'BindReadOnlyPaths=/opt/mily-os/e030b-c353755f8a5c36386535eb9a/app:/opt/mily-os/e025/app' "$mount" || die 'Expected E030-B release'
  if [[ $op == ready ]]; then
    for name in "${names[@]}"; do loaded "$name" || die 'Check retention unit configuration'; done
    systemctl is-enabled --quiet "$controller" && systemctl is-active --quiet "$controller" || die 'Enable B rotation first'
    [[ $(state "$service" Result) == success ]] || die 'Review last B rotation'
    run /usr/bin/python3 -I -B ./rotate.py ready
    exit 0
  fi
  run /usr/bin/python3 -I -B ./rotate.py status
else
  [[ $op != ready ]]
  if systemctl is-active --quiet "$controller"; then
    [[ $op == enable ]] && systemctl is-enabled --quiet "$controller" && loaded "$service" || die 'Check running service with status'
    report
    exit 0
  fi
  [[ ! -d /sys/fs/cgroup/system.slice/mily-e030-passive.service ]] || die 'Stop the E030 trial first'
  exec 9>>/run/mily-e029-a.lock
  flock -n 9 || die 'Collector is busy'
  run /usr/bin/nice -n 15 /bin/bash ./launch.sh check
  flock -u 9
fi
if [[ $op == check ]]; then echo 'Check completed. No unit enabled.'; exit 0; fi
[[ $op == enable ]]
for name in "${names[@]}"; do
  if ! owns "$name"; then
    tmp=$(mktemp "$units/.e031.XXXXXXXX")
    render "$name" > "$tmp"
    chmod 0644 "$tmp"
    mv -nT "$tmp" "$units/$name"
    owns "$name" || die "Cannot install $name"
  fi
done
systemctl daemon-reload
for name in "${names[@]}"; do loaded "$name" || die 'Unexpected installation or drop-in'; done
if [[ $role == B ]]; then
  run mkdir -p -m 0700 /srv/mily-platform-e025/e031-vite-ai-production
  systemctl start "$service"
  run /usr/bin/python3 -I -B ./rotate.py ready
fi
systemctl enable --now "$controller"
if [[ $role == A ]]; then sleep 6; fi
report
systemctl is-enabled --quiet "$controller"
systemctl is-active --quiet "$controller"
