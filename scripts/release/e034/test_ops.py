"""Faults at the management boundary. No host systemd, SSH or real instance."""
import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import Mock


class Operations(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[3]
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name)
        for src,name in [('e034','upgrade.py'),('e030b','core.py')]:
            shutil.copyfile(root/'deploy'/src/'upgrade.py', folder/name)
        spec = importlib.util.spec_from_file_location('upgrade', folder/'upgrade.py')
        self.u = u = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(u)
        self.old = Mock()
        self.old.show.return_value = {'ActiveState':'inactive'}
        u.emit = Mock()
        u.core.worker = Mock()
        u.core.verify_unit = Mock(side_effect=['active','inactive'])
        self.original_selection = u.selection
        u.selection = Mock(return_value=u.PREVIOUS)
        u.select = Mock()
        u.platform = Mock()
        u.check_test = Mock()
        u.retention = Mock()
        u.worker = Mock(return_value={'test':'absent'})

    def test_retention_missing_refuses_before_stop(self):
        self.u.retention.side_effect = RuntimeError('rotation not ready')
        with self.assertRaisesRegex(RuntimeError,'rotation not ready'):
            self.u.change(self.old,'apply')
        self.old.run.assert_not_called()
        self.u.worker.assert_not_called()

    def test_backup_refused_starts_previous(self):
        u = self.u
        u.worker.side_effect = [{'test':'absent'}, {'backupVerified':False,'changed':False}]
        with self.assertRaisesRegex(RuntimeError,'Backup incomplete'):
            u.change(self.old,'apply')
        u.select.assert_called_once_with(u.PREVIOUS)
        self.old.run.assert_called_with('systemctl','start',u.SERVICE)
        u.emit.assert_called_with(recovered=u.PREVIOUS.name,dataRestored=False)

    def test_bad_approval_refused_before_stop(self):
        u = self.u
        u.selection.return_value = u.HERE
        u.worker.side_effect = [{'test':'absent'},{'ok':False}]
        with self.assertRaisesRegex(RuntimeError,'Bad signed grant'):
            u.change(self.old,'authorize-test',b'bad')
        self.old.run.assert_not_called()
        u.select.assert_not_called()

    def test_review_does_not_stop_or_apply(self):
        u = self.u
        u.selection.return_value = u.HERE
        u.worker.return_value = {'activated':False}
        u.change(self.old,'review-test',b'draft')
        u.worker.assert_called_once_with(self.old,'review-test',payload=b'draft')
        self.old.run.assert_not_called()
        u.select.assert_not_called()

    def test_stale_change_denied_before_stop(self):
        u = self.u
        u.selection.return_value = u.HERE
        u.worker.side_effect = [{'test':'configured'},{'ok':False}]
        with self.assertRaisesRegex(RuntimeError,'Review expired'):
            u.change(self.old,'approve-test',b'stale')
        u.worker.assert_called_with(self.old,'validate-change',payload=b'stale')
        self.old.run.assert_not_called()
        u.select.assert_not_called()

    def test_upgrade_preserves_existing_grant_after_backup(self):
        u = self.u
        u.worker.side_effect = [{'test':'configured'}, {'backupVerified':True,'changed':False}]
        u.change(self.old,'apply')
        self.assertEqual([m.args[1] for m in u.worker.call_args_list],['status','backup'])
        u.check_test.assert_called_once_with(self.old,'configured')
        u.select.assert_called_once_with(u.HERE)
        self.old.run.assert_called_with('systemctl','start',u.SERVICE)

    def test_trends_are_read_only_and_do_not_call_backup(self):
        u=self.u
        u.selection.return_value=u.HERE
        self.old.output.return_value=''
        u.change(self.old,'trends')
        self.old.run.assert_not_called()
        u.worker.assert_called_once_with(self.old,'trends')
        u.select.assert_not_called()
        self.assertFalse(u.emit.call_args.kwargs['capacityValidated'])

    def test_rotation_and_restore_events_are_filtered(self):
        def row(msg):
            return json.dumps({'__REALTIME_TIMESTAMP':'1234000','MESSAGE':msg})
        record={'guards':True,'scope':'vite-ai/production','rotated':{'host':{'retired':720,'archived':False}}}
        self.old.output.return_value='\n'.join([row(json.dumps(record)),row(json.dumps({**record,'scope':'other'}))])
        events=self.u.journal_evidence(self.old)
        self.assertEqual(events['eventsSeen'],1)
        self.assertEqual(events['withoutArchive'],1)
        self.old.output.return_value=row('isolated_verified')+'\n'+row('private text')
        checked=self.u.journal_evidence(self.old,True)
        self.assertEqual(checked['last'],[{'at':1234,'result':'isolated_verified'}])
        self.old.output.side_effect=OSError('private text')
        self.assertEqual(self.u.journal_evidence(self.old),{'state':'unknown'})

    def test_day_evidence_requires_real_elapsed_time_and_complete_dual_traffic(self):
        path=Path(__file__).resolve().parents[3]/'deploy/e034/worker.py'
        spec=importlib.util.spec_from_file_location('worker',path)
        w=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)
        rows=[dict(at=i*60000,run='first',lastHost=i*60000,lastApplication=i*60000,
                   pressure=False,receiver=8,memory=512) for i in range(1441)]
        now=rows[-1]['at']
        self.assertEqual(w.continuity(rows[1:],now)['state'],'insufficient')
        self.assertEqual(w.continuity(rows,now)['state'],'observed')
        self.assertEqual(w.summarize(rows,now,60)['missingMinutes'],0)
        rows[-1].update(run='second',lastApplication=None)
        rows.pop(-4)
        self.assertEqual(w.summarize(rows,now,60)['longestGapMinutes'],1)
        self.assertEqual(w.continuity(rows,now)['reasons'],['sampling_gap','process_changed','lastApplication_gap'])

    def test_foreign_override_refused(self):
        u = self.u
        u.DROP = u.HERE/'expected.conf'
        u.DROP.write_text(u.mount(u.PREVIOUS))
        u.trusted = lambda path,*args:path
        self.assertEqual(self.original_selection(),u.PREVIOUS)
        (u.HERE/'unrelated.conf').write_text('[Service]\n')
        with self.assertRaisesRegex(RuntimeError,'Unexpected service overrides'):
            self.original_selection()


if __name__=='__main__':
    unittest.main()
