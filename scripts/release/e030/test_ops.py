import importlib.util
from pathlib import Path
import json
import sqlite3
import subprocess
import unittest

HERE=Path(__file__).resolve().parent
def module(path):
    spec=importlib.util.spec_from_file_location(path.stem,path)
    m=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m

capacity=module(HERE.parents[2]/'deploy/e030/capacity.py')
field=module(HERE/'field.py')


class Capacity(unittest.TestCase):
    def setUp(self):
        self.db=db=sqlite3.connect(':memory:',isolation_level=None)
        db.executescript("""
        PRAGMA user_version=2;
        CREATE TABLE installations(id, business, environment,enabled,ttl);
        INSERT INTO installations VALUES('vite-ai-production-a','vite-ai','production',1,180000);
        CREATE TABLE application_plans(installation,body);
        CREATE TABLE samples(installation,received);
        CREATE TABLE application_samples(installation,received);
        INSERT INTO samples VALUES('vite-ai-production-a',100);
        INSERT INTO application_samples VALUES('vite-ai-production-a',101);
        """)
        self.plan=json.dumps(dict(serviceUnit='viteai-product.service',healthProfile='product-v1',
                                  ttlMs=180000,taskKey='approval-notice'))
        db.execute("INSERT INTO application_plans VALUES('vite-ai-production-a',?)",(self.plan,))
        self.addCleanup(db.close)

    def test_scope_and_no_writes(self):
        db=self.db
        db.execute("INSERT INTO samples VALUES('other',999)")
        before=db.total_changes
        report=capacity.inspect(db,1440,2**31,300)
        self.assertTrue(report['admitted'])
        self.assertEqual(report['hostRows'],1)
        self.assertEqual(report['lastHostReceivedMs'],100)
        self.assertEqual(db.total_changes,before)
        self.assertRaises(sqlite3.OperationalError,db.execute,'DELETE FROM samples')

    def test_day_window_preserves_128_rows_per_stream(self):
        for table in ('samples','application_samples'):
            self.db.execute('PRAGMA query_only=OFF')
            self.db.executemany(f"INSERT INTO {table} VALUES('vite-ai-production-a',101)",[()]*3431)
            self.assertTrue(capacity.inspect(self.db,1440,2**31,500)['admitted'])
            self.db.execute('PRAGMA query_only=OFF')
            self.db.execute(f"INSERT INTO {table} VALUES('vite-ai-production-a',102)")
            self.assertEqual(capacity.inspect(self.db,1440,2**31,500)['reasons'],['row_capacity'])
            self.db.execute('PRAGMA query_only=OFF')
            self.db.execute(f'DELETE FROM {table} WHERE received=102')

    def test_wrong_scope_fails(self):
        self.db.execute("UPDATE installations SET environment='test'")
        self.assertRaises(ValueError,capacity.inspect,self.db,15,2**31,512)

    def test_backpressure(self):
        self.db.executemany("INSERT INTO application_samples VALUES('vite-ai-production-a',101)",[()]*4000)
        self.assertTrue(capacity.inspect(self.db,60,2**31,500)['admitted'])
        self.assertEqual(capacity.inspect(self.db,1440,2**31,500)['reasons'],['row_capacity'])
        self.assertEqual(capacity.inspect(self.db,15,2**31,200)['reasons'],['platform_pressure'])
        self.assertFalse(capacity.inspect(self.db,60,2**29,500)['admitted'])

    def test_requires_both_streams_and_compatible_plan(self):
        self.db.execute("DELETE FROM samples")
        self.assertEqual(capacity.inspect(self.db,15,2**31,500)['reasons'],['verify_first_pair'])
        self.db.execute('PRAGMA query_only=OFF')
        self.db.execute("UPDATE application_plans SET body=?",(self.plan.replace('180000','60000'),))
        self.assertRaises(ValueError,capacity.inspect,self.db,15,2**31,500)

    def test_actions(self):
        for window in ('-1','1','all','60;exit 0','6000'):
            self.assertRaises(ValueError,field.remote,{},'start',window)
        self.assertRaises(ValueError,field.remote,{},'restart')
        for action in ('stop','status'):
            role,cmd,payload=field.remote({},action)
            self.assertEqual(role,'A')
            self.assertNotIn('viteai-product.service',cmd)
            self.assertEqual(payload,b'')
            subprocess.run(['bash','-n'],input=cmd,text=True,check=True)

    def test_storage_only(self):
        role,cmd,payload=field.remote({},'storage')
        self.assertEqual((role,payload),('A',b''))
        for forbidden in ('systemd-run','systemctl','sha256sum','sqlite','token','mktemp','curl','milyctl','node.sha256'):
            self.assertNotIn(forbidden,cmd)
        for required in ('runuser -u mily-collector','stat -f','/proc/pressure/io','private/current/data'):
            self.assertIn(required,cmd)
        subprocess.run(['bash','-n'],input=cmd,text=True,check=True)
        subprocess.run(['bash','-n'],input=field.STORAGE,text=True,check=True)


if __name__=='__main__':
    unittest.main()
