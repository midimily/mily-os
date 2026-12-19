"""Local-only synthetic files. Do not inspect operator directories in tests."""
from datetime import datetime,timezone
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import compare
import observe
from test_observe import operating,worker

T=1797585907865
M=60000


def platform(at, minutes, rows):
    return dict(format=1,release=observe.RELEASE,scope=observe.SCOPE,observedAt=at,
        serviceMinutes=minutes,restarts=0,productionV2=False,gaps=['day_short'],
        streams={k:dict(rows=rows,ageSeconds=130,rowsToThreshold=max(0,3600-rows))
                 for k in ('host','application')},
        rotations=dict(log='not_observed',currentRun={}),operating=dict(state='recent'))


def history(t):
    tail=[dict(event='reported',atMs=t-i*M,host='stored',application='stored',live='pass',reason='none')
          for i in (2,1,0)]
    return dict(events=410,dualStored=400,goodLive=400,lastThree=True,invalid=0,maxGapSeconds=181,
                storageSkips=7,replayed=1,errors=1,
                detail=dict(asOfMs=t,continuity='ok',hourStored=50,hourEvents=60,hourStorageSkips=8,
                            hourErrors=1,gaps180=1,gapStartMs=T-7200000,gapEndMs=T-7200000+180672,tail=tail))


def sender():
    h=history(T+210000)
    prior=history(T-390000)
    prior.update(lastThree=False,events=400,dualStored=394,goodLive=394,storageSkips=3)
    prior['detail']['continuity']='interrupted'
    prior['detail']['tail'][0].update(event='skipped',reason='storage',host='missing',application='missing',live='unknown')
    h['prior']=prior
    return dict(format=1,source=compare.A_SOURCE,target='A',service=dict(observedMs=T+210000,running=True,writerLock=True,enabled=True),
                history=h,priorMatch='matched',gaps=[],business=dict(ready='off',task='off',proof='off'),
                storage={},queues=None,v17=dict(package='absent'))


