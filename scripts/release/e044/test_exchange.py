"""Regression cases for owner review. No sibling project, keys, network or running B required."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import exchange as x
import sender_setup
import test_observe as sample


class Exchange(unittest.TestCase):
    def setUp(self):
        self.info = dict(plan='a'*64,manifest=x.obs.KNOWN['1.1.0'])
        self.plan = dict(base=self.info['manifest'],target=x.obs.KNOWN['1.2.0'],proposedPlan='b'*64,
                         requestDigest='c'*64,expiresAt=1800000000000)
        resources = ['approval-notice','moment-execution','wechat-execution']
        manifest = dict(owner='product-maintainers',resources=[dict(key=k) for k in resources],
                        definitions=[dict(id=k) for k in x.COUNTS])
        self.draft = dict(id='d'*32,proposal=dict(manifest_json=json.dumps(manifest)))
        self.review = dict(action='change',businessId='vite-ai',environment='test',installationId='vite-ai-test-e034',
            basePlan=self.info['plan'],baseSha256=self.info['manifest'],manifestSha256=self.plan['target'],
            revision='1.2.0',planRevision=self.plan['proposedPlan'],requestId=self.draft['id'],
            requestDigest=self.plan['requestDigest'],expiresAt=self.plan['expiresAt'],reviewId='e'*64,
            rotateBothKeys=True,requiresBriefStop=True,activated=False,series=4,dailyPoints=1968,remainingPoints=32,
            todayUsed=1996,todayRemaining=4,definitions=manifest['definitions'],conditions=manifest['resources'],
            owner=manifest['owner'],resources=resources)

    def test_reject_wrong_scope_plan_activation_or_remaining_budget(self):
        x.review_match(self.info,self.plan,self.draft,self.review)
        for patch in [dict(environment='production'),dict(businessId='other'),dict(installationId='old'),
                      dict(planRevision='d'*64),dict(basePlan='e'*64),dict(requestDigest='f'*64),
                      dict(reviewId='untrusted text'),dict(expiresAt=1),dict(activated=0),
                      dict(todayRemaining=3,todayUsed=1997),dict(todayRemaining=32),dict(conditions=[]),
                      dict(series=3),dict(rotateBothKeys=False),dict(definitions=[]),dict(resources=[])]:
            with self.subTest(patch=patch):
                self.assertRaises(ValueError,x.review_match,self.info,self.plan,self.draft,dict(self.review,**patch))

    def test_install_only_matching_test_collector_and_preserve_existing_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            home=root/'owner'
            source=root/'vite-ai-site/monitoring'
            home.mkdir(mode=0o700)
            (source/'.local').mkdir(mode=0o700,parents=True)
            target=source/'.local/e035-test/collector-token'
            token=b'4'*64
            meta=dict(planRevision=self.plan['proposedPlan'],manifestSha256=self.plan['target'],
                      issuedAt=sample.NOW,expiresAt=sample.NOW+86400000)
            grant=dict(test='configured',revision='1.2.0',**meta)
            approval=dict(audience='mily-os/resource-test/v1',businessId='vite-ai',environment='test',
                          installationId='vite-ai-test-e034',subject='operator',resources=self.review['resources'],
                          collectorDigest=x.hashlib.sha256(token).hexdigest(),**meta)
            draft=dict(self.draft,environment='test',project_key='vite-ai',installation_id='vite-ai-test-e034')
            (home/'receipt.json').write_text(json.dumps(dict(approval=approval)))
            (home/'decision.json').write_text(json.dumps(dict(requestId=draft['id'])))
            (home/'collector-token').write_bytes(token)
            for f in home.iterdir():
                f.chmod(0o600)
            with patch.object(sender_setup.subprocess,'run') as git:
                for key, value in [('id','different'),('environment','production'),('project_key','other')]:
                    self.assertRaises(ValueError,sender_setup.install,source,home,grant,dict(draft,**{key:value}))
                self.assertRaises(ValueError,sender_setup.install,source,home,dict(grant,revision='1.1.0'),draft)
                git.assert_not_called()
                self.assertFalse(target.exists())
                sender_setup.install(source,home,grant,draft)
                self.assertEqual(target.read_bytes(),token)
                self.assertEqual(target.stat().st_mode&0o777,0o600)
                self.assertEqual(target.parent.stat().st_mode&0o777,0o700)
                self.assertEqual({f.name for f in target.parent.iterdir()},{'collector-token','lock'})
                inode=target.stat().st_ino
                sender_setup.install(source,home,grant,draft)
                self.assertEqual(target.stat().st_ino,inode)
                target.write_bytes(b'5'*64)
                self.assertRaises(SystemExit,sender_setup.install,source,home,grant,draft)
                self.assertEqual(target.read_bytes(),b'5'*64)

    def test_pending_or_busy_test_stream_and_symlink_are_never_replaced(self):
        with tempfile.TemporaryDirectory() as tmp:
            parent=Path(tmp).resolve()
            folder=parent/'e035-test'
            folder.mkdir(mode=0o700)
            queue=folder/'state.json'
            queue.write_text('{"pending":"queued"}')
            queue.chmod(0o600)
            token=b'6'*64
            self.assertRaises(SystemExit,sender_setup.persist,folder,token)
            self.assertFalse((folder/'collector-token').exists())
            self.assertEqual(queue.read_text(),'{"pending":"queued"}')
            with (folder/'lock').open('r+b') as lock:
                sender_setup.fcntl.flock(lock,sender_setup.fcntl.LOCK_EX)
                self.assertRaises(BlockingIOError,sender_setup.persist,folder,token)
            (folder/'collector-token').symlink_to(queue)
            self.assertRaises(ValueError,sender_setup.persist,folder,token)

    def test_different_baseline_stops_before_prepare(self):
        with tempfile.TemporaryDirectory() as tmp:
            parent=Path(tmp).resolve()
            receipt=parent/'active.json'
            peer=Mock()
            for patch in [dict(environment='production'),dict(revision='1.2.0'),dict(plan_revision='9'*64),
                          dict(format=True),dict(receipt='private'),dict(state='disabled')]:
                receipt.write_text(json.dumps(dict(x.baseline(self.info),**patch)))
                receipt.chmod(0o600)
                self.assertRaises(ValueError,x.stage,self.info,parent/'round',receipt,peer)
            peer.assert_not_called()
            self.assertFalse((parent/'round').exists())

    def test_offline_confirmation_rejects_wrong_plan_or_write(self):
        result=dict(state='active',receipt='matched',reported=False,
                    plan_revision=self.plan['proposedPlan'],authenticity='not_checked')
        x.confirm('round','receipt',Mock(return_value=result),self.plan)
        for patch in [dict(plan_revision='f'*64),dict(reported=True),dict(state='expired')]:
            self.assertRaises(ValueError,x.confirm,'round','receipt',Mock(return_value=dict(result,**patch)),self.plan)

    def test_resume_matches_only_live_issue_not_newer_pending_and_never_echoes_locator(self):
        now=sample.NOW
        grant=dict(test='configured',revision='1.1.0',planRevision=self.info['plan'],
                   manifestSha256=self.info['manifest'],issuedAt=now-300000,expiresAt=now+600000,series=0)
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp).resolve()
            field=Mock()
            field.owner_home.return_value=home
            def save(name, **changes):
                d=home/(name*32)
                d.mkdir(mode=0o700)
                data=dict(audience='mily-os/resource-test/v1',businessId='vite-ai',environment='test',
                          installationId='vite-ai-test-e034',subject='operator',**grant)
                data.update(changes)
                path=d/'receipt.json'
                path.write_text(json.dumps(dict(approval=data)))
                path.chmod(0o600)
            save('1')
            save('2',issuedAt=now-500,expiresAt=now+899500)
            save('3',environment='production')
            save('4',planRevision='0'*64)
            save('5',installationId='other')
            self.assertEqual(x.match_receipt(home,grant,self.info['plan'],now),'1'*32)
            def probe(info,locator):
                print(json.dumps(dict(active=x.baseline(info),receipt=locator,reported=False,authenticatedPlan=True)))
            field.probe.side_effect=probe
            with patch.object(x.time,'time_ns',return_value=now*1000000),patch.object(x.obs,'ROOT',home),\
                    patch('sys.stdout',new_callable=x.StringIO) as output,patch('sys.stderr',new_callable=x.StringIO) as errors:
                path=x.resume_receipt(field,self.info,grant,self.info['plan'])
                self.assertEqual(json.loads(path.read_bytes()),x.baseline(self.info))
                field.probe.assert_called_once_with(self.info,'1'*32)
                field.probe.side_effect=ValueError('do not export')
                with self.assertRaises(SystemExit):
                    x.resume_receipt(field,self.info,grant,self.info['plan'])
                self.assertEqual(field.probe.call_count,2)
                self.assertNotIn('1'*32, output.getvalue()+errors.getvalue()+path.read_text())
                save('6')
                with self.assertRaises(SystemExit):
                    x.resume_receipt(field,self.info,grant,self.info['plan'])
                self.assertEqual(field.probe.call_count,2)
            with self.assertRaises(SystemExit):
                x.match_receipt(home,dict(grant,issuedAt=now-100),self.info['plan'],now)
            for change in [dict(test='disabled'),dict(expiresAt=now),dict(issuedAt=now+1),
                           dict(manifestSha256='0'*64),dict(planRevision='f'*64)]:
                self.assertRaises(ValueError,x.match_receipt,home,dict(grant,**change),self.info['plan'],now)

    def test_status_must_be_active_and_verified_before_matching(self):
        with patch.object(x.obs,'RELEASE',x.obs.DIAGNOSIS_RELEASE),patch.object(x.obs,'BUILT','2026-12-19T12:57:06.794Z'),\
                patch.object(x.obs,'fetch') as fetch,patch.object(x.obs,'command'),patch.object(x.obs,'save'),\
                patch.object(x.time,'time_ns',return_value=sample.NOW*1000000),patch('sys.stdout',new_callable=x.StringIO):
            case=sample.Observe()
            case.full=sample.operating(1440)
            case.setUp()
            fetch.return_value=sample.encode(case.lines)
            self.assertRaises(SystemExit,x.live_grant)
            case.testgrant.update(testRoute=True,resources=dict(test='configured',revision='1.1.0',
                manifestSha256=self.info['manifest'],planRevision=self.info['plan'],series=0,
                issuedAt=sample.NOW-60000,expiresAt=sample.NOW+60000))
            fetch.return_value=sample.encode(case.lines)
            self.assertEqual(x.live_grant(),case.testgrant['resources'])
            case.lines[2]['pageDigestVerified']=False
            fetch.return_value=sample.encode(case.lines)
            self.assertRaises(ValueError,x.live_grant)


if __name__=='__main__':
    unittest.main()
