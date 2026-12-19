"""Local evidence regression. No external project, SSH, production data or credentials."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import handoff
import observe as obs
import test_observe as sample

NOW=sample.NOW
MINUTE=60000


class Handoff(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.full=sample.operating(1440)

    def report(self,minutes):
        with patch.object(obs,'RELEASE',obs.DIAGNOSIS_RELEASE),patch.object(obs,'BUILT','2026-12-19T12:57:06.794Z'):
            case=sample.Observe()
            case.full=deepcopy(self.full)
            case.setUp()
            for stamp in (case.lines[0],case.lines[-1]):
                stamp['marker']['ActiveEnterTimestampMonotonic']=str((obs.DAY+3600000-minutes*MINUTE)*1000)
            return case.read()

    def project(self,report):
        return handoff.snapshot(report,NOW,NOW-2*obs.DAY)

    def test_lab_is_separate_and_does_not_pool_forward_and_reverse_pairs(self):
        def run(reverse):
            minutes=[dict(no=i+1,seconds=60,on=on,queue=(0,3,10)[i%3],requests=600,errors=0,
                          p95ms=108 if on else 100,product=dict(gets=100,timeouts=0,failed=0,enqueued=0))
                     for i,on in enumerate([reverse]*3+[not reverse]*3)]
            return dict(minutes=minutes,scope='isolated-only',reverse=reverse,productionDecision='hold')
        lab=dict(scope='E039-G isolated-only',productionDecision='hold',review=['wall_clock_review'],
                 requests=7200,http5xx=0,acquisitions=1200,timeouts=0,failedAcquisitions=0,runs=[run(False),run(True)])
        lab['runs'][1]['minutes'][0]['p95ms']=105
        result=handoff.isolated_comparison(lab)
        self.assertEqual([r['slowPairs'] for r in result['runs']],[3,2])
        self.assertEqual([r['threeSlowPairs'] for r in result['runs']],[True,False])
        self.assertFalse(result['productionEvidence'])
        for bad in (dict(scope='production'),dict(requests=0),dict(runs=lab['runs'][::-1])):
            self.assertRaises(ValueError,handoff.isolated_comparison,dict(lab,**bad))
        lab['runs'][0]['minutes'][3]['queue']=3
        self.assertRaises(ValueError,handoff.isolated_comparison,lab)

    def test_old_graph_does_not_complete_new_process(self):
        report=self.report(61)
        self.assertEqual(report['operating']['minimumFurtherMinutes'],1379)
        self.assertEqual(report['serviceStartedAtMs'],NOW-61*MINUTE)
        self.assertIn('24',obs.start_note(report))
        view=self.project(report)
        self.assertIn('day',view['issues'])
        self.assertEqual(view['test']['next'],'await_owner_initial_grant')
        del report['serviceStartedAtMs']
        self.assertEqual(self.project(report)['startRangeMs'],[NOW-62*MINUTE+1,NOW-61*MINUTE])

    def test_prior_rotation_and_unarchived_rotation_never_qualify(self):
        report=self.report(1441)
        self.assertFalse(self.project(report)['issues'])
        r=report['rotations']['currentRun']
        r['host']['at']=report['serviceStartedAtMs']-1
        r['application']['archived']=False
        view=self.project(report)
        self.assertEqual(view['issues'],['host_rotation','application_rotation'])
        for item in view['streams'].values():
            self.assertIsNone(item['archivedRows'])

    def test_boundaries_and_projection(self):
        report=self.report(1441)
        for changes in (dict(productionV2=True),dict(scope='other/production'),dict(release=obs.PILOT_RELEASE),
                        dict(serviceMinutes=2400),dict(test=dict(report['test'],route=True))):
            with self.assertRaises(ValueError):
                self.project(dict(report,**changes))
        for revision,next_step in [('1.1.0','probe_active_before'),('1.2.0','probe_active_after'),
                                   ('unrecognized','review_existing_grant')]:
            report['test'].update(state='configured',route=True,revision=revision,expiresAt=NOW+1,extra='never-export')
            view=self.project(report)
            self.assertEqual(view['test']['next'],next_step)
            self.assertEqual(view['test']['authenticatedPlan'],'not_checked')
            self.assertNotIn('never-export',str(view))
        report['test'].update(revision='1.2.0',expiresAt=NOW)
        self.assertEqual(self.project(report)['test']['next'],'review_existing_grant')


if __name__=='__main__':
    unittest.main()
