"""Run offline. Does not import peer code or load installed identity files."""
import json
from pathlib import Path
import runpy
import shlex
import stat
import struct
import subprocess as sp
from types import SimpleNamespace
import time
import unittest
from unittest.mock import patch,Mock

D=Path(__file__).resolve().parent
meta=runpy.run_path(str(D/'source_check.py'))
setup=runpy.run_path(str(D/'setup.py'))
activate=runpy.run_path(str(D/'activate.py'))
review=runpy.run_path(str(D/'review.py'))
repair=runpy.run_path(str(D/'repair.py'))
allowed=runpy.run_path(str(D/'credential-fd.py'))['allowed']
response=runpy.run_path(str(D/'response.py'))
audit=runpy.run_path(str(D/'audit.py'))
ticks=runpy.run_path(str(D/'ticks.py'))


class Check(unittest.TestCase):
    def test_fixed_unit_events(self):
        def line(slot,message):
            return json.dumps(dict(__REALTIME_TIMESTAMP=str((slot*300000+52000)*1000),MESSAGE=message))
        def stored(slot,seq):
            return line(slot,json.dumps(dict(status='stored',halt=False,slot=slot*300000,sequence=seq,
                                             windowEnd=slot*300000,failures=0)))
        pressure='E049 deferred pressure'
        events=ticks['project']([stored(1,1),line(2,pressure),line(3,pressure),line(4,'unrelated'),
                                 stored(5,2),stored(5,2),stored(6,3),stored(7,4)])
        self.assertEqual(ticks['summarize'](events),dict(
            counts=dict(stored=3,pressure=2,missing=1,ambiguous=1),longestPressure=2,lastStoredRun=2))
        events[-1][3]-=300000
        self.assertEqual(ticks['summarize'](events)['lastStoredRun'],0)
        self.assertIsNone(ticks['summarize']([]))

    def test_sender_receipt(self):
        state=dict(status='stored',halt=False,slot=1200000,sequence=2,windowEnd=1200000,failures=0)
        raw=b'confirmed=yes\nActiveState=active\nUnitFileState=enabled\n'+json.dumps(state).encode()
        src=audit['sender'](raw)
        w=dict(current=True,end=1200000,received=1250000,sent=0,failed=0,unknown=0)
        bot=dict(state='configured',issuedAt=900000,expiresAt=2500000,window=w)
        compare=audit['compare']
        self.assertEqual(compare(src,bot),'matched')
        deferred=audit['sender'](raw+b'\nlastDeferred=pressure\n')
        self.assertEqual(compare(deferred,bot),'previous_only')
        self.assertEqual(compare(dict(src,halt=True),bot),'stopped')
        self.assertEqual(compare(dict(src,enabled=False),bot),'stopped')
        self.assertEqual(compare(dict(src,sequence=0),bot),'unmatched')
        self.assertEqual(compare(dict(src,windowEnd=900000),bot),'unmatched')
        self.assertEqual(compare(src,dict(bot,issuedAt=900001)),'unmatched')
        self.assertEqual(compare(src,dict(bot,window=dict(w,current=False))),'expired')
        self.assertEqual(compare(src,dict(bot,state='revoked')),'missing')

    def test_page_readback(self):
        w=dict(current=True,end=1200000,received=1250000,sent=0,failed=0,unknown=0)
        result=dict(release=review['RELEASE'],scope='vite-ai/production',
                    comparison='matched',bot=dict(expiresAt=2500000,window=w))
        page=dict(release=result['release'],scope=result['scope'],receivedAt=w['received'],
                  quality='no_samples',evaluatedAt=1300000,expiresAt=2100000)
        matches=audit['same_window']
        self.assertTrue(matches(result,page))
        for change in [dict(scope='vite-ai/test'),dict(release='other'),dict(receivedAt=1550000),
                       dict(evaluatedAt=2100000),dict(value={}),dict(quality='fresh')]:
            self.assertFalse(matches(result,dict(page,**change)))
        self.assertFalse(matches(dict(result,comparison='previous_only'),page))
        w.update(sent=1,failed=1,unknown=2)
        self.assertFalse(matches(result,page))
        value=dict(total=4,sent=1,failed=1,unknown=2,windowEnd=w['end'])
        self.assertTrue(matches(result,dict(page,quality='partial',value=value)))
        self.assertFalse(matches(result,dict(page,quality='partial',value=dict(value,failed=0))))
        self.assertFalse(matches(result,dict(page,quality='fresh',value=value)))

    def setUp(self):
        # Offline tests must not look like live operator prompts or deployment receipts.
        output=patch('builtins.print')
        output.start()
        self.addCleanup(output.stop)

    def fixtures(self):
        tables=meta['TABLES']
        return {meta['START']:['1\t1\t1000'],
                meta['COLUMNS']:['\t'.join((db,table,c)) for (db,table),cols in tables.items() for c in cols],
                meta['ENGINES']:['3'],meta['INDEXES']:['bot_monitor_runs\tPRIMARY\tid\tYES',
                    'wecom_bot_dispatches\tPRIMARY\tid\tYES',
                    'bot_monitor_deliveries\tbot_monitor_deliveries_created_at_idx\tcreated_at\tYES'],
                meta['USER']:['1\t1\t1'],
                meta['GRANTS']:["GRANT SELECT ("+', '.join(sorted(cols))+") ON "+db+'.'+table+
                                " TO 'viteai_e049_ro'@'localhost'" for (db,table),cols in tables.items()]}

    def test_metadata(self):
        fixtures=self.fixtures()
        def view():
            r={}
            meta['inspect'](fixtures.__getitem__,r)
            return r
        self.assertTrue(view()['leastPrivilege'])
        self.assertEqual(view()['index'],'ready')
        fixtures[meta['GRANTS']].append("GRANT ALL ON *.* TO 'viteai_e049_ro'@'localhost'")
        self.assertFalse(view()['leastPrivilege'])
        items=fixtures[meta['INDEXES']]
        items[-1]=items[-1].replace('bot_monitor_deliveries_created_at_idx','preexisting')
        self.assertEqual(view()['index'],'review')
        items.pop()
        self.assertEqual(view()['index'],'missing')
        fixtures[meta['USER']]=['0\t0\t1']
        self.assertEqual(view()['account'],'missing')
        self.assertNotIn('leastPrivilege',view())

    def test_setup_protection(self):
        scope=meta.copy()
        src=(D/'db_setup.py').read_text().split("\ntry:\n    with open('/run/lock")[0]
        exec(compile(src,'setup-guards','exec'),scope)
        checks=[]
        def gate():
            checks.append(True)
            if len(checks)<3:raise InterruptedError()
            return True
        with patch.object(time,'sleep'):
            self.assertTrue(scope['capacity'](gate))
            self.assertEqual(scope['waits'],2)
            scope['waits']=18
            with self.assertRaises(InterruptedError):
                scope['capacity'](lambda: (_ for _ in ()).throw(InterruptedError()))

    def test_confirmed_grant_reuse(self):
        fn=activate['register']
        state=dict(state='configured',issuedAt=100,expiresAt=300)
        reads=[]
        with patch.dict(fn.__globals__,{'remote':lambda call,kit:state,
             'owner':lambda op,at:reads.append((op,at)) or {},
             'probe':lambda entry:None,'save':lambda *args:None}):
            self.assertEqual(fn(None,None,'start'),({},None))
            self.assertEqual(reads,[('read',100)])
            state['state']='revoked'
            with self.assertRaises(ValueError):fn(None,None,'start')

    def test_acl_requires_exact_readers(self):
        s=SimpleNamespace(st_mode=stat.S_IFREG|0o440,st_uid=0,st_nlink=1)
        nobody=0xffffffff
        def acl(entries):
            return struct.pack('<I',2)+b''.join(struct.pack('<HHI',*entry) for entry in entries)
        valid=[(1,4,nobody),(2,4,901),(4,0,nobody),(16,4,nobody),(32,0,nobody)]
        self.assertTrue(allowed(901,s,True,acl(valid)))
        self.assertFalse(allowed(901,s,False,acl(valid)))
        self.assertFalse(allowed(902,s,True,acl(valid)))
        self.assertFalse(allowed(901,s,True,b''))
        for entries in (valid[:2]+[(2,4,902)]+valid[2:],valid[:2]+[(4,4,nobody)]+valid[3:],
                        valid[:-1]+[(32,4,nobody)],valid[:1]+[(2,6,901)]+valid[2:]):
            self.assertFalse(allowed(901,s,True,acl(entries)))
        for field,value in [('st_mode',stat.S_IFREG|0o444),('st_uid',901),('st_nlink',2),
                            ('st_mode',stat.S_IFLNK|0o440)]:
            with patch.object(s,field,value):
                self.assertFalse(allowed(901,s,True,acl(valid)))

    def test_compat_scope(self):
        old,new,probe,others=repair['checked']()
        self.assertEqual(old.split(b'function credentials()')[1],new.split(b'function credentials()')[1])
        self.assertNotIn(repair['MAIN'],others)
        self.assertIn('/usr/lib/systemd/system/viteai-e049.service',others)
        args=shlex.split(repair['public_test'](probe))
        self.assertEqual([k for k in args if k.startswith('LoadCredential=')],['LoadCredential=probe:/etc/debian_version'])
        self.assertIn('PrivateNetwork=true',args)
        self.assertIn('InaccessiblePaths=/etc/viteai-e049 /var/lib/viteai-e049',args)
        sp.run(['node','--input-type=module','--check'],check=True,input=args[-1].encode())
        check=repair['install_check'](setup['payload']()[1])
        for digest in (repair['ORIGINAL'],repair['PATCHED']):self.assertIn(digest,check)
        with self.assertRaises(ValueError):repair['install_check']('unknown')
        compile(repair['CHANGE'].replace('@UNDO@','True'),'restore','exec')

    def test_pressure_retry_only_while_disabled(self):
        fn=activate['enable']
        active=b'confirmed=yes\nUnitFileState=enabled\nActiveState=active\n'
        paused=b'confirmed=no\nUnitFileState=disabled\nActiveState=inactive\n'
        entry=dict(grant=dict(approval=dict(issuedAt=100)))
        failure=sp.CalledProcessError(1,'enable')
        with patch.object(time,'sleep'),patch.dict(fn.__globals__,{'save':Mock()}):
            call=Mock(side_effect=[b'',failure,paused,b'',0,active])
            fn(call,entry)
            self.assertEqual(call.call_count,6)
            call=Mock(side_effect=[b'',failure,active])
            with self.assertRaises(ValueError):fn(call,entry)
            self.assertEqual(call.call_count,3)
            call=Mock(side_effect=[b'',sp.CalledProcessError(78,'enable')])
            with self.assertRaises(sp.CalledProcessError):fn(call,entry)
            self.assertEqual(call.call_count,2)

    def test_pairing_needs_two_receipts(self):
        fn=activate['observe']
        active=b'ActiveState=active\nUnitFileState=enabled\nActiveState=inactive\nconfirmed=yes\n'
        self.assertFalse(activate['active'](active.replace(b'=active',b'=inactive',1)+b'ActiveState=active\n'))
        def receipt(n,end,code='stored',halt=False):
            row=dict(status=code,halt=halt,slot=end,sequence=n,windowEnd=end,failures=0)
            return active+json.dumps(row).encode()+b'\n'
        def window(end,current=True):
            return dict(state='configured',issuedAt=10,window=dict(end=end,received=end+47000,
                        current=current,sent=0,failed=0,unknown=0))
        first=receipt(1,600000)
        source=Mock(side_effect=[sp.CalledProcessError(75,'busy'),receipt(0,0,'ready'),
            first+b'lastDeferred=pressure\n',receipt(1,600000,'network'),first,first,first,first,
            receipt(2,600000),receipt(2,900000,'duplicate')])
        remote=Mock(side_effect=[window(600000,False),window(300000),window(600000),window(900000)])
        matches=[]
        def save(folder,prefix,data):
            if prefix=='matched':matches.append([r['sequence'] for r in data['windows']])
        with patch.object(time,'sleep'),patch.dict(fn.__globals__,dict(remote=remote,save=save)):
            fn(source,None,None)
            self.assertEqual(matches,[[1],[1,2]])
            self.assertEqual(remote.call_count,4)
            with self.assertRaises(ValueError):
                fn(Mock(return_value=receipt(2,900000,'credentials',True)),None,None)
            self.assertEqual(remote.call_count,4)

    def test_offline_handoff_is_scoped_and_redacted(self):
        project=response['project']
        auth=dict(scope='vite-ai/production',resource='wecom-bot-notify',issuedAt=123,
                  expiresAt=123+30*86400000,planReadback=True,private='must-not-be-exported')
        timer=dict(issuedAt=123,enabled=True)
        compat=dict(original=response['ORIGINAL'],installed=response['PATCHED'],restore=False)
        window=dict(end=600000,received=647000,sent=0,failed=0,unknown=0,current=True)
        pair=dict(scope=auth['scope'],metric='bot_delivery',windows=[dict(sequence=1,**window)])
        bot=dict(state='configured',issuedAt=123,expiresAt=auth['expiresAt'],generation=1,window=window,
                 used=1,remaining=319,extra='must-not-be-exported')
        reg=dict(release=review['RELEASE'],observedAt=650000,bot=bot)
        def make():return project(auth,timer,compat,pair,[reg])
        self.assertNotIn('must-not-be-exported',json.dumps(make()))
        self.assertEqual(make()['matchedWindows'][0]['samples'],0)
        self.assertEqual(make()['productionHealth'],'unknown')
        for obj,changes in [(auth,dict(scope='vite-ai/test')),(pair,dict(metric='other')),
                            (timer,dict(issuedAt=124)),(compat,dict(restore=True)),
                            (bot,dict(state='revoked')),(bot,dict(window=dict(window,received=647001))),
                            (pair,dict(windows=pair['windows']*2)),(reg,dict(release='other'))]:
            with patch.dict(obj,changes),self.assertRaises(ValueError):make()

    def test_verified_peer(self):
        result=review['verify']()
        self.assertEqual(result['matchingKitFiles'],11)
        self.assertFalse(result['grantIssued'])
        self.assertEqual(result['signatures'],2)
        self.assertGreater(len(setup['payload']()[0]),1000)
        self.assertTrue(activate['verified']())
        compile(activate['BOOT'],'platform','exec')
        compile(activate['DELIVER'],'handoff','exec')

    def test_only_confirmed_plan(self):
        token='c'*64
        entry=dict(token=token,grant=dict(approval=dict(collectorDigest=review['sha'](token.encode()),
                                      expiresAt=int(time.time()*1000)+900000,planRevision='d'*64)))
        response=dict(format=1,project_key='vite-ai',environment='production',base_sha256=None,revision='1.0.0',
                      state='active',reason=None,manifest_sha256=review['MANIFEST'],plan_revision='d'*64)
        with patch('http.client.HTTPSConnection') as http:
            res=http.return_value.getresponse.return_value
            res.status=200
            res.read.return_value=json.dumps(response).encode()
            activate['probe'](entry)
            res.read.return_value=json.dumps(dict(response,environment='test')).encode()
            with self.assertRaises(ValueError):activate['probe'](entry)
            res.status=401
            activate['probe'](entry,True)
            with self.assertRaises(ValueError):activate['probe'](entry)


if __name__=='__main__':unittest.main()
