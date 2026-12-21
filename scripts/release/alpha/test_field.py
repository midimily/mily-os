"""Simulate the exact upgrade choice and mily-os response. No SSH or live credentials."""
from contextlib import redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock,patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import field
import test_joint as fixture

class Field(unittest.TestCase):
    def setUp(self):
        self.addCleanup(field.obs.select_receiver_release)
        self.enterContext(patch.object(field.obs,'RECEIVER_RELEASE',field.ORIGINAL))
        fixture.Joint.setUpClass()
        self.f=fixture.Joint()
        self.f.setUp()
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir=Path(self.temp.name).resolve()
        self.output=self.enterContext(redirect_stdout(StringIO()))
        self.start=self.f.read()[0]['serviceStartedAtMs']
        self.tx='9'*32
        self.f.catalog=[dict(transaction=self.tx,backupAtMs=self.start-693)]
        self.rows=field.recovery.candidates(json.dumps(self.f.catalog).encode(),self.f.now)
        for obj,key in [(sys.stdin,'isatty'),(sys.stdout,'isatty')]:
            self.enterContext(patch.object(obj,key,return_value=True))
        self.enterContext(patch.object(field.obs,'ROOT',self.dir))
        self.enterContext(patch.object(field.time,'time_ns',return_value=self.f.now*1000000))
        self.enterContext(patch.object(field.obs,'verified_operator',return_value=(Mock(),self.f.info)))
        self.enterContext(patch.object(field.joint,'check_test',return_value='verified'))
        self.enterContext(patch.object(field.joint,'command',return_value='stub'))
        raw=fixture.fixture.sample.encode(self.f.lines)+b'\nactive\n'+json.dumps(self.f.catalog).encode()
        self.fetch=self.enterContext(patch.object(field.obs,'fetch',return_value=raw))
        self.check_copy=field.verify_copy
        self.verify=self.enterContext(patch.object(field,'verify_copy',return_value=0))

    def test_view_never_connects(self):
        self.assertRaises(ValueError,field.main,'view')
        self.fetch.assert_not_called()

    def test_next_release_uses_one_read_and_separate_evidence(self):
        (self.dir/'artifacts/e047-platform').mkdir(parents=True)
        fixture.fixture.sample.NOW=1797850000000
        self.f.setUp()
        field.time.time_ns.return_value=self.f.now*1000000
        self.f.lines[1]['releaseId']=field.CANDIDATE
        self.f.lines[2].update(activeRelease=field.CANDIDATE,builtAt='2026-12-21T08:26:11.900Z')
        self.fetch.return_value=fixture.fixture.sample.encode(self.f.lines)+b'\nactive\n'+json.dumps(self.f.catalog).encode()
        self.assertEqual(field.main('refresh'),0)
        self.fetch.assert_called_once()
        self.assertIn(field.CANDIDATE,self.fetch.call_args.args[0])
        self.assertFalse((self.dir/'.local/e045').exists())
        files=list((self.dir/'.local/e047').rglob('*.json'))
        self.assertEqual(len(files),3)
        for file in files:
            self.assertEqual(json.loads(file.read_bytes())['release'],field.CANDIDATE)
            self.assertNotIn(self.tx,file.read_text())

    def test_unknown_release_refuses_to_write(self):
        self.f.lines[2]['activeRelease']='unrelated'
        self.fetch.return_value=fixture.fixture.sample.encode(self.f.lines)+b'\nactive\n'+json.dumps(self.f.catalog).encode()
        self.assertRaises(ValueError,field.main,'refresh')
        self.assertEqual(list(self.dir.rglob('*.json')),[])

    def test_expired_pilot_requires_new_backup_and_committed_receipt(self):
        end=self.start-5000
        pilot=dict(production='expired',generation=1,revision='1.0.0',used=1,remaining=319,issuedAt=end-1800000,
                   committedAt=end-1790000,lastReceivedMs=end-9000,expiresAt=end)
        self.f.lines[4]['pilot']=pilot
        self.fetch.return_value=fixture.fixture.sample.encode(self.f.lines)+b'\nactive\n'+json.dumps(self.f.catalog).encode()
        with patch('builtins.input',return_value='SEAL-VERIFY'):
            self.assertEqual(field.main('backup'),0)
            self.assertIs(self.verify.call_args.args[2],True)

    def test_active_pilot_never_sealed(self):
        self.f.lines[4]['pilot']=dict(production='configured',generation=1,revision='1.0.0',
            used=1,remaining=319,issuedAt=self.f.now-60000,committedAt=self.f.now-50000,
            lastReceivedMs=self.f.now-3000,expiresAt=self.f.now+1740000)
        self.fetch.return_value=fixture.fixture.sample.encode(self.f.lines)+b'\nactive\n'+json.dumps(self.f.catalog).encode()
        self.assertRaises(ValueError,field.main,'backup')
        self.verify.assert_not_called()

    def test_mismatched_verification_never_accepted(self):
        witness=dict(backupAtMs=self.start-693,databases=field.cold.DATABASES+['resources/platform.sqlite'],
                     archives=6,pending=False)
        with patch.object(field.cold,'recall',return_value=witness), patch.object(field.cold,'main') as run:
            result=dict(isolated=True,cutover=False,ledger='matched_at_check',witness=witness)
            run.side_effect=lambda args:print(json.dumps(result))
            self.assertEqual(self.check_copy((self.tx,self.start-693,True),self.dir),0)
            run.assert_called_once_with(['verify',self.tx])
            result['witness']={**witness,'pending':True}
            self.assertRaises(ValueError,self.check_copy,(self.tx,self.start-693,True),self.dir)

    def test_refresh_saves_only_aggregates(self):
        self.assertEqual(field.main('refresh'),0)
        self.fetch.assert_called_once()
        files=list(self.dir.rglob('*.json'))
        self.assertEqual(len(files),3)
        for f in files:
            self.assertNotIn(self.tx,f.read_text())
        self.verify.assert_not_called()

    def test_cannot_choose_by_rank_or_replay_a_confirm(self):
        for rows in [[],self.rows+self.rows,[(self.tx,'test',self.start+1)],[(self.tx,'test',self.start-60001)]]:
            self.assertIsNone(field.confirm(rows,self.start,self.dir,Mock(side_effect=AssertionError)))
        for value in ('1','VERIFY',''):
            self.assertIsNone(field.confirm(self.rows,self.start,self.dir,lambda prompt:value))
        self.verify.assert_not_called()

    def test_decline_keeps_joint_and_no_seal(self):
        with patch('builtins.input',return_value=''):
            self.assertEqual(field.main('backup'),2)
        self.verify.assert_not_called()
        self.assertIn('693',self.output.getvalue())
        self.assertNotIn(self.tx,self.output.getvalue())

    def test_explicit_confirmation_for_one_eligible_candidate(self):
        with patch('builtins.input',return_value='SEAL-VERIFY'):
            self.assertEqual(field.main('backup'),0)
        self.assertEqual(self.verify.call_args.args[0],(self.tx,self.start-693,False))
        self.assertNotIn(self.tx,self.output.getvalue())

    def test_sealed_backup_needs_matching_stamp_and_verify_only(self):
        (self.dir/(self.tx+'.json')).touch()
        with patch.object(field.cold,'recall',return_value={'backupAtMs':self.start-693}):
            self.assertIsNone(field.confirm(self.rows,self.start,self.dir,lambda prompt:'SEAL-VERIFY'))
            self.assertEqual(field.confirm(self.rows,self.start,self.dir,lambda prompt:'VERIFY'),(self.tx,self.start-693,True))
        with patch.object(field.cold,'recall',return_value={'backupAtMs':self.start}):
            self.assertRaises(ValueError,field.confirm,self.rows,self.start,self.dir,lambda prompt:'VERIFY')

if __name__=='__main__':
    os.umask(0o077)
    unittest.main()