class Reports(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask,os.umask(0o077))
        root=Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.b=root/'b'
        self.a=root/'a'
        self.b.mkdir()
        self.a.mkdir()
        self.old=platform(T-1301268,81,1795)
        self.latest=platform(T,103,1811)
        for obj in (self.old,self.latest):
            name=datetime.fromtimestamp(obj['observedAt']/1000,timezone.utc).strftime('%Y%m%dT%H%M%SZ.json')
            self.path=self.b/name
            self.path.write_text(json.dumps(obj))
        self.source=self.a/'A-20261218-092837-424466Z.json'

    def run_local(self):
        return compare.compare(T+240000,self.b,self.a)

    def test_snapshot_is_not_a_health_signal_or_authorization(self):
        self.assertIsNone(self.run_local()['a'])
        record=sender()
        record['storage']['private']='do-not-export'
        self.source.write_text(json.dumps(record))
        result=self.run_local()
        self.assertEqual(result['bChange']['netRows'],dict(host=16,application=16))
        self.assertEqual(result['a']['longestLivePairGap']['relativeToB'],'before_b_start')
        self.assertEqual(result['a']['prior']['tailStorageSkipMs'],[T-510000])
        self.assertEqual(result['a']['lastThree'],'ok')
        self.assertEqual(result['a']['prior']['sincePrior']['storageSkips'],4)
        self.assertIsNone(result['a']['queueCountersZero'])
        self.assertNotIn('do-not-export',json.dumps(result))
        self.assertEqual(result['productionHealth'],'unknown')
        self.assertFalse(result['activationApproved'] or result['capacityValidated'])

    def test_rotation_or_restart_suppresses_counter_arithmetic(self):
        for changed in (dict(restarts=1),dict(serviceMinutes=12),
                        dict(rotations=dict(log='observed',currentRun={'host':dict(at=T-1)})),
                        dict(rotations=dict(log='unknown',currentRun={}))):
            report=compare.growth(self.old,dict(self.latest,**changed))
            self.assertNotIn('netRows',report)
        self.latest['streams']['host'].update(rows=1700,rowsToThreshold=1900)
        self.assertEqual(compare.growth(self.old,self.latest)['state'],'retention_or_reset')

    def test_wrong_scope_version_boundary_or_forged_continuity_refused(self):
        for bad in (dict(scope='vite-ai/test'),dict(release='another'),dict(productionV2=True)):
            with self.assertRaises(ValueError):
                compare.platform(dict(self.latest,**bad))
        report=sender()
        for change in (dict(source='another'),dict(target='B'),dict(priorMatch='none'),dict(gaps=['private'])):
            with self.assertRaises(ValueError):
                compare.sender(dict(report,**change),self.latest)
        for change in (dict(event='skipped'),dict(host='duplicate'),dict(live='unknown'),dict(atMs=T-500000)):
            with patch.dict(report['history']['detail']['tail'][0],**change),self.assertRaises(ValueError):
                compare.sender(report,self.latest)
        report['history']['detail']['gapEndMs']+=1000
        with self.assertRaises(ValueError):
            compare.sender(report,self.latest)

    def test_duplicate_keys_links_and_invalid_newest_do_not_fall_back_to_older_report(self):
        self.path.write_text('{"format":1,"format":1}')
        with self.assertRaises(ValueError):
            self.run_local()
        self.path.unlink()
        self.path.symlink_to(self.source)
        with self.assertRaises(OSError):
            self.run_local()

    def test_old_samples_are_not_reclassified_and_uncertain_clocks_fail_closed(self):
        metrics=operating(1440)
        self.assertEqual(metrics['day']['arrivalGaps']['resolution'],'minute_samples')
        t=metrics['lastSampleMs']
        rows=[dict(at=t-i*M,run='single',memory=1,receiver=1,pressure=False,lastHost=t-i*M,
                   lastApplication=t-i*M,arrivalGaps=dict(host=None,application=None,clockFault=False))
              for i in range(1440,-1,-1)]
        rows[-1]['arrivalGaps']['application']=dict(endMs=t-10,durationMs=180672)
        day=worker.continuity(rows,t)
        self.assertEqual(day['reasons'],['lastApplication_gap'])
        self.assertEqual(day['arrivalGaps']['resolution'],'committed_arrivals')
        metrics['day']=day
        gaps=[]
        report=observe.trends(metrics,t,t-observe.DAY,gaps,t-1)
        self.assertEqual(report['arrivalGaps']['application']['durationMs'],180672)
        self.assertIn('arrival_gap_application',gaps)
        for change in (dict(clockFault=True),dict(application=dict(endMs=t+1,durationMs=180000)),
                       dict(host=dict(endMs=t,durationMs=179999))):
            with patch.dict(rows[-1]['arrivalGaps'],**change):
                self.assertIn('arrival_history_partial',worker.continuity(rows,t)['reasons'])
        del rows[0]['arrivalGaps']
        self.assertEqual(worker.continuity(rows,t)['state'],'incomplete')

    def test_io_spikes_alone_do_not_explain_storage_skips_or_imply_recovery(self):
        io=dict(startMs=T-300000,endMs=T,seconds=300,samples=151,missing=0,ioHigh=11,
                events=4,dualStored=4,ioPeak=1.27,availableMinMiB=6891,inodeFreeMinPercent=61.61,
                storageSkips=[],serviceReadWriteBytes={'private':'not-for-export'})
        path=self.a/f"io-{io['startMs']}.json"
        path.write_text(json.dumps(io))
        result=self.run_local()
        self.assertNotIn('not-for-export',json.dumps(result))
        self.assertEqual(result['aIo']['causality'],'not_established')
        self.assertEqual(result['aIo']['pairedIoOnly'],0)
        self.assertEqual(result['aIo']['storageSkips'],0)
        io.update(dualStored=3,storageSkips=[dict(atMs=T-50000,near='io',after10s='clear',io=1.23,ioAfter=.68)])
        self.assertEqual(compare.io_window(io,T)['pairedClearAfter10s'],1)
        io['storageSkips'][0]['atMs']=T-500
        with self.assertRaises(ValueError):
            compare.io_window(io,T)
        io.update(missing=151,ioPeak=None,ioHigh=0,storageSkips=[])
        self.assertIsNone(compare.io_window(io,T)['ioPeak'])

    def test_gap_ages_out_and_process_boundaries_do_not_merge(self):
        end=T-observe.DAY-1
        row=dict(run='old',at=T,lastHost=T,arrivalGaps=dict(clockFault=False,host=dict(endMs=end,durationMs=180001),application=None))
        result=worker.arrival_gaps([row],T-observe.DAY)
        self.assertIsNone(result['host'])
        self.assertEqual(worker.arrival_gaps([row,dict(row,run='new')],end)['resolution'],'partial')


if __name__=='__main__':
    unittest.main()
