import importlib.util
from types import SimpleNamespace
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

BASE=Path(__file__).resolve().parents[3]/'deploy/e030b'


def load(name):
    spec=importlib.util.spec_from_file_location('e030b_'+name,BASE/(name+'.py'))
    obj=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj


class Operations(unittest.TestCase):
    def setUp(self):
        up=self.up=load('upgrade')
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        up.DROP=Path(temp.name).resolve()/'service.d/30.conf'
        up.ROOT=up.DROP.parents[1]/'old'
        up.HERE=up.DROP.parents[1]/'candidate'
        # Simulate root ownership only for our temporary files on the Mac.
        trusted=patch.object(up,'trusted',side_effect=lambda p,directory=False:p)
        trusted.start()
        self.addCleanup(trusted.stop)
        up.emit=lambda **kwargs:None
        self.calls=[]
        self.active='active'
        self.loaded=''
        self.USER='mily-platform'
        self.preflight=lambda:None
        self.free=lambda port:None
        up.worker=lambda old,backup=False:self.calls.append('backup' if backup else 'scope')
        up.platform=lambda old,target,new:self.calls.append('health-new' if new else 'health-old')

    def show(self,unit,*args):
        return dict(ActiveState=self.active,User=self.USER,DropInPaths=self.loaded,
                    FragmentPath=str(self.up.UNIT),NeedDaemonReload='no')

    def systemctl(self,cmd,verb,*args):
        self.assertEqual(cmd,'systemctl')
        self.calls.append(verb)
        if verb=='daemon-reload':
            self.loaded=str(self.up.DROP) if self.up.selection() else ''
        elif verb in ('start','stop'):
            self.active='active' if verb=='start' else 'inactive'
        else:
            self.fail('Unexpected operation')

    def change(self,action):
        old=SimpleNamespace(run=self.systemctl,show=self.show,USER=self.USER,
                            preflight=self.preflight,free=self.free)
        self.up.change(old,{},dict(releaseId='demo'),action)

    def test_preview_is_read_only_and_backup_precedes_switch(self):
        self.change('preview')
        self.assertEqual(self.calls,['health-old','scope'])
        self.calls.clear()
        self.change('apply')
        self.assertEqual(self.calls,['health-old','scope','stop','backup','daemon-reload','start','health-new'])
        self.assertTrue(self.up.selection())
        self.calls.clear()
        self.change('apply')
        self.assertEqual(self.calls,['health-new','scope'])
        self.change('rollback')
        self.assertFalse(self.up.selection())
        self.assertNotIn('backup',self.calls)
        self.assertEqual(self.active,'active')

    def test_external_drop_in_refused_before_stop(self):
        self.loaded='/foreign'
        with self.assertRaises(RuntimeError):
            self.change('apply')
        self.assertFalse(self.calls)
        self.loaded=''
        self.up.DROP.parent.mkdir()
        self.up.DROP.write_text('[Service]')
        with self.assertRaises(RuntimeError):
            self.change('recover')
        self.assertFalse(self.calls)

    def test_failed_backup_recovers_old_without_candidate(self):
        def worker(old,backup=False):
            if backup:
                raise RuntimeError('Disk full')
        self.up.worker=worker
        with self.assertRaisesRegex(RuntimeError,'Disk full'):
            self.change('apply')
        self.assertNotIn('health-new',self.calls)
        self.assertEqual(self.calls[-1],'health-old')
        self.assertEqual(self.active,'active')
        self.assertFalse(self.up.selection())

    def test_unhealthy_candidate_recovers_without_data_restore(self):
        def check(old,target,new):
            if new:
                raise RuntimeError('No identity')
            self.calls.append('health-old')
        self.up.platform=check
        with self.assertRaisesRegex(RuntimeError,'No identity'):
            self.change('apply')
        self.assertEqual(self.calls[-1],'health-old')
        self.assertFalse(self.up.selection())
        self.assertEqual(self.calls.count('backup'),1)
        self.assertEqual(self.active,'active')

    def test_preflight_refusal_keeps_old_active(self):
        def refuse():
            raise RuntimeError('memory')
        self.preflight=refuse
        with self.assertRaisesRegex(RuntimeError,'memory'):
            self.change('apply')
        self.assertNotIn('stop',self.calls)
        self.assertFalse(self.up.selection())

    def test_test_grant_cannot_authorize_production(self):
        probe=load('inspect')
        data=self.up.DROP.parents[1]
        identity=data/'identity.sqlite'
        receiver=data/'receiver.sqlite'
        db=sqlite3.connect(identity)
        db.executescript("""
            CREATE TABLE users(subject,enabled);
            INSERT INTO users VALUES('alice',1);
            CREATE TABLE grants(subject,business_id,environment);
            INSERT INTO grants VALUES('alice','vite-ai','test');
        """)
        db.close()
        db=sqlite3.connect(receiver)
        db.executescript("""
            CREATE TABLE installations(id,business,environment,ttl,enabled);
            INSERT INTO installations VALUES('vite-ai-production-a','vite-ai','production',180000,1);
            CREATE TABLE application_plans(installation,body);
            INSERT INTO application_plans VALUES('vite-ai-production-a','{}');
        """)
        db.close()
        for file in (identity,receiver):
            file.chmod(0o600)
        with self.assertRaisesRegex(ValueError,'grant'):
            probe.inspect(data)


if __name__=='__main__':
    unittest.main()
