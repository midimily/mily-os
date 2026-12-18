import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

root = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('diagnostic', root / 'deploy/e028/inspect_b.py')
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)
spec = importlib.util.spec_from_file_location('public_b', root / 'scripts/release/e028/public_b.py')
public = importlib.util.module_from_spec(spec)
spec.loader.exec_module(public)
spec = importlib.util.spec_from_file_location('ingress_b', root / 'scripts/release/e028/ingress_b.py')
ingress = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ingress)
uid = os.getuid()


def probe(directory):
    b.DATA = directory.resolve()
    return {'scope': b.inspect(lambda: b.identity('fixture', uid)),
            'receiver': b.inspect(lambda: b.receiver(uid))}


def contents(directory):
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in directory.iterdir() if not p.name.endswith('-shm')}


class MacPublicCheck(unittest.TestCase):
    ip = '192.0.2.43'
    resolved = subprocess.CompletedProcess([], 0, 'ip_address: ' + ip)
    ok = subprocess.CompletedProcess([], 0, '200|' + ip + '|0.003|0.1|0.2|0.3')
    timeout = subprocess.CompletedProcess([], 28, '000||0.003|0|0|8.005')

    def test_fixed_address_keeps_hostname_and_certificate_verification(self):
        with patch.object(public.subprocess, 'run', side_effect=[self.resolved, self.timeout, self.ok]) as run:
            report, status = public.compare(self.ip)
        self.assertEqual(status, 2)
        self.assertEqual(report['domain']['curl'], 28)
        self.assertEqual(report['domain']['tcpSec'], 0)
        self.assertEqual(report['fixedIPv4']['http'], '200')
        self.assertNotIn(self.ip, json.dumps(report))
        normal, pinned = [call.args[0] for call in run.call_args_list[1:]]
        self.assertNotIn('--resolve', normal)
        self.assertEqual(pinned[pinned.index('--resolve') + 1], b.HOST + ':8447:' + self.ip)
        for args in [normal, pinned]:
            self.assertEqual(args[-1], b.ORIGIN + '/')
            self.assertEqual(args[1:4], ['-q', '--noproxy', '*'])
            self.assertTrue({'-k', '--insecure', '-L', '--location', '-d', '-u'}.isdisjoint(args))

    def test_redirect_wrong_peer_tls_failure_or_missing_evidence_cannot_pass(self):
        for resolver, normal, pinned, expected in [
            (self.resolved, self.ok, self.ok, 0),
            (self.resolved, self.timeout, self.timeout, 2),
            (self.resolved, self.ok, subprocess.CompletedProcess([], 60, '000||0|0.1|0|0.3'), 2),
            (self.resolved, subprocess.CompletedProcess([], 0, '200|192.0.2.44|0|0.1|0.2|0.3'), self.ok, 2),
            (self.resolved, subprocess.CompletedProcess([], 0, '302|' + self.ip + '|0|0.1|0.2|0.3'), self.ok, 2),
            (subprocess.CompletedProcess([], 0, self.resolved.stdout + '\nipv6_address: ::1'), self.ok, self.ok, 2),
            (OSError(), self.ok, self.ok, 2),
            (self.resolved, self.ok, subprocess.TimeoutExpired('curl', 18), 2),
        ]:
            with self.subTest(normal=normal, pinned=pinned, resolver=resolver), \
                    patch.object(public.subprocess, 'run', side_effect=[resolver, normal, pinned]):
                self.assertEqual(public.compare(self.ip)[1], expected)


