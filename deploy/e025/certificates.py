#!/usr/bin/env python3
"""Synchronize an existing certificate for the E025 HTTPS listener.

The host's ACME client retains responsibility for issuance and renewal. Run
'sync' after renewal or on a systemd timer. Neither CLI command accepts paths
or a private trust anchor. The service can read the selected generation only.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import ssl
import stat
import subprocess
import sys
import tempfile
import uuid

HOST = 'mily.midimily.com'
ACCOUNT = 'mily-platform'
DESTINATION = Path('/etc/mily-os/e025-tls')
TRUST = Path('/etc/ssl/certs/ca-certificates.crt')
# Manual provision takes precedence. Never silently switch issuers on errors.
SOURCES = (
    ('manual', Path('/etc/mily-os/tls') / HOST, 'fullchain.pem', 'privkey.pem'),
    ('certbot', Path('/etc/letsencrypt/live') / HOST, 'fullchain.pem', 'privkey.pem'),
    ('acmetool', Path('/var/lib/acme/live') / HOST, 'fullchain', 'privkey'),
    ('acmetool', Path('/var/lib/acme/live') / HOST, 'fullchain.pem', 'privkey.pem'),
)
CERT = 'tls-cert.pem'
KEY = 'tls-key.pem'
PEM = re.compile(rb'-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\s]+-----END CERTIFICATE-----')
KEY_PEM = re.compile(rb'-----BEGIN ((?:RSA |EC )?PRIVATE KEY)-----[a-zA-Z0-9+/=\s]+-----END \1-----')


class CertificateError(RuntimeError):
    """Only fixed, non-secret messages reach the operator."""


def require(ok, message):
    if not ok:
        raise CertificateError(message)


def _openssl(args, data, failure):
    # The private key travels on stdin. Never put it in a path argument, logs
    # or in a subprocess exception, and do not inherit custom OpenSSL settings.
    binary = '/usr/bin/openssl' if sys.platform == 'linux' else 'openssl'
    env = {'LC_ALL': 'C', 'PATH': os.defpath if sys.platform == 'linux' else os.environ['PATH']}
    result = subprocess.run([binary, *args], input=data, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=10, env=env)
    require(result.returncode == 0, failure)
    return result.stdout


def _read(path, *, private=False, owners=None, exact_gid=None):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode), 'Expected a regular TLS file')
        if owners is not None:
            require(info.st_uid in owners, 'Unexpected TLS source owner')
        require(not info.st_mode & (0o027 if private else 0o022), 'Unsafe TLS file permissions')
        if exact_gid is not None:
            require(info.st_gid == exact_gid and stat.S_IMODE(info.st_mode) == 0o640,
                    'Installed TLS file ownership or mode changed')
        data = stream.read(256 * 1024 + 1)
        require(0 < len(data) <= 256 * 1024, 'Empty or oversized TLS input')
        return data


def _verify(chain, secret, ca_file):
    blocks = PEM.findall(chain)
    require(blocks and not PEM.sub(b'', chain).strip(), 'Expected a certificate-only PEM chain')
    require(KEY_PEM.fullmatch(secret.strip()), 'Expected one unencrypted PEM private key')
    leaf = blocks[0] + b'\n'
    details = _openssl(['x509', '-noout', '-nameopt', 'RFC2253', '-subject', '-issuer',
                        '-enddate', '-ext', 'subjectAltName,basicConstraints'], leaf, 'Invalid leaf certificate')
    fields = dict(line.split(b'=', 1) for line in details.splitlines() if b'=' in line)
    require(fields.get(b'subject') != fields.get(b'issuer') and b'CA:TRUE' not in details,
            'Self-issued or CA certificate refused')
    # OpenSSL permits CN fallback without a dNSName. Require a SAN explicitly.
    san = details.partition(b'X509v3 Subject Alternative Name:')[2]
    sans = re.findall(rb'(?:^|[ ,])DNS:([^,\s]+)', san, re.M)
    require(any(name.lower() in (HOST.encode(), b'*.midimily.com') for name in sans),
            'Certificate DNS SAN does not match mily.midimily.com')
    public = _openssl(['x509','-pubkey','-noout'], leaf, 'Cannot read certificate public key')
    supplied = _openssl(['pkey','-passin','pass:','-pubout'], secret, 'Cannot read TLS private key')
    require(public == supplied, 'Certificate and private key do not match')
    # Permit only the chosen trust bundle. The operator-supplied intermediates
    # are deliberately untrusted and do not become trust anchors.
    args = ['verify','-purpose','sslserver','-verify_hostname',HOST,'-auth_level','2',
            '-CAfile', str(ca_file), '-no-CApath', '-no-CAstore']
    with tempfile.TemporaryDirectory(prefix='mily-e025-verify-') as scratch:
        if len(blocks) > 1:
            path = Path(scratch) / 'intermediates.pem'
            path.write_bytes(b'\n'.join(blocks[1:]) + b'\n')
            args.extend(['-untrusted', str(path)])
        _openssl(args, leaf, 'Certificate chain, server purpose or validity check failed')
    der = ssl.PEM_cert_to_DER_cert(leaf.decode('ascii'))
    return {'hostname': HOST, 'fingerprintSha256': hashlib.sha256(der).hexdigest(),
            'notAfter': fields[b'notAfter'].decode('ascii')}


def validate(fullchain, key, *, ca_file=None):
    """Validate a pair offline. ca_file is injectable for isolated tests only."""
    return _verify(_read(Path(fullchain).resolve(strict=True)),
                   _read(Path(key).resolve(strict=True), private=True), ca_file or TRUST)


def _locate():
    for source, directory, cert_file, key_file in SOURCES:
        cert, key = directory / cert_file, directory / key_file
        if not any(p.exists() or p.is_symlink() for p in (cert, key)):
            continue
        require(cert.exists() and key.exists(), 'Configured TLS pair is incomplete')
        owners = {os.geteuid()}
        if source == 'acmetool':
            for username in ('acme', '_acme'):
                try:
                    owners.add(pwd.getpwnam(username).pw_uid)
                except KeyError:
                    pass
        # Certbot and acmetool normally point live files into the managed
        # archive. A link outside that provider tree must never be exported.
        root = directory if source == 'manual' else directory.parent.parent
        require(root.resolve(strict=True) == root, 'TLS provider root must be a real directory')
        resolved = []
        for file in (cert, key):
            path = file.resolve(strict=True)
            require(path.is_relative_to(root), 'TLS source escaped provider directory')
            if source == 'manual':
                require(path == file and not directory.stat().st_mode & 0o077 and
                        not key.stat().st_mode & 0o077, 'Manual TLS directory/key must be private')
            for parent in (directory, *path.parents):
                if not parent.is_relative_to(root):
                    break
                info = parent.stat()
                require(info.st_uid in owners and not info.st_mode & 0o022,
                        'Unsafe TLS provider directory')
            require(path.stat().st_uid in owners, 'Unexpected TLS source owner')
            resolved.append(path)
        return source, *resolved, owners
    raise CertificateError('No TLS pair for mily.midimily.com in manual, Certbot or acmetool locations')


def discover():
    """Find a configured pair, without creating or requesting certificates."""
    _, cert, key, _ = _locate()
    return cert, key


def _snapshot(ca_file):
    source, cert, key, owners = _locate()
    chain = _read(cert, owners=owners)
    secret = _read(key, private=True, owners=owners)
    # Use exactly the verified bytes. A subsequent provider rotation cannot
    # change either file between verification and publication.
    report = _verify(chain, secret, ca_file)
    return {**report, 'source': source}, chain, secret


def _sync(destination, gid, ca_file):
    uid = os.geteuid()
    parent = destination.parent
    require(parent.resolve(strict=True) == parent and parent.stat().st_uid == uid and
            not parent.stat().st_mode & 0o022, 'Unsafe E025 TLS parent directory')
    if not destination.exists() and not destination.is_symlink():
        destination.mkdir(mode=0o700)
        os.chown(destination, uid, gid)
        destination.chmod(0o750)
    info = destination.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == uid and info.st_gid == gid and
            stat.S_IMODE(info.st_mode) == 0o750, 'Expected root:service 0750 TLS directory')
    fd = os.open(destination, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        report, chain, secret = _snapshot(ca_file)
        current = destination / 'current'
        previous = None
        if current.is_symlink():
            target = os.readlink(current)
            require(re.fullmatch(r'v-[0-9a-f]{32}', target), 'Unexpected current TLS link')
            previous = destination / target
            old = previous.lstat()
            require(stat.S_ISDIR(old.st_mode) and old.st_uid == uid and old.st_gid == gid and
                    stat.S_IMODE(old.st_mode) == 0o750, 'Unsafe current TLS directory')
            if (_read(previous / CERT, owners={uid}, exact_gid=gid) == chain and
                _read(previous / KEY, private=True, owners={uid}, exact_gid=gid) == secret):
                return {**report, 'changed': False}
        else:
            require(not current.exists(), 'Refusing to overwrite a non-link current path')
        version = destination / ('v-' + uuid.uuid4().hex)
        link = destination / ('.next-' + uuid.uuid4().hex)
        version.mkdir(mode=0o700)
        try:
            for filename, data in ((CERT, chain), (KEY, secret)):
                with (version / filename).open('xb') as out:
                    os.fchown(out.fileno(), uid, gid)
                    os.fchmod(out.fileno(), 0o640)
                    out.write(data)
                    out.flush()
                    os.fsync(out.fileno())
            os.chown(version, uid, gid)
            version.chmod(0o750)
            link.symlink_to(version.name)
            os.replace(link, current)
        except Exception:
            link.unlink(missing_ok=True)
            shutil.rmtree(version)
            raise
        if previous:
            previous.chmod(0o700)
        os.fsync(fd)
        return {**report, 'changed': True}
    finally:
        os.close(fd)


def sync():
    require(os.geteuid() == 0, 'Run TLS synchronization as root')
    service = pwd.getpwnam(ACCOUNT)
    require(service.pw_uid > 0 and service.pw_gid > 0, 'Missing unprivileged E025 account')
    return _sync(DESTINATION, service.pw_gid, TRUST)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['check','sync'])
    action = parser.parse_args().action
    os.umask(0o077)
    try:
        require(os.geteuid() == 0, 'Run the TLS operator command as root')
        result = _snapshot(TRUST)[0] if action == 'check' else sync()
        print(json.dumps({'ok':True, **result}))
    except (CertificateError, OSError, KeyError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        reason = str(error) if isinstance(error, CertificateError) else 'TLS input or synchronization error'
        print(json.dumps({'ok':False, 'error':reason}), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
