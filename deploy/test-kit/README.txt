Mily 0.1.0-alpha.1-test.e021 — isolated VPS installation test only
B: Debian 12 amd64 / A: Debian 13 amd64. Not a complete alpha monitoring release.

Read VPS_TEST_RUNBOOK.md before installation. Verify the archive's detached
Ed25519 signature against an independently confirmed public-key fingerprint
BEFORE extraction or executing any included script. The signing key is local
to this development workspace; it is not an audited official release identity.

./install.sh /absolute/new/prefix /absolute/trusted-public.pem
Run as a dedicated non-root account. Installation refuses an existing prefix.
Use prefix/milyctl for preflight, init-platform or init-collector, enrollment,
unit, run, once (collector), diagnose, backup, restore, switch, rollback, retire.
The tool never installs units, enables services or changes firewall rules.

No production accounts, credentials, collected data, fixtures or logs are
included. Node is bundled; the platform also includes workerd. OS shared
libraries, OpenSSL and systemd must be supplied by Debian. There is no npm
install, build, package-manager download or remote script execution on the VPS.

The dependency inventory describes the conservative upstream BUILD dependency
set, not a complete audited runtime SBOM. Available notices are retained.
Full alpha release remains blocked on notifications, independent loss detection,
production storage, real task producers, native VPS and low-resource acceptance.