class IngressCheck(unittest.TestCase):
    connection = '192.0.2.20 51100 192.0.2.21 22'

    def test_listener_and_https_independent_of_identity_status(self):
        self.assertEqual(ingress.INDEX, b.INDEX_SHA)
        with patch.object(ingress, 'query', side_effect=[None, 'LISTEN 0 128 0.0.0.0:8447 *:*', '200']):
            self.assertEqual(ingress.status(), {'identity': 'unconfirmed', 'listener8447': 'expected',
                                                'localHttps': '200'})
        with patch.object(ingress, 'query', side_effect=['{"identityReady":true,"https":200}', '']) as query:
            self.assertEqual(ingress.status()['listener8447'], 'unexpected')
            self.assertEqual(query.call_count, 2)

    def test_policy_hints_hide_sources_and_do_not_decide_access(self):
        listing = 'Status: active\nDefault: deny (incoming)\n8447/tcp ALLOW IN 192.0.2.20\n8447 (v6) ALLOW IN Anywhere'
        chains = '{"nftables":[{"chain":{"family":"inet","hook":"input","policy":"drop"}}]}'
        with patch.object(ingress, 'query', side_effect=[listing, '-P INPUT DROP', chains]):
            self.assertEqual(ingress.policies(), {'ufw':'active', 'ufwIncoming':'deny', 'ufw8447Actions':['ALLOW'],
                                                  'iptablesInputPolicy':'DROP', 'nftInputPolicies':['drop']})
        with patch.object(ingress, 'query', return_value=None):
            self.assertIsNone(ingress.policies()['nftInputPolicies'])

    def test_scoped_ipv4_ufw_action_without_exposing_the_addresses(self):
        listing = ('Status: active\nDefault: deny (incoming)\n'
                   '192.0.2.21 8447/tcp    ALLOW IN    192.0.2.20  # mily-e028-mac\n'
                   '192.0.2.21 8447/tcp on eth0  DENY IN  192.0.2.22\n'
                   '8447/udp ALLOW IN Anywhere\n8447/tcp (v6) ALLOW IN Anywhere (v6)\n'
                   '8447/tcp ALLOW OUT Anywhere\n18447/tcp ALLOW IN Anywhere')
        with patch.object(ingress, 'query', side_effect=[listing, None, None]):
            summary = ingress.policies()
        self.assertEqual(summary['ufw8447Actions'], ['ALLOW', 'DENY'])
        self.assertNotIn('192.0.2.', json.dumps(summary))

    def test_header_counter_restricts_both_endpoints_and_reports_unavailable(self):
        with patch.object(ingress.shutil, 'which', return_value=None):
            self.assertEqual(ingress.handshake(self.connection)['observation'], 'tool_missing')
        with patch.object(ingress.shutil, 'which', return_value='installed'), \
                patch.object(ingress.subprocess, 'Popen') as run, patch('builtins.print') as signal:
            self.assertEqual(ingress.handshake('::1 123 ::1 22')['observation'], 'no_ipv4_session')
            run.assert_not_called()
            proc = run.return_value.__enter__.return_value
            proc.stdout = ['tcpdump: permission denied']
            proc.wait.return_value = 1
            self.assertEqual(ingress.handshake(self.connection)['observation'], 'unavailable')
            signal.assert_not_called()
            proc.stdout = ['listening on any', 'IP 192.0.2.20.51100 > 192.0.2.21.8447: Flags [S],',
                           'IP 192.0.2.21.8447 > 192.0.2.20.51100: Flags [S.],']
            proc.wait.return_value = 124
            self.assertEqual(ingress.handshake(self.connection),
                             {'observation':'ssh_peer_only','synIn':1,'synAckOut':1})
            signal.assert_called_once_with('E028_SYN_READY', flush=True)
            args = run.call_args.args[0]
            self.assertIn('10s', args)
            self.assertNotIn('-w', args)
            self.assertIn('src host 192.0.2.20 and dst host 192.0.2.21 and dst port 8447', args[-1])
            self.assertIn('src host 192.0.2.21 and src port 8447 and dst host 192.0.2.20', args[-1])


