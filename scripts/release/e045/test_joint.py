"""Local simulations only. No remote shell, production key or live test bearer."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock,patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import joint
import test_window as fixture
from joint import obs


class Joint(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture.Window.setUpClass()

    def setUp(self):
        case=fixture.Window()
        case.setUp()
        self.lines=case.last
        self.now=case.now
        self.info=dict(releaseId=obs.RECEIVER_RELEASE)
        self.grant=self.lines[5]['resources']
        self.grant.update(planRevision=joint.PLAN)
        self.catalog=[dict(backupAtMs=self.now-60000,transaction='9'*32)]
        self.active=dict(format=1,project_key='vite-ai',environment='test',state='active',
            reason=None,revision='1.2.0',manifest_sha256=obs.KNOWN['1.2.0'],
            base_sha256=obs.KNOWN['1.1.0'],plan_revision=joint.PLAN)

    def read(self):
        raw=fixture.sample.encode(self.lines)+b'\nactive\n'+json.dumps(self.catalog).encode()
        return joint.collect(raw,self.now)

    def test_rotations_must_belong_to_this_invocation(self):
        b,p,_,t,d=self.read()
        out=joint.summary(b,p,t,d,'verified')
        self.assertEqual(out['issues'],['host_rotation','application_rotation'])
        self.assertNotIn('9'*32,str(out))
        self.assertNotIn(joint.PLAN,str(out))
        self.assertFalse(out['restoreVerified'])
        self.assertEqual(out['decision'],'hold')
        stamp=self.now-5000
        self.lines[7]['rotations']=dict(state='observed',eventsSeen=2,withoutArchive=0,
            last=[dict(at=stamp,channel=k,retired=720,archived=True) for k in ('host','application')])
        for c in self.lines[8]['channels'].values():
            c['latestFileMs']=stamp
        b,p,_,t,d=self.read()
        result=joint.summary(b,p,t,d,'verified')
        self.assertEqual(result['issues'],[])
        self.assertFalse(result['grantIssued'])
        self.assertEqual(result['decision'],'hold')
        issues=joint.summary(b,p,'failed',[],'not_checked')['issues']
        self.assertEqual(issues,['check_retention','check_test','no_backup_candidate'])

    def test_one_test_probe_no_locator_or_fallback(self):
        b,_,g,_,_=self.read()
        locator='f'*32
        def probe(info,receipt):
            print(json.dumps(dict(receipt=receipt,reported=False,authenticatedPlan=True,active=self.active)))
        field=Mock()
        field.probe.side_effect=probe
        def check():
            return joint.check_test(field,self.info,g,b,self.now)
        with redirect_stdout(io.StringIO()) as printed,patch.object(joint.exchange,'match_receipt',return_value=locator) as match:
            self.assertEqual(check(),'verified')
            field.probe.assert_called_once_with(self.info,locator)
            self.active.update(environment='production')
            self.assertEqual(check(),'probe_unconfirmed')
            match.side_effect=SystemExit('private')
            self.assertEqual(check(),'receipt_unconfirmed')
            self.assertEqual(field.probe.call_count,2)
        self.assertEqual(printed.getvalue(),'')

    def test_no_probe_on_drift(self):
        b,_,g,_,_=self.read()
        field=Mock()
        for delta in [dict(planRevision='a'*64),dict(revision='1.1.0'),dict(manifestSha256='a'*64),dict(expiresAt=self.now)]:
            self.assertEqual(joint.check_test(field,self.info,{**g,**delta},b,self.now),'not_checked')
        b['pilot']['state']='configured'
        self.assertEqual(joint.check_test(field,self.info,g,b,self.now),'not_checked')
        field.owner_home.assert_not_called()
        field.probe.assert_not_called()

    def test_catalog_and_role_validation(self):
        self.catalog[0].update(private='no')
        self.assertRaises(ValueError,self.read)
        self.catalog.clear()
        self.lines[6]['retention']['scope']='vite-ai/test'
        self.assertRaises(ValueError,self.read)

    def test_read_only_shape(self):
        field,info=obs.verified_operator()
        command=joint.command(field,info)
        self.assertEqual(command.count('./upgrade.py status'),1)
        self.assertEqual(command.count('./upgrade.py trends'),1)
        self.assertIn('mily-e031-rotate.timer',command)
        for item in ['authorize-production','rotate-production','systemctl start','./upgrade.py backup','/usr/bin/sleep']:
            self.assertNotIn(item,command)


if __name__=='__main__':
    unittest.main()
