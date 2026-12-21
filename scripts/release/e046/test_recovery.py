"""Exercise the actual Mac escrow logic with fixed simulated B responses, never SSH."""
from contextlib import redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock

sys.path.insert(0,str(Path(__file__).resolve().parent))
import recovery as r
import test_accept
from test_accept import NOW, PIN, TX


class Recovery(unittest.TestCase):
    def setUp(self):
        fixture=test_accept.Cold()
        fixture.setUp()
        self.event=fixture.event
        self.event['platform']['verifiedDatabases'].append('resources/platform.sqlite')
        self.event['platform']['archivesVerified']=6
        self.stamp=self.event['platform']['backupAtMs']
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve()
        self.folder=self.root/'.local/e045/cold'
        self.rows=r.candidates(json.dumps([dict(backupAtMs=self.stamp,transaction=TX)]).encode(),NOW)
        self.output=StringIO()
        self.enterContext(redirect_stdout(self.output))
        self.enterContext(patch.object(r.obs,'ROOT',self.root))
        self.enterContext(patch.object(r.obs,'verified_operator',return_value=(Mock(),{})))
        self.enterContext(patch.object(r.cold.time,'time_ns',return_value=NOW*1000000))
        self.fetch=self.enterContext(patch.object(r.obs,'fetch',side_effect=self.remote))

    def remote(self,script):
        raw=json.dumps(self.event).encode()
        self.event['cold']='cold-check'
        return raw

    def choose(self,*answers):
        return r.choose(self.rows,self.folder,Mock(side_effect=answers))

    def test_ambiguous_and_malformed(self):
        row={'backupAtMs':NOW,'transaction':TX}
        for data in [[row,row],[row,dict(row,transaction='1'*32)],[dict(row,backupAtMs=NOW+1)],
                     [dict(row,secret='x')],[dict(row,transaction='../file')]]:
            self.assertRaises(ValueError,r.candidates,json.dumps(data).encode(),NOW)

    def test_no_automatic_seal(self):
        self.assertIsNone(self.choose(''))
        self.assertIsNone(self.choose('1',''))
        self.assertIsNone(self.choose('1','VERIFY'))
        self.assertRaises(ValueError,self.choose,'0')
        self.fetch.assert_not_called()

    def test_seal_and_verify_never_echo_locator_or_pin(self):
        self.assertEqual(r.verify(self.choose('1','SEAL-VERIFY'),self.folder),0)
        self.assertEqual(self.fetch.call_count,2)
        self.assertIsNone(self.choose('1','SEAL-VERIFY'))
        choice=self.choose('1','VERIFY')
        self.assertEqual(choice,(TX,self.stamp,True))
        self.assertNotIn(TX,self.output.getvalue())
        self.assertNotIn(PIN,self.output.getvalue())
        self.assertEqual(len(list((self.folder.parent/'verified').glob('*.json'))),1)
        self.assertIn('"cutover": false',self.output.getvalue())

    def test_pending_costs_are_not_clearance(self):
        self.event['costs']['pending']=True
        self.assertEqual(r.verify(self.choose('1','SEAL-VERIFY'),self.folder),2)

    def test_mismatched_backup_time_stops_before_verify(self):
        self.assertRaises(ValueError,r.verify,(TX,self.stamp+1,False),self.folder)
        self.assertEqual(self.fetch.call_count,1)
        self.assertFalse((self.folder.parent/'verified').exists())


if __name__=='__main__':
    os.umask(0o077)
    unittest.main()
