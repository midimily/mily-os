"""Offline regression for the E034 pre-stop failure. No production connections."""
import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import Mock, patch
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]

def module(name,file):
    spec = importlib.util.spec_from_file_location(name,file)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


d = module('diagnose',HERE/'diagnose.py')
baseline = module('e025',ROOT/'deploy/e025/deploy.py')
GOOD = dict(event='ready',identityAvailable=True,buildId=d.VERSIONS['E030-B'][1],origin=d.ORIGIN)


class Diagnostic(unittest.TestCase):
    def test_journal_matches_actual_release_gate(self):
        good = json.dumps(GOOD)
        bad = json.dumps({'event':'identity_unavailable','identityFailure':'process_exit'})
        for lines,expected in [
            ([], 'not_observed'), (['unrelated','{}','null'],'not_observed'),
            ([good]+['unrelated']*100,'reported_ready'),
            ([good,bad],'unavailable'), ([bad,good],'reported_ready'),
            ([json.dumps({**GOOD,'identityAvailable':False})],'unavailable'),
            ([json.dumps({**GOOD,'origin':'wrong'})],'origin_mismatch'),
            ([json.dumps({**GOOD,'buildId':d.VERSIONS['E034'][1]})],'build_mismatch')
        ]:
            with self.subTest(expected=expected):
                result = d.evidence([s.encode() for s in lines],'E030-B')
                self.assertEqual(expected,result['identityEvent'])
                self.assertEqual(expected=='reported_ready',
                                 baseline.identity_ready('\n'.join(lines),GOOD['buildId']))

    def test_no_log_data_or_cross_release_match(self):
        message = json.dumps({**GOOD,'identityAvailable':False,'identityFailure':'private-text'})
        self.assertNotIn('private-text',json.dumps(d.evidence([message],'E030-B')))
        self.assertEqual(d.evidence([json.dumps(GOOD)],'E034')['identityEvent'],'build_mismatch')
        self.assertEqual(d.journal('', 'E030-B')['identityEvent'],'no_invocation')
        with patch.object(d.sp,'Popen',side_effect=OSError):
            self.assertEqual(d.journal('a'*32,'E030-B')['identityEvent'],'journal_error')

    def test_listeners_and_tls_are_independent(self):
        with patch.object(d,'query',side_effect=[
                b'LISTEN 0 512 0.0.0.0:8447 0.0.0.0:*\n',b'html200',b'script200',None,None]):
            self.assertFalse(d.listeners()['loopback3011'])
            self.assertEqual(d.web(),{'localHttps':'200','servedAssets':'unknown'})
            self.assertEqual(d.listeners()['listeners'],'unknown')
            self.assertEqual(d.web()['localHttps'],'unconfirmed')

    def test_no_false_success_after_restart(self):
        start = {'InvocationID':'a'*32,'MainPID':'100','ActiveState':'active'}
        with patch.object(d,'service',side_effect=[start,{**start,'InvocationID':'b'*32}]), \
             patch.object(d,'configured',return_value='E030-B'), \
             patch.object(d,'journal',return_value={'identityEvent':'reported_ready'}), \
             patch.object(d,'listeners',return_value={'listeners':'expected'}), \
             patch.object(d,'web',return_value={'servedAssets':'E030-B','localHttps':'200'}):
            result = d.report()
            self.assertFalse(result['stable'])
            self.assertEqual(result['login'],'not_checked')
            self.assertEqual(result['productionHealth'],'unknown')


