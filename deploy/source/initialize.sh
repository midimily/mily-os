#!/bin/sh
set -eu
[ "$#" -eq 8 ] || { echo 'Usage: initialize.sh prefix site.json tls-key tls-cert username business environment new-input-directory' >&2; exit 2; }
[ "$(id -u)" -ne 0 ] || { echo 'Use the dedicated service user.' >&2; exit 2; }
umask 077
ctl="$1/milyctl"
[ -x "$ctl" ] || { echo 'Install the signed local candidate first.' >&2; exit 2; }
[ ! -e "$1/instance" ] || { echo 'Instance already exists; initialization will not overwrite it.' >&2; exit 2; }
[ ! -e "$8" ] && [ ! -L "$8" ] || { echo 'Choose a new input directory.' >&2; exit 2; }
mkdir -m 700 -- "$8"
"$ctl" enrollment "$5" "$6" "$7" "$8/enrollment.json"
"$ctl" init-platform "$2" "$8/enrollment.json" "$3" "$4"
"$ctl" unit "$8/mily-platform-test.service"
"$ctl" diagnose
printf '%s\n' 'Initialized. Review and install the generated unit as an administrator, then verify login in the browser. Enrollment contains credential material; keep it private.'
