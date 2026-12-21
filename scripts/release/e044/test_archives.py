"""Synthetic E031 backups and E042 service snapshots. Never connects to a VPS."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import archives
import archive_probe as probe
import continuous
import observe as obs
import test_observe as sample
sys.path.insert(0,str(HERE.parent/"e031"))
import test_rotation as rotation


class ArchiveReview(unittest.TestCase):
    def setUp(self):
        self.fixture = rotation.Retention()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()
        self.fixture.file.chmod(0o600)
        mask = os.umask(0o077)
        try:
            self.fixture.rotate()
        finally:
            os.umask(mask)

    def read(self):
        return probe.archives(self.fixture.file, self.fixture.folder)

    def test_scope_digest_file_set_and_limits(self):
        folder = self.fixture.folder
        path = next(folder.glob("host-*.json.gz"))
        original = gzip.decompress(path.read_bytes())
        path.rename(folder/".pending")
        self.assertRaises(ValueError,self.read)
        (folder/".pending").unlink()
        path.symlink_to(next(folder.glob("application-*.json.gz")))
        self.assertRaises(ValueError,self.read)
        path.unlink()
        for change in ("scope","digest","size","hash","duplicate"):
            data = json.loads(original)
            if change=="scope":
                data["scope"]="vite-ai/test"
            if change=="digest":
                data["rows"][0][-2]="0"*64
            if change=="duplicate":
                data["rows"][0]=data["rows"][1]
            raw = b" "*4*probe.MIB if change=="size" else json.dumps(data).encode()
            name = path if change=="hash" else folder/("host-"+hashlib.sha256(raw).hexdigest()+".json.gz")
            name.write_bytes(gzip.compress(raw))
            name.chmod(0o600)
            self.assertRaises(ValueError,self.read)
            name.unlink()

    def test_two_batches_and_independent_floor(self):
        f = self.fixture
        f.add(3601,4320)
        mask = os.umask(0o077)
        try:
            f.rotate()
        finally:
            os.umask(mask)
        for c in self.read().values():
            self.assertEqual((c["files"], c["verifiedRows"], c["matchesFloor"]),(2,1440,True))
        with f.db:
            f.db.execute("UPDATE e031_floor SET last_sequence=720 WHERE channel='host'")
        result = self.read()
        self.assertFalse(result["host"]["matchesFloor"])
        self.assertTrue(result["application"]["matchesFloor"])
        self.assertNotIn("stream",str(result))

    def test_journal_and_snapshot_remain_separate(self):
        def row(scope, archived):
            msg = dict(scope=scope,guards=True,rotated=dict(host=dict(retired=720,archived=archived)))
            return json.dumps(dict(MESSAGE=json.dumps(msg),__REALTIME_TIMESTAMP=str(sample.NOW*1000)))
        logs = probe.journal([row("vite-ai/test",True),row(probe.SCOPE,False)])
        self.assertEqual((logs["records"], logs["summaries"], logs["archived"], logs["discarded"]),(2,1,0,1))
        with patch.object(obs,'RELEASE',obs.DIAGNOSIS_RELEASE),patch.object(obs,'BUILT','2026-12-19T12:57:06.794Z'):
            case = sample.Observe()
            case.full = sample.operating(1440)
            case.setUp()
            case.snapshot["rotations"]=dict(state="not_observed",eventsSeen=0,last=[],withoutArchive=0)
            channels = self.read()
            for c in channels.values():
                c.update(latestFileMs=sample.NOW-8000, secret="do-not-print")
            case.lines.insert(-1,dict(channels=channels,journal=probe.journal([])))
            result=archives.assess(sample.encode(case.lines),sample.NOW)
            self.assertEqual(result["currentRun"],{})
            self.assertFalse(result["restoreVerified"])
            self.assertTrue(result["supplementalOnly"])
            self.assertNotIn("do-not-print",str(result))
            saved=archives.evidence(result)
            self.assertEqual(saved["filesBeforeVisibleLog"],[])
            result["journal"]=logs
            self.assertEqual(archives.evidence(result)["filesBeforeVisibleLog"],["host","application"])
            for adjustment in [dict(scope="vite-ai/test"),dict(supplementalOnly=False),dict(restoreVerified=True),
                          dict(release="e038"),dict(serviceStartedAtMs=sample.NOW+1)]:
                self.assertRaises(ValueError,archives.evidence,dict(result,**adjustment))
            case.store["archiveFiles"]=3
            self.assertRaises(ValueError,archives.assess,sample.encode(case.lines),sample.NOW)

    def test_dual_observation_reports_only_current_scope_and_never_asserts_authenticated(self):
        with patch.object(obs,'RELEASE',obs.RECEIVER_RELEASE):
            case=sample.Observe()
            case.full=sample.operating(1440)
            case.setUp()
            now=sample.NOW
            channels=self.read()
            for c in channels.values():
                c.update(latestFileMs=now-8000)
            case.lines.insert(-1,dict(channels=channels,journal=probe.journal([])))
            pilot=dict(production='absent')
            case.lines.insert(4,dict(pilot=pilot,authenticatedProductionPlan='not_checked'))
            def read():
                return archives.assess_pair(sample.encode(case.lines),now)
            first,arch=read()
            self.assertEqual(arch['release'],obs.RECEIVER_RELEASE)
            self.assertIs(first['productionV2'],False)
            pilot.update(production='configured',revision='1.0.0',used=288,remaining=32,
                         generation=1,issuedAt=now-6000,committedAt=now-5000,expiresAt=now+5000,
                         lastReceivedMs=now-3000,planRevision='must-not-leak')
            second,_=read()
            self.assertIsNone(second['productionV2'])
            self.assertEqual(second['pilot']['authenticatedPlan'],'not_checked')
            self.assertNotIn('must-not-leak',str(second))
            pilot.update(remaining=33)
            self.assertRaises(ValueError,read)
            case.lines.pop(4)
            self.assertRaises(ValueError,read)

    def test_arrival_notes_use_latest_inclusive_end(self):
        report=dict(observedAt=1797774175406,operating=dict(arrivalGaps=dict(resolution="committed_arrivals",
                    host=dict(endMs=1797736016336,durationMs=180150),
                    application=dict(endMs=1797736016973,durationMs=180029))))
        notes = continuous.arrival_notes(report)
        self.assertIn("180.150",notes[0])
        self.assertIn("180.029",notes[1])
        self.assertIn("12-21 11:06:57",notes[2])
        report["operating"]["arrivalGaps"]["resolution"]="partial"
        self.assertEqual(continuous.arrival_notes(report),[])


if __name__ == "__main__":
    unittest.main()
