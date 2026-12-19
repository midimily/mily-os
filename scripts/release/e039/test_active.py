"""Read a synthetic Mac owner directory. Never make a connection."""
from contextlib import redirect_stdout,redirect_stderr
import hashlib
from io import StringIO
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parent))
import active
sys.path.insert(0,str(active.ROOT/'scripts/release/e034'))
import field

RECEIPT='a3'*16
TOKEN='8d'*32


def plan(version):
    return dict(format=1,project_key='vite-ai',environment='test',revision=version,
                state='active',base_sha256=None if version=='1.1.0' else active.BASE,
                manifest_sha256=active.KNOWN[version],reason=None,
                plan_revision=active.INITIAL if version=='1.1.0' else '9c'*32)


class Active(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask,os.umask(0o077))
        root=Path(self.enterContext(TemporaryDirectory())).resolve()
        self.private=root/RECEIPT
        self.private.mkdir()
        self.directory=root/'out'
        (self.private/'collector-token').write_text(TOKEN)
        self.enterContext(patch.object(field,'owner_home',return_value=root))
        self.client=self.enterContext(patch.object(field.http.client,'HTTPSConnection'))
        self.response=self.client.return_value.getresponse.return_value
        self.response.status=200
        self.out,self.err=StringIO(),StringIO()
        self.enterContext(redirect_stdout(self.out))
        self.enterContext(redirect_stderr(self.err))

    def prepare(self,version):
        data=plan(version)
        self.response.read.return_value=json.dumps(data).encode()
        approval=dict(planRevision=data['plan_revision'],manifestSha256=data['manifest_sha256'],
                      collectorDigest=hashlib.sha256(TOKEN.encode()).hexdigest())
        (self.private/'receipt.json').write_text(json.dumps(dict(approval=approval)))
        return data

    def test_baseline_and_changed_plan_only_export_public_fields(self):
        for version in active.KNOWN:
            data=self.prepare(version)
            for _ in range(2):
                active.export(version,RECEIPT,field,{},self.directory)
                self.client.assert_called_with('mily.midimily.com',8447,timeout=12)
                self.client.return_value.request.assert_called_with(
                    'GET','/v2/plans/active',headers={'Authorization':'Bearer '+TOKEN})
                self.assertEqual(json.loads(self.out.getvalue()),data)
                meta=json.loads(self.err.getvalue())
                path=Path(meta['file'])
                self.assertEqual(path.read_text(),self.out.getvalue())
                self.assertEqual(meta['sha256'],hashlib.sha256(path.read_bytes()).hexdigest())
                self.assertEqual(path.stat().st_mode & 0o077,0)
                for value in (TOKEN,RECEIPT):
                    self.assertNotIn(value,self.out.getvalue()+self.err.getvalue())
                for buf in (self.out,self.err):
                    buf.seek(0)
                    buf.truncate()
        self.assertEqual(len(list(self.directory.iterdir())),2)

    def test_non_matching_active_or_unexpected_fields_never_export(self):
        data=self.prepare('1.2.0')
        for change in [dict(format=True),dict(base_sha256=None),dict(secret=TOKEN),dict(reason=RECEIPT),
                       dict(revision='1.1.0'),dict(environment='production'),dict(project_key='other'),
                       dict(state='expired'),dict(plan_revision='0'*64),dict(manifest_sha256='4'*64)]:
            self.response.read.return_value=json.dumps(dict(data,**change)).encode()
            with self.assertRaises((ValueError,RuntimeError)):
                active.export('1.2.0',RECEIPT,field,{},self.directory)
        self.assertFalse(self.directory.exists())
        self.assertEqual(self.out.getvalue()+self.err.getvalue(),'')

    def test_old_receipt_or_failed_https_never_export(self):
        self.prepare('1.1.0')
        with self.assertRaises(ValueError):
            active.export('1.2.0',RECEIPT,field,{},self.directory)
        self.response.status=403
        with self.assertRaises((ValueError,RuntimeError)):
            active.export('1.1.0',RECEIPT,field,{},self.directory)
        self.assertFalse(self.directory.exists())
        self.assertEqual(self.out.getvalue()+self.err.getvalue(),'')

    def test_no_arguments_for_private_locator_or_other_targets(self):
        with patch.object(active,'verified_operator') as load:
            for args in ([],['production'],['1.2.0',RECEIPT],['1.1.0','other']):
                with self.assertRaises(SystemExit):
                    active.main(args)
            load.assert_not_called()

    def test_e042_selects_the_signed_operator_before_asking_for_a_locator(self):
        obs=active.observe
        with patch.object(obs,'select_diagnosis_release') as choose, patch.object(sys.stdin,'isatty',return_value=True), \
                patch.object(active,'verified_operator') as load, patch.object(active,'getpass',return_value=RECEIPT) as prompt, \
                patch.object(active,'export') as export:
            load.return_value=(field,dict(releaseId=obs.PILOT_RELEASE))
            with self.assertRaises(ValueError):
                active.main(['--e042','1.1.0'])
            choose.assert_called_once()
            prompt.assert_not_called()
            info=dict(releaseId=obs.DIAGNOSIS_RELEASE)
            load.return_value=(field,info)
            active.main(['--e042','1.2.0'])
            export.assert_called_once_with('1.2.0',RECEIPT,field,info,active.ROOT/'artifacts/e044-test-active')


if __name__=='__main__':
    unittest.main()
