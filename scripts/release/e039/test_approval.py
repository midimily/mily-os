"""Bounded E038 historical receipts. Fixtures never invoke ssh."""
from contextlib import redirect_stdout, redirect_stderr
from io import StringIO
from pathlib import Path
import hashlib
import json
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import approval
import notice
from test_observe import frame, encode, NOW, RUN


class Receipt(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name).resolve()/"receiver.sqlite"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.path.chmod(0o600)
        self.db.executescript("""
            CREATE TABLE installations(id TEXT PRIMARY KEY,business TEXT,environment TEXT,enabled INTEGER);
            CREATE TABLE application_plans(installation TEXT PRIMARY KEY,body TEXT);
            CREATE TABLE application_samples(installation TEXT,stream TEXT,sequence INTEGER,observed INTEGER,
                       received INTEGER,digest TEXT,body TEXT,PRIMARY KEY(installation,stream,sequence));""")
        self.db.execute("INSERT INTO installations VALUES(?,'vite-ai','production',1)",(notice.INSTALL,))
        self.db.execute("INSERT INTO application_plans VALUES(?,?)",(notice.INSTALL,json.dumps(notice.PLAN)))
        self.packet = json.loads((approval.observe.ROOT/'docs/integration/wire/application.json').read_text())
        self.packet.update(sequence=17,observed_at=NOW-3000)
        task=self.packet["values"]["task"]
        task.update(observed_at=NOW-5000,last_heartbeat_at=NOW-12000)
        self.a=dict(format=1,installation=notice.INSTALL,receiptMs=NOW-1000,applicationSequence=17,task=task,
                    taskStatus="ok",temporaryFlag="off")
        self.store()

    def store(self):
        p=self.packet
        raw=json.dumps(p)
        self.db.execute("INSERT OR REPLACE INTO application_samples VALUES(?,?,?,?,?,?,?)",
            (notice.INSTALL,p["stream_id"],17,NOW-3000,NOW-2000,hashlib.sha256(raw.encode()).hexdigest(),raw))
        self.db.commit()

    def read(self):
        return notice.project(self.path,17)

    def frames(self,b):
        return [frame(5000),dict(https=200,identityReady=True,releaseId=notice.RELEASE,service=dict(InvocationID=RUN)),
            dict(activeRelease=notice.RELEASE,builtAt=approval.observe.BUILT,pageDigestVerified=True),
            dict(production=dict(scope="vite-ai/production")),{},dict(retention=dict(scope="vite-ai/production")),b,frame(0)]

    def test_projection_is_independent_and_read_only(self):
        before=self.path.read_bytes()
        b=approval.extract(encode(self.frames(self.read())),17,NOW)
        self.assertEqual(self.path.read_bytes(),before)
        self.assertNotIn(self.packet["stream_id"],json.dumps(b))
        self.assertEqual(approval.compare(self.a,b),"ok")
        self.a["task"]["backlog"]=11
        self.assertRaises(ValueError,approval.compare,self.a,b)
        self.store()
        self.assertEqual(approval.compare(self.a,self.read()),"delayed")

    def test_missing_or_multiple_streams_are_not_fallback_to_latest(self):
        self.assertRaisesRegex(ValueError,"not_found",notice.project,self.path,18)
        self.packet["stream_id"]="a"*32
        self.store()
        self.assertRaisesRegex(ValueError,"ambiguous",self.read)
        for reason in ["not_found","ambiguous","invalid_evidence"]:
            self.assertRaises(approval.EvidenceError,approval.extract,encode(self.frames({"error":reason})),17,NOW)

    def test_scope_enabled_plan_and_digest(self):
        for sql in ["UPDATE installations SET environment='test'","UPDATE installations SET business='other'",
                    "UPDATE installations SET enabled=0","UPDATE application_plans SET body='{}'",
                    "UPDATE application_samples SET digest='bad'","UPDATE application_samples SET received=received+180000"]:
            self.db.execute(sql)
            self.db.commit()
            self.assertRaises(ValueError,self.read)
            self.db.execute("UPDATE installations SET business='vite-ai',environment='production',enabled=1")
            self.db.execute("UPDATE application_plans SET body=?",(json.dumps(notice.PLAN),))
            self.store()

    def test_untrusted_a_and_unknown_task_fields(self):
        for extra in [dict(applicationSequence=True),dict(temporaryFlag="on"),dict(receiptMs=NOW+180000),
                      dict(extra="private"),dict(installation="other")]:
            self.assertRaises(ValueError,approval.from_a,{**self.a,**extra})
        for extra in [dict(last_success_at=NOW-6000),dict(backlog=False),dict(last_heartbeat_at=NOW-65000),
                      dict(oldest_pending_age_seconds=1),dict(task_key="other"),dict(private="not-for-export")]:
            self.assertRaises(ValueError,notice.task,{**self.a["task"],**extra})
        self.assertRaises(ValueError,notice.parse,'{"format":1,"format":1}')
        self.assertRaises(ValueError,notice.parse,' '*4097)
        for text in ["0","-1","1; exit","01","9007199254740992"]:
            self.assertRaises(ValueError,notice.sequence,text)

    def test_ssh_protocol_is_fixed_no_remote_a_report(self):
        class MockField:
            @staticmethod
            def remote(action,info):
                if action!="status":
                    raise AssertionError("status only")
                return "set -euo pipefail\nexec /usr/bin/python3 -I -B ./upgrade.py status\n"
        with patch.object(approval.observe,"verified_operator",return_value=(MockField,{})):
            cmd=approval.command(17)
            self.assertIn("runuser -u mily-platform",cmd)
            self.assertIn("?mode=ro",cmd)
            self.assertNotIn("receiptMs",cmd)
            self.assertNotIn(str(NOW-12000),cmd)
            self.assertRaises(ValueError,approval.command,"17; exit")

    def test_terminal_paste_compares_locally_and_saves_only_pair(self):
        a=json.dumps(self.a)
        out,err=StringIO(),StringIO()
        with patch.object(approval.observe,"ROOT",self.path.parent), \
             patch.object(approval,"command",return_value="read 17") as command, \
             patch.object(approval.subprocess,"check_output",return_value=encode(self.frames(self.read()))) as ssh, \
             patch.object(approval.time,"time_ns",return_value=NOW*1000000), \
             patch.object(approval.sys,"stdin") as stdin,redirect_stdout(out),redirect_stderr(err):
            stdin.buffer.readline.return_value=(a+"\n").encode()
            approval.main([])
        command.assert_called_once_with(17)
        self.assertEqual(ssh.call_args.kwargs["input"],b"")
        self.assertNotIn(str(NOW-12000),str(ssh.call_args))
        self.assertIn("queue=ok",err.getvalue())
        self.assertEqual(json.loads(out.getvalue()),self.read())
        folder=self.path.parent/".local/e039/approval"/("17-"+str(NOW*1000000))
        self.assertEqual(sorted(x.name for x in folder.iterdir()),["A.json","B.json"])
        self.assertEqual(json.loads((folder/"B.json").read_text()),self.read())
        self.assertEqual(json.loads((folder/"A.json").read_text()),self.a)
        self.assertEqual((folder/"B.json").stat().st_mode & 0o077,0)

    def test_same_active_e038_and_timing_required(self):
        for i,change in [(2,dict(activeRelease="other")),(2,dict(pageDigestVerified=False)),(1,dict(https=503)),
                         (6,dict(applicationSequence=18)),(6,dict(raw="private")),(7,dict(mono=12))]:
            frames=self.frames(self.read())
            frames[i].update(change)
            self.assertRaises(ValueError,approval.extract,encode(frames),17,NOW)
        frames=self.frames(self.read())
        frames[7]["marker"]["InvocationID"]="b"*32
        self.assertRaises(ValueError,approval.extract,encode(frames),17,NOW)


if __name__=="__main__":
    unittest.main()