class Diagnostics(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        b.DATA = Path(tmp.name).resolve()
        self.path = b.DATA / 'identity.sqlite'
        self.db = sqlite3.connect(self.path, isolation_level=None)
        self.addCleanup(self.db.close)
        self.path.chmod(0o600)
        self.db.executescript('''
            PRAGMA journal_mode=WAL;
            PRAGMA user_version=5;
            CREATE TABLE businesses(id,environment);
            CREATE TABLE users(subject,enabled,sync_pending,revocation_revision);
            CREATE TABLE grants(subject,business_id,environment);
            INSERT INTO users VALUES ('fixture',1,0,0);
            INSERT INTO businesses VALUES ('vite-ai','test');
            INSERT INTO grants VALUES ('fixture','vite-ai','test');
        ''')

    def test_wal_changes_grants_without_exposing_names(self):
        self.assertEqual(b.identity('fixture', uid)['state'], 'test_only')
        self.db.execute("INSERT INTO businesses VALUES ('vite-ai','production')")
        self.assertEqual(b.identity('fixture', uid)['state'], 'grant_missing')
        self.db.execute("INSERT INTO grants VALUES ('fixture','vite-ai','production')")
        before = contents(b.DATA)
        self.assertEqual(b.identity('fixture', uid), {'testPresent': True, 'state': 'grant_present'})
        self.assertEqual(before, contents(b.DATA))
        self.assertEqual(b.identity('other', uid)['state'], 'account_missing')
        fence = []
        self.assertEqual(b.identity('fixture', uid, fence)['state'], 'grant_present')
        self.db.execute('UPDATE users SET revocation_revision=1')
        self.assertEqual(b.identity('fixture', uid, fence)['state'], 'authorization_changed')
        self.db.execute('UPDATE users SET sync_pending=1')
        self.assertEqual(b.identity('fixture', uid)['state'], 'revocation_pending')
        self.db.execute('UPDATE users SET enabled=0')
        self.assertEqual(b.identity('fixture', uid)['state'], 'account_disabled')

    def test_no_writes_including_when_query_only_is_turned_off(self):
        with b.database(self.path, uid, 5) as reader:
            self.assertEqual(reader.execute('PRAGMA query_only').fetchone(), (1,))
            reader.execute('PRAGMA query_only=OFF')
            with self.assertRaises(sqlite3.OperationalError):
                reader.execute("DELETE FROM users")

    def test_stopped_wal_will_not_create_sidecars(self):
        self.db.close()
        before = contents(b.DATA)
        self.assertEqual(b.inspect(lambda: b.identity('fixture', uid)), {'state':'wal_not_live'})
        self.assertEqual(before, contents(b.DATA))
        self.assertEqual(list(b.DATA.iterdir()), [self.path])

    def test_unsupported_database_and_unsafe_permissions(self):
        self.db.execute('PRAGMA user_version=6')
        check = lambda: b.inspect(lambda: b.identity('fixture', uid))
        self.assertEqual(check()['state'], 'unsupported_schema')
        self.path.chmod(0o644)
        self.assertEqual(check()['state'], 'unsafe_permissions')
        self.assertEqual(b.inspect(lambda: b.receiver(uid)), {'state':'not_found'})
        (b.DATA / 'receiver.sqlite').symlink_to(self.path)
        self.assertEqual(b.inspect(lambda: b.receiver(uid)), {'state':'unsafe_file'})
        with patch.object(b, 'file_info', side_effect=PermissionError('private')):
            self.assertEqual(check(), {'state':'permission'})

    def test_install_conflicts_invalid_plan_and_capacity(self):
        path = b.DATA / 'receiver.sqlite'
        db = sqlite3.connect(path, isolation_level=None)
        self.addCleanup(db.close)
        path.chmod(0o600)
        db.executescript('''
            PRAGMA user_version=2;
            CREATE TABLE installations(id, business, environment, enabled, ttl);
            CREATE TABLE application_plans(installation, body);
            CREATE TABLE samples(installation);
            CREATE TABLE application_samples(installation);
            INSERT INTO installations VALUES ('sensitive','vite-ai','test',1,180000);
        ''')
        check = lambda: b.inspect(lambda: b.receiver(uid))
        self.assertEqual(check()['state'], 'not_installed')
        db.execute("INSERT INTO installations VALUES ('local','vite-ai','production',0,180000)")
        self.assertEqual(check()['state'], 'revoked_slot_occupied')
        db.execute('UPDATE installations SET enabled=1, ttl=1')
        self.assertEqual(check()['state'], 'plan_missing')
        self.assertFalse(check()['hostTtlMatches'])
        db.execute("INSERT INTO application_plans VALUES ('local','invalid')")
        self.assertEqual(check()['state'], 'plan_invalid')
        db.execute('UPDATE application_plans SET body=?', (json.dumps({**b.PLAN, 'taskKey':'secret'}),))
        self.assertEqual(check()['state'], 'plan_conflict')
        self.assertNotIn('secret', json.dumps(check()))
        db.execute('UPDATE application_plans SET body=?', (json.dumps(b.PLAN),))
        db.executescript("""
            INSERT INTO samples VALUES ('sensitive');
            WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i<5000)
            INSERT INTO application_samples SELECT 'local' FROM numbers;
        """)
        report = check()
        self.assertEqual(report['state'], 'matched')
        self.assertEqual(report['capacity']['hostRowsRemaining'], 5000)
        self.assertEqual(report['capacity']['applicationRowsRemaining'], 0)
        with patch.object(b, 'release', return_value={'state':'matched'}), patch.object(b, 'platform', return_value={}), \
                patch.object(b, 'identity', return_value={'state':'grant_present'}):
            self.assertIn('review_storage_capacity', b.diagnose('fixture', uid)['gaps'])
        db.execute("INSERT INTO installations VALUES ('other','vite-ai','production',1,180000)")
        self.assertEqual(check()['state'], 'duplicate_installation')

    def test_no_runtime_inspection_for_wrong_release(self):
        with patch.object(b, 'metadata', return_value=b'wrong release'), patch.object(b, 'command') as command:
            report = b.diagnose('fixture', uid)
            command.assert_not_called()
        self.assertEqual(report['release']['state'], 'unsupported_release')
        self.assertEqual(report['scope']['state'], 'not_checked')
        self.assertNotIn('fixture', json.dumps(report))

    def test_no_receiver_data_for_test_only_or_lost_grant(self):
        with patch.object(b, 'release', return_value={'state':'matched'}), patch.object(b, 'platform', return_value={}), \
                patch.object(b, 'receiver', return_value={'state':'sensitive'}) as read:
            report = b.diagnose('fixture', uid)
            read.assert_not_called()
            self.assertEqual(report['scope']['state'], 'test_only')
            with patch.object(b, 'identity', side_effect=[{'state':'grant_present'}, {'state':'grant_missing'}]):
                report = b.diagnose('fixture', uid)
                read.assert_called_once()
                self.assertEqual(report['receiver'], {'state':'not_checked'})
                self.assertNotIn('sensitive', json.dumps(report))

    def test_only_current_invocation_and_ready_evidence_accepted(self):
        log = json.dumps(dict(event='ready', origin=b.ORIGIN, buildId=b.BUILD, identityAvailable=True))
        self.assertEqual(b.ready(log), 'reported_ready')
        self.assertEqual(b.ready(log + '\n{"event":"identity_unavailable"}'), 'unavailable')
        self.assertEqual(b.ready(log.replace(b.BUILD, 'old')), 'not_ready')
        self.assertEqual(b.ready('rotated'), 'not_observed')
        listeners = 'LISTEN 0 511 0.0.0.0:8447 *:*\nLISTEN 0 511 127.0.0.1:3011 *:*'
        with patch.object(b, 'invocation', side_effect=['a','b']), patch.object(b, 'command',
                side_effect=[log, listeners, '200']):
            self.assertEqual(b.inspect(b.platform)['state'], 'unstable')
        with patch.object(b, 'invocation', return_value='a'), patch.object(b, 'command',
                side_effect=[log, listeners.replace('127.0.0.1','0.0.0.0')]):
            self.assertEqual(b.platform()['localHttps'], 'not_checked')
        with patch.object(b, 'invocation', return_value='a'), patch.object(b, 'command',
                side_effect=[log, listeners, '200']) as cmd:
            self.assertEqual(b.platform()['localHttps'], 'verified_200')
            args = cmd.call_args.args
            self.assertIn(b.HOST + ':8447:127.0.0.1', args)
            self.assertNotIn('-k', args)
            self.assertNotIn('-L', args)

    def test_policy_is_the_proposed_product_policy(self):
        draft = json.loads((root / 'config/products/vite-ai.plan.json').read_bytes())
        self.assertEqual(b.SCOPE, (draft['product']['businessId'], draft['target']['environment']))
        candidate = draft['candidate']
        self.assertEqual(b.PLAN, {**candidate['policy'], **{k:candidate['application'][k]
                                                          for k in ('serviceUnit','healthProfile','taskKey')}})


if __name__ == '__main__':
    if len(sys.argv) == 2:
        print(json.dumps(probe(Path(sys.argv[1]))))
    else:
        unittest.main(verbosity=2)
