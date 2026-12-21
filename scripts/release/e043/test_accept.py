"""Offline fixture regression. No host, production archive, SSH credentials or model."""
import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import accept as a
import cold
import snapshot
import test_observe as base

NOW = base.NOW
TX = 'a'*32
PIN = 'c'*64


def projections(now=NOW):
    row = dict(day='2026-12-19',model='fixture-2026-03-17',calls=1,input=202,output=65,
               settled=444000,reserved=0,held=0)
    data = dict(format=1,pending=False,asOf=now-1200,rows=[row])
    return [dict(usage=dict(timer='active',snapshot='readable',modelRequests=0,asOf=now-1300)),
            snapshot.monthly('web',data),snapshot.monthly('ledger',dict(data,asOf=now-800))]


def lines(parts):
    return base.encode(parts).splitlines()+[b'OK']


class Accept(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        base.Observe.setUpClass()
        fixture = base.Observe()
        fixture.setUp()
        cls.frames = fixture.lines

    def assess(self,parts, frames=None):
        data = frames or self.frames
        raw = b'\n'.join([base.encode(data[:-1]),a.DELIMITER.encode(),*parts,base.encode(data[-1:])])
        return a.assess(raw,NOW,dict(release=a.obs.RELEASE,checkedAt=NOW-1000,state='matched'))

    def test_matching(self):
        report=self.assess(lines(projections()))
        costs=report['costs']
        self.assertEqual(costs['remainingNanoUsd'],9_999_556_000)
        self.assertEqual(a.usd(costs['settledNanoUsd']),'$0.000444000')
        self.assertEqual(report['gaps'],[])
        self.assertFalse(costs['budgetHold'] or report['capacityValidated'])
        self.assertEqual(report['productionHealth'],'unknown')
        for private in ('do-not-print','fixture','digest',base.RUN):
            self.assertNotIn(private,json.dumps(report))

    def test_same_total_changed_model_fails(self):
        items=projections()
        other=snapshot.monthly('ledger',dict(format=1,pending=False,asOf=NOW-800,rows=[
            dict(day='2026-12-19',model='other-2026-03-17',calls=1,input=202,output=65,settled=444000,reserved=0,held=0)]))
        items[-1]=other
        self.assertIn('cost_mismatch',self.assess(lines(items))['gaps'])

    def test_pending_legacy_and_zero(self):
        items=projections()
        for settled,pending,warning,hold in [(444000,True,False,True),(6*10**9,False,True,False),
                 (10*10**9,False,True,True),(12*10**9,False,True,True),(0,False,False,False)]:
            for row in items[1:]:
                row.update(settled=settled,pending=pending)
            result=self.assess(lines(items))
            self.assertEqual((result['costs']['budgetHold'],result['costs']['warningActive']),(hold,warning))
            self.assertEqual('review_known_trial' in result['gaps'],not settled)
            self.assertEqual('cost_pending' in result['gaps'],pending)

    def test_stale_utc_midnight_inconsistent_timer_and_missing_projection(self):
        items=projections()
        items[0]['usage']['asOf']=items[1]['asOf']=NOW-240000
        self.assertIn('cost_stale',self.assess(lines(items))['gaps'])
        midnight=(NOW//a.obs.DAY)*a.obs.DAY+1000
        self.assertEqual(a.bill(lines(projections(midnight)),midnight-2000,midnight)['state'],'stale')
        items=projections()
        items[0]['usage']['timer']='off'
        self.assertIn('cost_invalid',self.assess(lines(items))['gaps'])
        partial=self.assess([b'FAILED'])
        self.assertIn('cost_unavailable',partial['gaps'])
        self.assertEqual(partial['platform']['streams']['host']['rows'],3012)

    def test_restart_version_and_scope(self):
        for change in ('restart','version','scope'):
            frames=copy.deepcopy(self.frames)
            if change=='restart':
                frames[0]['marker']['InvocationID']='f'*32
            elif change=='version':
                frames[2]['activeRelease']=a.obs.PILOT_RELEASE
            else:
                frames[5]['retention']['scope']='vite-ai/test'
            with self.assertRaises(ValueError):
                self.assess(lines(projections()),frames)

    def test_public_pin_and_no_redirect(self):
        digest=hashlib.sha256(b'expected').hexdigest()
        raw=json.dumps(dict(buildId='user-test',files={name:digest for name in a.ASSETS.values()})).encode()
        info=dict(origin=a.ORIGIN,buildId='user-test',application=hashlib.sha256(raw).hexdigest())
        files=a.manifest(info,raw)
        with self.assertRaises(ValueError):
            a.manifest(info,raw+b' ')
        for body,code,ip,want in [(b'expected',200,a.obs.HOST,'matched'),(b'other',200,a.obs.HOST,'digest_mismatch'),
                (b'expected',302,a.obs.HOST,'unavailable'),(b'expected',200,'127.0.0.1','peer_unconfirmed')]:
            response=subprocess.CompletedProcess([],0,body+f'\n{code}|{ip}'.encode())
            with patch.object(a.subprocess,'run',return_value=response) as run:
                result=a.public(files)
                self.assertEqual(set(result['assets'].values()),{want})
                self.assertEqual(run.call_count,3)
                self.assertNotIn('-L',run.call_args.args[0])

    def test_read_only_command(self):
        class Field:
            def remote(self, action, info):
                return 'set -eu\nexec /usr/bin/python3 -I -B ./upgrade.py '+action+'\n'
        with patch.object(a.obs,'verified_operator',return_value=(Field(),{})):
            script=a.command()
        subprocess.run(['/bin/bash','-n'],input=script.encode(),check=True)
        self.assertEqual(script.count(a.obs.STAMP),2)
        self.assertEqual(script.count('runuser -u '),2)
        self.assertNotIn('upgrade.py apply',script)
        self.assertNotIn('systemctl start',script)
        self.assertNotIn('OPENAI_API_KEY',script)
        self.assertNotIn('export(',script)


class Cold(unittest.TestCase):
    def setUp(self):
        self.event=dict(cold='cold-seal',cutover=False,rpo='not_verified',rto='not_verified',
             elapsedMs=2245,backupAgeSeconds=500,
             costs=dict(ledger='matched_at_check',limitNanoUsd=a.LIMIT,latestOffsite='not_checked',
                        promoted=False,outbound=False,pending=False,pin=PIN),
             platform=dict(transaction=TX,inventory='3'*64,verifiedDatabases=cold.DATABASES.copy(),
                backupAtMs=NOW-500000,restoreVerified=True,isolated=True,started=False,dataRestored=False,
                credentials='sessions_tickets_and_collectors_disabled',archivesVerified=0,
                lastReceived={k:dict(sequence=28,receivedAt=NOW-600000) for k in ('host','application')}))

    def project(self,event=None, expected=None):
        return cold.project(json.dumps(event or self.event).encode(),
                            'cold-check' if expected else 'cold-seal', TX, NOW,expected)

    def test_six_databases_require_receiver_release(self):
        self.event['platform']['verifiedDatabases']+=['resources/platform.sqlite','resources-production/platform.sqlite']
        self.assertRaises(ValueError,self.project)
        with patch.object(a.obs,'RELEASE',a.obs.RECEIVER_RELEASE):
            self.assertEqual(len(self.project()['witness']['databases']),6)
            self.event['platform']['verifiedDatabases'].append('unexpected.sqlite')
            self.assertRaises(ValueError,self.project)

    def test_create_only_receipt(self):
        result=self.project()
        self.assertEqual(result['offsite'],'not_checked')
        self.assertEqual(result['rpo'],'not_verified')
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp).resolve()
            witness=result['witness']
            cold.keep(folder,witness)
            with self.assertRaises(FileExistsError):
                cold.keep(folder,dict(witness,pin='b'*64))
            self.assertEqual(cold.recall(folder,TX),witness)
            self.event['cold']='cold-check'
            self.assertEqual(self.project(expected=PIN)['witness'],witness)
            with self.assertRaises(ValueError):
                self.project(expected='b'*64)
            file=folder/(TX+'.json')
            file.chmod(0o640)
            with self.assertRaises(ValueError):
                cold.recall(folder,TX)
            with self.assertRaises(ValueError):
                cold.recall(folder,'../'+TX)

    def test_bad_positions_account_and_mixed_database(self):
        for group,key,value in [('platform','transaction','f'*32),('platform','verifiedDatabases',cold.DATABASES[:-1]),
                ('platform','started',True),('platform','archivesVerified',None),('costs','outbound',True),
                ('costs','ledger','stale'),('costs','limitNanoUsd',10**11),('platform','lastReceived',{'host':None})]:
            event=copy.deepcopy(self.event)
            event[group][key]=value
            with self.assertRaises(ValueError):
                self.project(event)

    def test_catalog_filters_partial_and_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp).resolve()
            entry=folder/('e029-'+TX)
            entry.mkdir(mode=0o700)
            (folder/('e029-'+'b'*32)).symlink_to(entry)
            for name in ['archives','previous']:
                (entry/name).mkdir(mode=0o700)
            (entry/'before.json').touch(mode=0o600)
            self.assertEqual(cold.catalog(folder),[])
            (entry/'archives.json').touch(mode=0o600)
            self.assertEqual([i['transaction'] for i in cold.catalog(folder)],[TX])


if __name__=='__main__':
    os.umask(0o077)
    unittest.main()
