"""Replay actual E038 minute statistics with synthetic observations. Never connect to B."""
from pathlib import Path
from contextlib import redirect_stdout, redirect_stderr
from io import StringIO
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import observe as obs
sys.path.insert(0,str(obs.ROOT/'deploy/e034'))
import worker

NOW = 1797800000000
RUN = '1'*32


def frame(age):
    marker=dict(ActiveState='active',InvocationID=RUN,NRestarts='0',ActiveEnterTimestampMonotonic='1000000')
    return dict(now=NOW-age,mono=obs.DAY+3600000-age,marker=marker)


def operating(minutes, corrupt=False, lag=0):
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp).resolve()
        db = sqlite3.connect(home/'trends.sqlite')
        (home/'trends.sqlite').chmod(0o600)
        try:
            db.executescript("""PRAGMA user_version=1;
                CREATE TABLE operating(t INTEGER PRIMARY KEY, body TEXT NOT NULL);
                CREATE TABLE counters(id INTEGER PRIMARY KEY,expired INTEGER,evicted INTEGER,lost INTEGER);
                INSERT INTO counters VALUES (1,10,0,0);""")
            for minute in range(minutes,-1,-1):
                at=NOW-3000-minute*60000-lag
                row=dict(run=RUN,at=at,lastHost=at-500,lastApplication=at-200,pressure=False,archiveFiles=2,
                         memory=165*obs.MIB,webRss=70*obs.MIB,swap=0,available=302*obs.MIB,free=8192*obs.MIB,
                         history=7*obs.MIB,receiver=10*obs.MIB,resources=None)
                if corrupt and minute==3:
                    row.update(lastHost=None,pressure=True)
                db.execute('INSERT INTO operating VALUES(?,?)',(at//60000*60000,json.dumps(row)))
            db.commit()
        finally:
            db.close()
        return worker.trend_report(home,NOW-500)


def encode(lines):
    return '\n'.join(map(json.dumps,lines)).encode()


class Observe(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.full=operating(1440)

    def setUp(self):
        self.store=dict(scope=obs.SCOPE,guards=True,availableMiB=8192,archiveFiles=2,
                        hostRows=3012,applicationRows=3011,lastHostReceivedMs=NOW-12000,lastApplicationReceivedMs=NOW-11000)
        self.testgrant=dict(resources={'test':'absent'},testRoute=False,authenticatedPlan='not_checked')
        events=[dict(at=NOW-10000,channel=k,retired=720,archived=True) for k in ('host','application')]
        self.journal=dict(state='observed',eventsSeen=2,last=events,withoutArchive=0)
        self.snapshot=dict(serviceState='active',capacityValidated=False,operating=self.full,
                           rotations=self.journal,restoreChecks=dict(state='not_observed'))
        self.lines=[frame(2000),dict(https=200,identityReady=True,releaseId=obs.RELEASE,service=dict(InvocationID=RUN)),
                    dict(activeRelease=obs.RELEASE,builtAt=obs.BUILT,pageDigestVerified=True),
                    dict(production=dict(scope=obs.SCOPE,private='do-not-print')),self.testgrant,
                    dict(retention=self.store),self.snapshot,frame(0)]

    def read(self):
        return obs.assess(encode(self.lines),NOW)

    def test_full_day_still_no_capacity_or_permission(self):
        result=self.read()
        self.assertEqual(result['evidence'],'observed')
        self.assertEqual(result['test']['next'],'decide_initial_test_grant')
        self.assertFalse(result['capacityValidated'] or result['productionV2'])
        self.assertEqual(result['productionHealth'],'unknown')
        self.assertEqual(result['operating']['MiB']['memory']['max'],165)
        self.assertNotIn(RUN,json.dumps(result))
        self.assertNotIn('do-not-print',json.dumps(result))

    def test_short_run_with_one_older_unconfirmed_minute(self):
        self.snapshot['operating']=metrics=operating(81)
        day=metrics['windows'][1]
        for field in ('recentHostSamples','recentApplicationSamples'):
            day[field]-=1
        report=self.read()
        self.assertIn('day_window_anomaly',report['gaps'])
        self.assertIn('day_short',report['gaps'])
        self.assertEqual(report['operating']['window24h']['unconfirmedHostSamples'],1)
        self.assertEqual(report['operating']['window24h']['missingMinutes'],1358)
        self.assertEqual(report['operating']['window60m']['unconfirmedApplicationSamples'],0)
        err=StringIO()
        with redirect_stderr(err):
            obs.describe(report)
        self.assertIn('1/1 次',err.getvalue())
        self.assertIn('0/0 次',err.getvalue())

    def test_boundary_does_not_classify_closed_gaps_as_pending(self):
        end=1797585907865
        self.assertEqual(obs.minute_boundary(end-2000,end,end-15000),'pending')
        self.assertEqual(obs.minute_boundary(end-8000,end,end-15000),'uncertain')
        self.assertEqual(obs.minute_boundary(end-8000,end,end-1000),'sampled')
        self.assertEqual(obs.minute_boundary(end-2000,end,end-60000),'unfilled')
        self.snapshot['operating']=operating(1440,lag=60000)
        result=self.read()
        self.assertEqual(result['operating']['currentMinute'],'unfilled')
        self.assertEqual(result['operating']['window60m']['missingMinutes'],1)
        self.assertEqual(result['operating']['ageSeconds'],63)

    def test_nested_windows_must_agree(self):
        self.snapshot['operating']=metrics=operating(1440)
        metrics['windows'][0]['recentHostSamples']-=1
        with self.assertRaises(ValueError):
            self.read()
        self.snapshot['operating']=operating(1440,True)
        result=self.read()['operating']
        self.assertEqual(result['window60m']['unconfirmedHostSamples'],1)
        self.assertEqual(result['window60m']['unconfirmedApplicationSamples'],0)
        self.assertEqual(result['window60m']['pressureSamples'],1)

    def test_short_incomplete_unavailable_and_stale(self):
        self.snapshot['operating']=operating(25)
        report=self.read()
        self.assertIn('day_short',report['gaps'])
        self.assertEqual(report['operating']['minimumFurtherMinutes'],1415)
        self.snapshot['operating']=operating(1440,True)
        self.assertIn('day_incomplete',self.read()['gaps'])
        self.snapshot['operating']=operating(1440,lag=127000)
        self.assertIn('operating_stale',self.read()['gaps'])
        self.snapshot['operating']=dict(state='unavailable',capacityValidated=False)
        self.assertIn('operating_unavailable',self.read()['gaps'])

    def test_current_run_rotations_not_old_logs_or_unarchived_rows(self):
        self.journal['last'][0]['at']=NOW-2*obs.DAY
        self.journal['last'][1]['archived']=False
        self.journal['withoutArchive']=1
        result=self.read()
        self.assertEqual(set(result['rotations']['currentRun']),{'application'})
        for gap in ('rotation_missing_host','rotation_discarded_application','review_unarchived_rotation'):
            self.assertIn(gap,result['gaps'])
        self.snapshot['rotations']=dict(state='unknown')
        self.assertIn('rotation_missing_application',self.read()['gaps'])
        self.snapshot['rotations']=dict(state='not_observed',last=[],eventsSeen=0,withoutArchive=0)
        self.assertEqual(self.read()['rotations']['currentRun'],{})

    def test_missing_files_space_stale_streams_restart_and_history_loss(self):
        self.store.update(availableMiB=900,archiveFiles=0,lastHostReceivedMs=NOW-180000,applicationRows=3599)
        self.snapshot['operating']=dict(self.full,pressureEvictions=1,lostHistoryGroups=3)
        for frame_data in (self.lines[0],self.lines[-1]):
            frame_data['marker']['NRestarts']='1'
        result=self.read()
        self.assertEqual(result['streams']['application']['rowsToThreshold'],1)
        for gap in ('low_archive_space','archive_files_missing','no_recent_host','review_restarts','review_history_counters'):
            self.assertIn(gap,result['gaps'])
        self.assertEqual(result['evidence'],'review_needed')

    def test_test_grants_are_not_authenticated_plans(self):
        self.testgrant['testRoute']=True
        data=self.testgrant['resources']
        data.update(test='configured',issuedAt=NOW-5,expiresAt=NOW+10)
        for version,next_step in [('1.1.0','probe_baseline_before_draft'),('1.2.0','probe_four_series_before_test')]:
            data.update(revision=version,manifestSha256=obs.KNOWN[version],series=4)
            self.assertEqual(self.read()['test']['next'],next_step)
            self.assertEqual(self.read()['test']['authenticatedPlan'],'not_checked')
        with patch.dict(data,manifestSha256='x'*64):
            self.assertEqual(self.read()['test']['next'],'review_unrecognized_manifest')
        self.testgrant['testRoute']=False
        data['test']='disabled'
        self.assertEqual(self.read()['test']['next'],'review_disabled_grant')
        data.update(test='expired',expiresAt=NOW)
        self.assertEqual(self.read()['test']['next'],'review_expired_grant')

    def test_fail_closed_on_cross_scope_restart_inconsistent_or_partial_frames(self):
        with self.assertRaises(ValueError):
            obs.assess(encode(self.lines[:-1]),NOW)
        with self.assertRaises(ValueError):
            obs.assess(encode(self.lines),NOW+120000)
        for item,name,bad in [(self.lines[2],'activeRelease','e037'),(self.store,'guards',False),
                              (self.store,'scope','vite-ai/test'),(self.testgrant,'testRoute',True),
                              (self.lines[0]['marker'],'InvocationID','9'*32),(self.store,'hostRows',True)]:
            with self.subTest(field=name),patch.dict(item,{name:bad}),self.assertRaises(ValueError):
                self.read()

    def test_identity_probe_and_duplicate_json(self):
        self.lines[1]=dict(https=200,identityEvent='not_observed',identityProbe='expected_refusal',
                           listenerOwnersVerified=True)
        self.assertEqual(self.read()['identity'],'local_probe')
        duplicate=encode(self.lines).replace(b'"https": 200',b'"https": 503, "https": 200')
        with self.assertRaises(ValueError):
            obs.assess(duplicate,NOW)

    def test_cli_collects_once_and_keeps_only_projected_data(self):
        before=os.umask(0o077)
        self.addCleanup(os.umask,before)
        with tempfile.TemporaryDirectory() as tmp,patch.object(obs,'ROOT',Path(tmp).resolve()), \
                patch.object(obs,'command',return_value='read-only'),patch.object(obs.time,'time_ns',return_value=NOW*1000000), \
                patch.object(obs.subprocess,'check_output',return_value=encode(self.lines)) as run:
            out,err=StringIO(),StringIO()
            with redirect_stdout(out),redirect_stderr(err):
                obs.main(['collect'])
            run.assert_called_once()
            self.assertIn('root@64.176.43.239',run.call_args.args[0])
            self.assertNotIn('119.29.100.138',str(run.call_args.args))
            saved,=(obs.ROOT/'.local/e039/observations').iterdir()
            self.assertEqual(saved.read_text(),out.getvalue())
            self.assertEqual(saved.stat().st_mode & 0o077,0)
            self.assertNotIn('do-not-print',out.getvalue()+err.getvalue())
            self.assertIn('尚未登记',err.getvalue())

    def test_cli_has_no_remote_write_or_custom_target_option(self):
        with patch.object(obs,'command') as command:
            for args in ([],['publish'],['authorize-test'],['collect','other'],['collect','--force']):
                with self.assertRaises(ValueError):
                    obs.main(args)
            command.assert_not_called()


if __name__=='__main__':
    unittest.main()
