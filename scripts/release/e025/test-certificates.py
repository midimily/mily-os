#!/usr/bin/env python3
"""Offline integration tests for E025 TLS validation and key rotation."""
import contextlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'deploy/e025'))
import certificates as tls


class CertificateTests(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.lab = Path(sandbox.name).resolve()
        self.source = self.lab / 'manual'
        self.source.mkdir(mode=0o700)
        self.public, self.private = self.source / 'fullchain.pem', self.source / 'privkey.pem'
        self.destination = self.lab / 'versions'
        self.gid = os.getegid()
        self.trust = self.lab / 'trust.pem'
        self.root_key = self.lab / 'issuer.key'
        self.managed = self.lab / 'provider' / 'live' / tls.HOST
        self.sources = (('manual', self.source, 'fullchain.pem', 'privkey.pem'),
                        ('certbot', self.managed, 'fullchain.pem', 'privkey.pem'))
        self.enterContext(patch.object(tls, 'SOURCES', self.sources))
        self.command('req','-new','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256',
                     '-nodes','-days','2','-subj','/CN=E025 isolated root',
                     '-addext','basicConstraints=critical,CA:TRUE',
                     '-addext','keyUsage=critical,keyCertSign,cRLSign',
                     '-out', self.trust, '-keyout', self.root_key)

    def command(self, *args):
        subprocess.run(['openssl', *args], cwd=self.lab, check=True, timeout=10,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    def issue(self, dns=tls.HOST, *, purpose='serverAuth', expired=False):
        self.command('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256',
                     '-nodes', '-keyout', self.private, '-subj','/CN='+tls.HOST,'-out','leaf.csr')
        self.private.chmod(0o600)
        extensions = 'basicConstraints=critical,CA:FALSE\nextendedKeyUsage='+purpose+'\n'
        if dns:
            extensions += 'subjectAltName=DNS:'+dns+'\n'
        (self.lab / 'ext.cnf').write_text(extensions)
        if not expired:
            self.command('x509','-req','-in','leaf.csr','-CA',self.trust,'-CAkey',self.root_key,
                         '-CAcreateserial','-out',self.public,'-days','1','-extfile','ext.cnf')
        else:
            (self.lab/'index.txt').touch()
            (self.lab/'serial').write_text('03\n')
            (self.lab/'issuer.cnf').write_text(
                '[ca]\ndefault_ca=issuer\n[issuer]\nnew_certs_dir=.\ndatabase=index.txt\nserial=serial\n'
                'certificate=trust.pem\nprivate_key=issuer.key\npolicy=policy\ndefault_md=sha256\n'
                '[policy]\ncommonName=supplied\n')
            self.command('ca','-config','issuer.cnf','-batch','-in','leaf.csr','-out',self.public,
                         '-notext','-extfile','ext.cnf','-startdate','200101000000Z','-enddate','200102000000Z')

    def validate(self):
        return tls.validate(self.public, self.private, ca_file=self.trust)

    def sync(self):
        return tls._sync(self.destination, self.gid, self.trust)

    def test_verified_issuer_and_server_name(self):
        self.issue()
        self.assertEqual(self.validate()['hostname'], tls.HOST)
        self.issue('*.midimily.com')
        self.assertEqual(self.validate()['hostname'], tls.HOST)
        self.issue('other.midimily.com')
        with self.assertRaisesRegex(tls.CertificateError, 'SAN'):
            self.validate()
        self.issue(None)
        with self.assertRaisesRegex(tls.CertificateError, 'SAN'):
            self.validate()

    def test_expired_and_nonserver_leaf_rejected(self):
        self.issue(expired=True)
        with self.assertRaisesRegex(tls.CertificateError, 'validity'):
            self.validate()
        self.issue(purpose='clientAuth')
        with self.assertRaisesRegex(tls.CertificateError, 'purpose'):
            self.validate()

    def test_appended_untrusted_root_cannot_grant_trust(self):
        self.issue()
        self.public.write_bytes(self.public.read_bytes() + self.trust.read_bytes())
        self.validate()
        self.command('req','-new','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes',
                     '-subj','/CN=Independent root','-addext','basicConstraints=critical,CA:TRUE',
                     '-days','1','-out',self.trust,'-keyout',self.root_key)
        with self.assertRaisesRegex(tls.CertificateError,'chain'):
            self.validate()

    def test_intermediate_required_and_included_in_fullchain(self):
        root = self.trust
        self.command('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes',
                     '-keyout','intermediate.key','-subj','/CN=Intermediate','-out','intermediate.csr')
        (self.lab / 'ca-ext.cnf').write_text('basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n')
        self.command('x509','-req','-in','intermediate.csr','-CA',root,'-CAkey',self.root_key,
                     '-CAcreateserial','-days','1','-extfile','ca-ext.cnf','-out','intermediate.pem')
        self.root_key = self.lab / 'intermediate.key'
        self.trust = self.lab / 'intermediate.pem'
        self.issue()
        self.trust = root
        with self.assertRaisesRegex(tls.CertificateError, 'chain'):
            self.validate()
        self.public.write_bytes(self.public.read_bytes() + (self.lab / 'intermediate.pem').read_bytes())
        self.assertTrue(self.sync()['changed'])

    def test_self_signed_rejected_even_if_pinned(self):
        self.command('req','-new','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes',
                     '-subj','/CN='+tls.HOST,'-addext','basicConstraints=CA:FALSE',
                     '-addext','subjectAltName=DNS:'+tls.HOST,'-days','1',
                     '-out',self.public,'-keyout',self.private)
        with self.assertRaisesRegex(tls.CertificateError, 'Self-issued'):
            tls.validate(self.public, self.private, ca_file=self.public)

    def test_atomic_idempotent_rotation_and_key_modes(self):
        self.issue()
        current = self.destination / 'current'
        self.assertTrue(self.sync()['changed'])
        first = current.resolve()
        self.assertEqual((current/tls.CERT).read_bytes(), self.public.read_bytes())
        self.assertEqual(stat.S_IMODE((current/tls.KEY).stat().st_mode), 0o640)
        self.assertEqual(stat.S_IMODE(first.stat().st_mode), 0o750)
        self.assertFalse(self.sync()['changed'])
        self.assertEqual(first, current.resolve())
        self.issue()
        self.assertTrue(self.sync()['changed'])
        self.assertNotEqual(first, current.resolve())
        self.assertEqual(stat.S_IMODE(first.stat().st_mode), 0o700)
        self.assertEqual((current/tls.KEY).read_bytes(), self.private.read_bytes())

    def test_incomplete_or_mismatched_renewal_preserves_active_pair(self):
        self.issue()
        self.sync()
        current = self.destination / 'current'
        original = current.resolve()
        self.issue()
        self.private.write_bytes((current/tls.KEY).read_bytes())
        with self.assertRaisesRegex(tls.CertificateError, 'do not match'):
            self.sync()
        self.private.unlink()
        with self.assertRaisesRegex(tls.CertificateError, 'incomplete'):
            self.sync()
        self.assertEqual(current.resolve(), original)
        tls.validate(current/tls.CERT, current/tls.KEY, ca_file=self.trust)

    def test_injected_secret_chain_and_unsafe_key_refused(self):
        self.issue()
        self.private.chmod(0o644)
        with self.assertRaisesRegex(tls.CertificateError, 'permissions'):
            self.validate()
        self.private.chmod(0o600)
        self.public.write_bytes(self.public.read_bytes() + self.private.read_bytes())
        with self.assertRaisesRegex(tls.CertificateError, 'certificate-only'):
            self.validate()

    def test_renewal_failure_before_switch_cannot_replace_current(self):
        self.issue()
        self.sync()
        original = (self.destination/'current').resolve()
        self.issue()
        with patch.object(os, 'replace', side_effect=OSError('Simulated publish failure')):
            with self.assertRaises(OSError):
                self.sync()
        self.assertEqual(original, (self.destination/'current').resolve())
        self.assertEqual(set(self.destination.iterdir()), {original,self.destination/'current'})

    def test_managed_provider_symlinks_only_within_trusted_tree(self):
        self.issue()
        archive = self.lab/'provider'/'archive'/tls.HOST
        self.managed.mkdir(parents=True)
        archive.mkdir(parents=True)
        for file in (self.public, self.private):
            target = archive/file.name
            file.rename(target)
            (self.managed/file.name).symlink_to(os.path.relpath(target,self.managed))
        self.assertEqual(tls.discover(),(archive/self.public.name,archive/self.private.name))
        self.assertEqual(self.sync()['source'],'certbot')
        path = self.managed/self.private.name
        path.unlink()
        path.symlink_to(self.root_key)
        with self.assertRaisesRegex(tls.CertificateError,'escaped'):
            self.sync()

    def test_acmetool_live_directory_rotation(self):
        provider = self.lab / 'acme'
        live = provider / 'live' / tls.HOST
        live.parent.mkdir(parents=True)

        def rotate(name):
            self.issue()
            target = provider / 'certs' / name
            key = provider / 'keys' / name / 'privkey'
            target.mkdir(parents=True)
            key.parent.mkdir(parents=True, mode=0o700)
            self.public.rename(target / 'fullchain')
            self.private.rename(key)
            (target / 'privkey').symlink_to(os.path.relpath(key, target))
            link = live.with_suffix('.next')
            link.symlink_to(os.path.relpath(target, live.parent))
            link.replace(live)

        managed = ('acmetool', live, 'fullchain', 'privkey')
        with patch.object(tls, 'SOURCES', self.sources + (managed,)):
            rotate('first')
            old = self.sync()
            self.assertEqual(old['source'], 'acmetool')
            rotate('renewed')
            new = self.sync()
            self.assertTrue(new['changed'])
            self.assertNotEqual(new['fingerprintSha256'], old['fingerprintSha256'])
            self.assertFalse(self.sync()['changed'])
            self.issue()
            self.assertEqual(self.sync()['source'], 'manual')

    def test_mail_only_acmetool_directory_does_not_supply_a_monitor_certificate(self):
        mail = self.lab / 'acme/live/mail.example.test'
        mail.mkdir(parents=True)
        self.issue('mail.example.test')
        self.public.rename(mail / 'fullchain')
        self.private.rename(mail / 'privkey')
        managed = ('acmetool', mail.parent / tls.HOST, 'fullchain', 'privkey')
        with patch.object(tls, 'SOURCES', self.sources + (managed,)):
            with self.assertRaisesRegex(tls.CertificateError, 'No TLS pair'):
                tls.discover()
            (mail.parent / tls.HOST).symlink_to(mail.name)
            with self.assertRaisesRegex(tls.CertificateError, 'DNS SAN'):
                self.sync()
            self.assertFalse((self.destination / 'current').exists())

    def test_refuse_existing_destination_and_unrelated_current_link(self):
        self.issue()
        self.destination.symlink_to(self.source)
        with self.assertRaisesRegex(tls.CertificateError,'0750'):
            self.sync()
        self.destination.unlink()
        self.sync()
        current = self.destination/'current'
        current.unlink()
        current.symlink_to(self.source)
        with self.assertRaisesRegex(tls.CertificateError,'Unexpected current'):
            self.sync()
        self.assertEqual(current.resolve(),self.source)

    def test_missing_certificate_cli_error_is_sanitized(self):
        output = io.StringIO()
        previous = os.umask(0o077)
        try:
            with patch.object(sys, 'argv',['certificates.py','check']), patch.object(os,'geteuid',return_value=0), contextlib.redirect_stderr(output):
                self.assertEqual(tls.main(),1)
        finally:
            os.umask(previous)
        error = json.loads(output.getvalue())
        self.assertFalse(error['ok'])
        self.assertIn('No TLS pair', error['error'])
        self.assertNotIn(str(self.lab), output.getvalue())


if __name__ == '__main__':
    unittest.main(verbosity=2)