class Gate(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name)
        shutil.copyfile(ROOT/'deploy/e030b/upgrade.py',folder/'core.py')
        shutil.copyfile(ROOT/'deploy/e034/upgrade.py',folder/'upgrade.py')
        u = module('upgrade',folder/'upgrade.py')
        u.PREVIOUS = folder/'prior'
        u.selection = Mock(return_value=u.PREVIOUS)
        u.core.worker = Mock()
        u.core.verify_unit = Mock(return_value='active')
        u.worker, u.select, u.retention = Mock(), Mock(), Mock()
        u.PREVIOUS.mkdir()
        (u.PREVIOUS/'index.json').write_text(json.dumps({'buildId':GOOD['buildId']}))
        u.trusted = lambda p:p
        self.u = u
        self.state = dict(ActiveState='active',SubState='running',InvocationID='d'*32,
                          MainPID='100',NRestarts='0',ControlGroup='/system.slice/'+u.SERVICE,
                          ActiveEnterTimestampMonotonic=str(time.monotonic_ns()//1000-61_000_000))
        self.old = Mock()
        self.old.show.return_value = self.state
        self.old.identity_ready = baseline.identity_ready
        self.old.output.return_value = ''
        self.old.ORIGIN = baseline.ORIGIN
        self.old.HOST = baseline.HOST
        self.app = u.PREVIOUS/'app'
        self.app.mkdir()
        for name in ['app.js','index.html']:
            (self.app/name).write_bytes(b'page')
        u.digest = lambda f: u.hashlib.sha256(f.read_bytes()).hexdigest()
        self.old.run.return_value.stdout = b'page200'
        u.emit = Mock()
        self.owners = u.live_owners
        u.live_owners = Mock(return_value=('200','300'))
        self.probe = u.identity_probe
        u.identity_probe = Mock()

    def refused(self):
        with self.assertRaises((RuntimeError,OSError)):
            self.u.change(self.old,'preview')
        self.old.run.assert_not_called()
        self.u.worker.assert_not_called()
        self.u.core.worker.assert_not_called()
        self.u.retention.assert_not_called()
        self.u.select.assert_not_called()

    def test_current_absent_event_can_pass_with_independent_evidence(self):
        self.u.change(self.old,'preview')
        self.u.identity_probe.assert_called_once()
        self.assertEqual(self.u.live_owners.call_count,2)
        self.assertEqual(self.old.run.call_count,2)
        self.assertEqual(self.old.show.call_count,2)
        self.old.preflight.assert_called_once()
        self.u.retention.assert_called_once()
        self.u.select.assert_not_called()
        self.assertIs(self.u.emit.call_args.kwargs['admitted'],True)

    def test_negative_or_wrong_event_never_uses_fallback(self):
        for record in [{'event':'identity_unavailable'},{**GOOD,'identityAvailable':False},
                       {**GOOD,'buildId':'other'},{**GOOD,'origin':'other'}]:
            self.old.output.return_value=json.dumps(GOOD)+'\n'+json.dumps(record)
            self.refused()
        self.old.output.return_value='{"event":"ready",'
        self.refused()
        self.old.output.side_effect=OSError()
        self.refused()
        self.u.identity_probe.assert_not_called()

    def test_live_check_refused_during_first_minute(self):
        self.state['ActiveEnterTimestampMonotonic']=str(time.monotonic_ns()//1000)
        self.refused()
        self.u.identity_probe.assert_not_called()

    def test_missing_owner_and_probe_failure_stop_before_apply(self):
        self.u.live_owners.side_effect=RuntimeError('owner')
        self.refused()
        self.u.live_owners.side_effect=None
        self.u.identity_probe.side_effect=RuntimeError('incorrect response')
        self.refused()

    def test_change_during_probe_stops_before_backup(self):
        for cause in ('restart','digest','http_status','owner','degraded'):
            self.old.show.side_effect=[self.state,{**self.state,'InvocationID':'a'*32} if cause=='restart' else self.state]
            self.old.run.return_value.stdout={'digest':b'other200','http_status':b'page302'}.get(cause,b'page200')
            self.u.live_owners.side_effect=[('200','300'),('201','300') if cause=='owner' else ('200','300')]
            self.old.output.side_effect=['','{"event":"identity_unavailable"}' if cause=='degraded' else '']
            with self.subTest(cause=cause), self.assertRaises(RuntimeError):
                self.u.change(self.old,'apply')
            self.u.select.assert_not_called()
            self.u.worker.assert_not_called()
            self.u.core.worker.assert_not_called()
            self.assertTrue(all(c.args[0]=='curl' for c in self.old.run.call_args_list))

    def test_fresh_start_requires_the_original_ready_event(self):
        for logs in ['',json.dumps(GOOD)+'\n{"event":"identity_unavailable"}']:
            with patch.object(baseline,'show',return_value=self.state), \
                 patch.object(baseline,'output',return_value=logs) as query, \
                 patch.object(baseline,'run') as run, patch.object(baseline,'emit') as emit, \
                 patch.object(baseline.time,'monotonic',side_effect=[0,41]):
                with self.assertRaisesRegex(RuntimeError,'Service or identity did not become ready'):
                    self.u.platform(baseline,self.u.PREVIOUS,fresh=True)
                self.assertEqual(query.call_count,1)
                self.assertEqual(query.call_args.args[0],'journalctl')
                emit.assert_called_once_with(service=self.state)
                run.assert_not_called()
                self.u.identity_probe.assert_not_called()

    def test_expected_event_uses_standard_checker(self):
        self.old.output.return_value=json.dumps(GOOD)
        self.u.change(self.old,'preview')
        self.old.healthy.assert_called_once()
        self.u.identity_probe.assert_not_called()

    def test_unexpected_or_ambiguous_socket_is_refused(self):
        good='LISTEN 0 512 0.0.0.0:8447 0.0.0.0:* users:(("node",pid=200,fd=9))\n' \
             'LISTEN 0 512 127.0.0.1:3011 0.0.0.0:* users:(("workerd",pid=300,fd=8))'
        self.assertEqual(self.u.listener_owners(good),('200','300'))
        for bad in [good.replace('127.0.0.1','0.0.0.0'),good.replace('pid=200','pid=200,pid=400'),
                    good.splitlines()[0],good+'\n'+good,good.replace('pid=300','')]:
            with self.assertRaises(RuntimeError):
                self.u.listener_owners(bad)

    def test_wrong_cgroup_binary_or_application_mount_is_refused(self):
        u=self.u
        proc=u.HERE/'proc'
        runtime=u.HERE/'runtime'
        (runtime/'bin').mkdir(parents=True)
        for binary in ('node','workerd'):
            (runtime/'bin'/binary).touch()
        for pid,binary in [('100','node'),('200','node'),('300','workerd')]:
            folder=proc/pid
            folder.mkdir(parents=True)
            (folder/'exe').symlink_to(runtime/'bin'/binary)
            (folder/'cgroup').write_text('0::'+self.state['ControlGroup']+'\n')
        # Keep all /proc and binary lookups inside the disposable tree.
        u.ROOT=runtime
        for pid in ('100','200','300'):
            mount=proc/pid/'root'/runtime.relative_to('/')
            mount.mkdir(parents=True)
            (mount/'app').symlink_to(self.app)
        u.Path=lambda p:proc if p=='/proc' else Path(p)
        self.old.output.return_value='LISTEN 0 512 0.0.0.0:8447 0.0.0.0:* pid=200\nLISTEN 0 512 127.0.0.1:3011 0.0.0.0:* pid=300'
        self.assertEqual(self.owners(self.old,u.PREVIOUS,self.state),('200','300'))
        for item,bad in [(proc/'300/exe',runtime/'bin/node'), (mount/'app',runtime)]:
            original=item.readlink()
            item.unlink()
            item.symlink_to(bad)
            with self.assertRaises(RuntimeError):
                self.owners(self.old,u.PREVIOUS,self.state)
            item.unlink()
            item.symlink_to(original)
        (proc/'300/cgroup').write_text('0::/system.slice/another.service\n')
        with self.assertRaises(RuntimeError):
            self.owners(self.old,u.PREVIOUS,self.state)

    def test_probe_does_not_accept_generic_http_errors(self):
        with patch.object(self.u.http.client,'HTTPConnection') as conn:
            response=conn.return_value.getresponse.return_value
            for status,cache,body in [(403,'no-store',b'forbidden'),(200,'no-store',b'{}'),
                                     (403,'public',b'{"error":"identity_refused"}')]:
                response.status=status
                response.getheader.return_value=cache
                response.read.return_value=body
                with self.assertRaises(RuntimeError):
                    self.probe()
            conn.return_value.request.side_effect=TimeoutError()
            with self.assertRaises(RuntimeError):
                self.probe()
            self.assertEqual(conn.return_value.close.call_count,4)


if __name__=='__main__':
    unittest.main()
