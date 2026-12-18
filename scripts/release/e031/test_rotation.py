import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

source=Path(__file__).resolve().parents[3]/'deploy/e031/rotate.py'
spec=importlib.util.spec_from_file_location('rotate',source)
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


class Retention(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder=Path(tmp.name).resolve()/'backups'
        self.file=Path(tmp.name).resolve()/'receiver.sqlite'
        self.db=sqlite3.connect(self.file)
        self.addCleanup(self.db.close)
        self.db.executescript("""
        PRAGMA user_version=2;
        CREATE TABLE installations(id, business, environment,enabled,ttl);
        INSERT INTO installations VALUES('vite-ai-production-a','vite-ai','production',1,180000);
        CREATE TABLE application_plans(installation,body);
        INSERT INTO application_plans VALUES('vite-ai-production-a',
          '{"ttlMs":180000,"serviceUnit":"viteai-product.service","taskKey":"approval-notice","healthProfile":"product-v1"}');
        """)
        for table in r.CHANNELS.values():
            self.db.execute(f'CREATE TABLE {table}(installation,stream,sequence,observed,received,digest,body,PRIMARY KEY(installation,stream,sequence))')
            self.db.execute(f"INSERT INTO {table} VALUES('test','unused',1,0,0,'x','untouched')")
        self.add(1,3600)

    def row(self,n):
        body=json.dumps({'stream_id':'b'*32,'sequence':n,'observed_at':n*60000})
        return (r.INSTALL,'b'*32,n,n*60000,n*60000,hashlib.sha256(body.encode()).hexdigest(),body)

    def add(self,first,last):
        rows=[self.row(i) for i in range(first,last+1)]
        with self.db:
            for table in r.CHANNELS.values():
                self.db.executemany(f'INSERT INTO {table} VALUES(?,?,?,?,?,?,?)',rows)

    def rotate(self,mib=2048):
        return r.rotate(self.db,self.folder,lambda:mib*r.MIB)

    def test_extended_rollover(self):
        for i in range(17):
            if i:
                self.add(2881+i*720,3600+i*720)
            report=self.rotate()
            self.assertEqual((report['hostRows'],report['applicationRows']),(2880,2880))
            self.assertEqual(report['archiveFiles'],min(10, i+1)*2)
        self.db.close()
        with sqlite3.connect(self.file) as db:
            for table in r.CHANNELS.values():
                self.assertEqual(db.execute(f'SELECT min(sequence),max(sequence) FROM {table} WHERE installation=?',(r.INSTALL,)).fetchone(),(12241,15120))
                self.assertEqual(db.execute(f"SELECT body FROM {table} WHERE installation='test'").fetchone(),('untouched',))
                with self.assertRaisesRegex(sqlite3.IntegrityError,'retired sequence'):
                    db.execute(f'INSERT INTO {table} VALUES(?,?,?,?,?,?,?)',self.row(1))
            self.assertEqual(db.execute('PRAGMA quick_check').fetchone(),('ok',))
        db.close()
        for kind in r.CHANNELS:
            sequences=[]
            for file in self.folder.glob(kind+'-*.json.gz'):
                data=gzip.decompress(file.read_bytes())
                self.assertIn(hashlib.sha256(data).hexdigest(),file.name)
                content=json.loads(data)
                self.assertEqual((content['scope'],content['channel']),(r.SCOPE,kind))
                sequences.extend(row[1] for row in content['rows'])
            self.assertEqual(sorted(sequences),list(range(5041,12241)))

    def test_missing_space(self):
        self.rotate()
        self.add(3601,4320)
        report=self.rotate(512)
        self.assertEqual(report['archiveFiles'],0)
        self.assertFalse(report['rotated']['host']['archived'])
        self.add(4321,5040)
        with self.assertRaisesRegex(ValueError,'emergency'):
            self.rotate(127)
        self.assertEqual(self.rotate()['hostRows'],2880)

    def test_wrong_scope(self):
        with self.db:
            self.db.execute("UPDATE installations SET environment='test'")
        with self.assertRaisesRegex(ValueError,'installation'):
            self.rotate()
        self.assertFalse(self.folder.exists())

    def test_archive_failure_preserves_both_streams(self):
        with patch.object(r,'save',side_effect=OSError('io failure')),self.assertRaises(OSError):
            self.rotate()
        self.assertEqual(r.summary(self.db,self.folder,lambda:2**31)['hostRows'],3600)
        self.assertEqual(self.rotate()['applicationRows'],2880)

    def test_write_failure_during_prune(self):
        def deny(action,*args):
            return sqlite3.SQLITE_DENY if action==sqlite3.SQLITE_DELETE else sqlite3.SQLITE_OK
        self.db.set_authorizer(deny)
        with self.assertRaises(sqlite3.DatabaseError):
            self.rotate()
        self.db.set_authorizer(None)
        self.assertEqual(self.db.execute('SELECT count(*) FROM e031_floor').fetchone(),(0,))
        self.assertEqual(self.rotate()['archiveFiles'],2)

    def test_symlink_and_schema_refusal(self):
        self.folder.mkdir(mode=0o700)
        path=self.folder/'.pending'
        path.symlink_to(self.file)
        with self.assertRaises(ValueError):
            self.rotate()
        path.unlink()
        self.db.execute("CREATE TRIGGER bad AFTER DELETE ON samples BEGIN DELETE FROM installations; END")
        with self.assertRaises(ValueError):
            self.rotate()


if __name__=='__main__':
    os.umask(0o077)
    unittest.main()
