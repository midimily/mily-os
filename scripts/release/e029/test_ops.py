"""No SSH or production access. Exercise orchestration, exact rollback, role and token boundaries."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE=Path(__file__).resolve().parent
root=HERE.parents[2]

def module(path):
    spec=importlib.util.spec_from_file_location(path.stem,path)
    result=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result

b=module(root/'deploy/e029/b.py')
field=module(HERE/'field.py')
tx='b'*32

class Unit:
    SERVICE='platform.service'
    def __init__(self):
        self.state='active'
        self.calls=[]
        self.fault=False
        self.refuse=False

    def run(self, command,action,unit):
        assert command=='systemctl' and unit==self.SERVICE
        self.calls.append(action)
        self.state={'stop':'inactive','start':'active'}[action]

    def show(self,*args):
        return {'ActiveState':self.state}

    def healthy(self,index):
        assert self.state=='active'
        self.calls.append('check')
        if self.fault:
            self.fault=False
            raise RuntimeError('not ready')

    def emit(self,**data):
        pass

    def worker(self,action,job,user):
        assert job==tx and user=='reviewer'
        self.calls.append(action)
        if action=='preview':
            assert self.state=='active'
            return {'changes':['grant']}
        assert self.state=='inactive'
        if action=='recover' and self.refuse:
            raise RuntimeError('stale')
        return {'changed':action!='backup'}

class Operations(unittest.TestCase):
    def change(self,u,action='enroll'):
        return b.change(u,{},action,'reviewer',tx,u.worker)

    def test_enroll(self):
        u=Unit()
        self.assertTrue(self.change(u)['identityReady'])
        self.assertEqual(u.calls,['preview','stop','enroll','start','check'])

    def test_no_stop_on_retry_or_preview_rejection(self):
        u=Unit()
        u.worker=lambda *args:{'changes':[]}
        self.assertFalse(self.change(u)['changed'])
        with self.assertRaises(RuntimeError):
            b.change(u,{},'enroll','reviewer',tx,lambda *args:b.require(False,'conflict'))
        self.assertFalse(u.calls)

    def test_backup(self):
        u=Unit()
        self.assertFalse(self.change(u,'backup')['changed'])
        self.assertEqual(u.calls,['stop','backup','start','check'])

    def test_health_failure_undoes_only_an_untouched_candidate(self):
        u=Unit()
        u.fault=True
        with self.assertRaisesRegex(RuntimeError,'not ready'):
            self.change(u)
        self.assertEqual(u.calls[-5:],['check','stop','recover','start','check'])
        u.fault=u.refuse=True
        with self.assertRaisesRegex(RuntimeError,'stale'):
            self.change(u,'rotate')
        self.assertEqual(u.state,'inactive')

    def test_failed_backup_restarts_original(self):
        u=Unit()
        with self.assertRaisesRegex(RuntimeError,'backup failure'):
            b.change(u,{},'backup','reviewer',tx,lambda *args:b.require(False,'backup failure'))
        self.assertEqual(u.calls,['stop','start','check'])

    def test_failed_withdraw_does_not_enable_old_token(self):
        u=Unit()
        u.fault=True
        with self.assertRaisesRegex(RuntimeError,'not ready'):
            self.change(u,'withdraw')
        self.assertNotIn('recover',u.calls)

    def test_handoff_only_over_stdin(self):
        token=b'mi_'+b'a'*43
        with patch.object(field,'verified'),patch.object(field,'ssh',side_effect=[token,None]) as run:
            capture=io.StringIO()
            with contextlib.redirect_stdout(capture):
                field.main(['transfer',tx])
            self.assertFalse(capture.getvalue())
            self.assertEqual(run.call_args_list[1].args,('A','receive',[],token))
        for bad in [b'',token+b'\n',b'bad response']:
            with patch.object(field,'verified'),patch.object(field,'ssh',return_value=bad) as run:
                with self.assertRaises(RuntimeError):
                    field.main(['transfer',tx])
                self.assertEqual(run.call_count,1)

    def test_failed_ssh_does_not_forward(self):
        with patch.object(field,'verified'),patch.object(field,'ssh',side_effect=sp.CalledProcessError(255,'ssh')) as run:
            with self.assertRaises(sp.CalledProcessError):
                field.main(['transfer',tx])
            self.assertEqual(run.call_count,1)

    def test_malformed_actions_never_reach_ssh(self):
        with patch.object(field,'ssh') as run:
            for args in [['transfer','../'],['B','handoff',tx],['B','enroll'],['B','enroll','x;echo'],
                         ['A','receive'],['A','once','repeat'],['B','recover','abc'],['B','once']]:
                with self.assertRaises(RuntimeError):
                    field.main(args)
            run.assert_not_called()

class Package(unittest.TestCase):
    def test_signed_scripts_and_tampering(self):
        for role in ['A','B']:
            field.verified(role,folder)
            for action in field.OPS[role]:
                code,_=field.remote(role,action,[],folder)
                sp.run(['bash','-n'],input=code,text=True,check=True)
        with tempfile.TemporaryDirectory() as d:
            copy=Path(d)
            for file in folder.iterdir():
                if file.name.startswith(('release-index','test-signing','mily-os-e029-B')):
                    shutil.copyfile(file,copy/file.name)
            _,path=field.verified('B',copy)
            with path.open('ab') as f:
                f.write(b'X')
            with self.assertRaises(sp.CalledProcessError):
                field.verified('B',copy)

if __name__=='__main__':
    folder=Path(sys.argv.pop(1)) if len(sys.argv)>1 else field.DEFAULT
    unittest.main(verbosity=2)
