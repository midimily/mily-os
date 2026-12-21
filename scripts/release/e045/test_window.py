"""Exercise the actual observer and a pair of simulated service projections, no network."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import window
from window import obs
import archive_probe as probe
import test_observe as sample


class Window(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        obs.select_receiver_release()
        sample.NOW = 1797830000000

    def setUp(self):
        now = self.now = sample.NOW
        case = sample.Observe()
        case.full = sample.operating(6)
        case.setUp()
        case.lines[0]['mono'] = 360000
        case.lines[-1]['mono'] = 362000
        case.lines.insert(4,dict(pilot=dict(production='absent'),authenticatedProductionPlan='not_checked'))
        case.lines[5].update(testRoute=True,resources=dict(test='configured',revision='1.2.0',
            series=4,manifestSha256=obs.KNOWN['1.2.0'],issuedAt=now-86400000,expiresAt=now+86400000,
            planRevision='sensitive'))
        case.snapshot['rotations']=dict(state='not_observed',eventsSeen=0,last=[],withoutArchive=0)
        channels = {k:dict(files=1,verifiedRows=720,matchesFloor=True,latestFileMs=now-86400000)
                    for k in ('host','application')}
        case.lines.insert(-1,dict(channels=channels,journal=probe.journal([])))
        self.last = case.lines
        self.before = deepcopy(self.last[:7]+[self.last[-1]])
        for marker in (self.before[0], self.before[-1]):
            marker['mono']-=75000
            marker['now']-=75000
        for k in ('lastHostReceivedMs','lastApplicationReceivedMs'):
            self.before[6]['retention'][k]-=75000

    def report(self):
        result=window.assess(sample.encode(self.before+self.last),self.now)
        self.assertNotIn('sensitive',str(result))
        self.assertNotIn('do-not-print',str(result))
        self.assertEqual(result[0]['decision'],'hold')
        return result[0]

    def test_short_window_and_no_current_rotation(self):
        summary=self.report()
        self.assertEqual(summary['windowIssues'],[])
        self.assertEqual(summary['productionReceipt'],'disabled')
        self.assertIn('rotation_missing_host',summary['longRunGaps'])
        self.assertNotEqual(summary['day'],'observed')
        self.assertIs(summary['grantIssued'],False)

    def test_no_base_archive_and_wrong_initial_identity(self):
        self.last[6]['retention']['archiveFiles']=1
        self.last[-2]['channels']['application'].update(files=0,verifiedRows=0,matchesFloor=False,latestFileMs=None)
        self.assertIn('review_archives',self.report()['windowIssues'])
        self.before[1]['identityReady']=False
        self.assertRaises(ValueError,self.report)

    def test_retained_row_count_is_not_an_arrival(self):
        self.last[6]['retention'].update(hostRows=5000,
            lastHostReceivedMs=self.before[6]['retention']['lastHostReceivedMs'])
        self.assertIn('host_not_advancing',self.report()['windowIssues'])

    def test_receiver_clock_and_quota(self):
        check,_,_=window.assess(sample.encode(self.before+self.last),self.now-45000)
        self.assertEqual(check['windowIssues'],[])
        self.last[6]['retention']['availableMiB']=1023
        self.assertIn('low_archive_space',self.report()['windowIssues'])
        self.last[5]['resources']['series']=3
        self.before[5]['resources']['series']=3
        self.assertIn('review_test',self.report()['windowIssues'])

    def test_pressure_and_test_drift(self):
        self.last[7]['operating']['windows'][0]['pressureSamples']=1
        self.last[7]['operating']['windows'][1]['pressureSamples']=1
        self.assertIn('review_resources',self.report()['windowIssues'])
        self.before[5]['resources']['planRevision']='changed'
        self.assertRaises(ValueError,self.report)

    def test_reject_other_run_wrong_release_and_short_interval(self):
        for key, bad in [('now',self.now-2000),('mono',361000)]:
            old=self.before[-1][key]
            self.before[-1][key]=bad
            self.assertRaises(ValueError,self.report)
            self.before[-1][key]=old
        self.before[2]['activeRelease']='other'
        self.assertRaises(ValueError,self.report)
        self.before[2]['activeRelease']=obs.RELEASE
        self.before[0]['marker']['InvocationID']='0'*32
        self.assertRaises(ValueError,self.report)

    def test_receipt_is_not_health_or_permission(self):
        for frame in (self.before,self.last):
            frame[4]['pilot'].update(production='configured',revision='1.0.0',generation=1,
                issuedAt=self.now-150000,committedAt=self.now-140000,expiresAt=self.now+900000,
                planRevision='sensitive',used=0,remaining=320,lastReceivedMs=None)
        self.assertEqual(self.report()['productionReceipt'],'no_batch')
        self.last[4]['pilot'].update(lastReceivedMs=self.now-5000)
        self.assertEqual(self.report()['productionReceipt'],'quota_mismatch')
        self.last[4]['pilot'].update(used=1,remaining=319,lastReceivedMs=self.now-5000)
        self.assertEqual(self.report()['productionReceipt'],'recent_receipt')
        self.assertEqual(self.report()['productionHealth'],'unknown')
        self.last[4]['pilot'].update(lastReceivedMs=self.now-141000)
        self.assertEqual(self.report()['productionReceipt'],'prior_or_stale')
        self.last[4]['pilot']['generation']=2
        self.assertRaises(ValueError,self.report)


if __name__=='__main__':
    unittest.main()
