#!/bin/bash
# First install only, from the verified private extraction tree. No network, start or enable.
set -euo pipefail
umask 022
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset NODE_OPTIONS NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED
cd -- "$(dirname -- "$0")/../.."
[[ $EUID == 0 && $# == 0 && $(uname -m) == x86_64 && -d /run/systemd/system ]]
grep -qx 'ID=debian' /etc/os-release
grep -Eq '^VERSION_ID="(12|13)"$' /etc/os-release
sha256sum --check --strict --quiet FILES.sha256
case "$(cat ROLE)" in
  observer)
    dest=/opt/mily-e040b
    user=mily-observer
    [[ ! -e /srv/mily-platform-e025 && ! -e /etc/systemd/system/mily-observer.service ]]
    if systemctl cat viteai-product.service &>/dev/null || systemctl cat mily-observer.service &>/dev/null; then
      echo "Refusing product host or previous observer." >&2; exit 2
    fi
    [[ ! -e /var/lib/mily-observer && ! -e /etc/systemd/system/mily-observer.service.d ]]
    bin/node deploy/e040/probe-check.mjs
    ;;
  trial)
    dest=/opt/mily-e041a
    user=mily-analysis
    [[ -d /srv/mily-platform-e025 && ! -e /var/lib/mily-analysis ]]
    systemctl is-active --quiet mily-platform-e025.service
    bin/node deploy/e041/offline.mjs
    ;;
  *) exit 2 ;;
esac
[[ ! -e "$dest" && ! -L "$dest" ]]
if getent passwd "$user" >/dev/null || getent group "$user" >/dev/null; then
  echo "Existing account or group. Stop for review." >&2; exit 2
fi
mkdir -m 0755 "$dest"
while read -r hash name; do
  mode=0644
  if [[ "$name" == bin/node ]]; then mode=0755; fi
  install -D -m "$mode" "$name" "$dest/$name"
done < FILES.sha256
install -m 0644 FILES.sha256 "$dest/"
(cd "$dest" && sha256sum --check --strict --quiet FILES.sha256)
useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$user"
if [[ "$user" == mily-observer ]]; then
  unit="$dest/deploy/e040/mily-observer.service"
  systemd-analyze verify --man=no "$unit"
  ln -s "$unit" /etc/systemd/system/mily-observer.service
  systemctl daemon-reload
fi
echo "Staged $dest for $user. No service started or enabled, no key configured."
