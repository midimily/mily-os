"""Operator compatibility checks against the pinned Mac v1.2 or v1.3 kit. No SSH or field data."""
from contextlib import redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import continuous as c
import test_continuous as t
import test_observe

NOW=t.NOW
PILOT=dict(applicationSequence=7,task=dict(observed_at=NOW-600000),receiptMs=NOW-581000)


def normal():
    return [dict(n=100,errors=0,p95ms=120) for _ in range(9)]


class SignedReview(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.peer=c.verified_peer()
        obs=test_observe.Observe()
        obs.full=test_observe.operating(1440)
        obs.setUp()
        cls.report=obs.read()
        if c.VERSION=="v1.3":
            c.observe.select_diagnosis_release()

    def test_e041_preserves_e038_pilot_and_rechecks_the_new_run(self):
        from copy import deepcopy
        self.assertEqual(self.peer.match.RELEASE,c.observe.PILOT_RELEASE)
        with self.assertRaises(ValueError):
            c.e041_issues(self.report,NOW,PILOT['receiptMs'])
        for mutate in (
            lambda r: None,
            lambda r: r.update(serviceMinutes=32),
            lambda r: r['operating']['window24h'].update(pressureSamples=1),
            lambda r: r['operating'].update(maxGapMs=95000),
            lambda r: r.update(gaps=['arrival_gap_application']),
            lambda r: r['rotations'].update(archiveFiles=0),
            lambda r: r['streams']['host'].update(ageSeconds=180),
            lambda r: r['rotations']['currentRun']['host'].update(archived=False),
        ):
            baseline=deepcopy(self.report)
            mutate(baseline)
            expected=self.peer.platform(baseline,NOW,PILOT['receiptMs'])
            actual=c.e041_issues(dict(baseline,release=c.observe.COST_RELEASE),NOW,PILOT['receiptMs'])
            self.assertEqual(actual,expected)
            current=c.observe.DIAGNOSIS_RELEASE
            self.assertEqual(c.e041_issues(dict(baseline,release=current),NOW,PILOT['receiptMs'],current),expected)
            with self.assertRaises(ValueError):
                c.e041_issues(dict(baseline,release=c.observe.COST_RELEASE),NOW,PILOT['receiptMs'],current)

    def entry(self,on,windows,stats):
        r=self.peer.report
        def line(age):
            msg=dict(monitor=r.VERSION,event="reported",ack=r.ACK,live=dict(state="pass"))
            if on:
                msg["taskStatus"]="ok"
            return json.dumps(dict(_SYSTEMD_UNIT=r.UNIT,_SYSTEMD_INVOCATION_ID="a"*32,
                                   __REALTIME_TIMESTAMP=str((NOW-age)*1000),MESSAGE=json.dumps(msg)))
        history=r.history("\n".join(line(i) for i in (121900,61900,1900)),"a"*32,NOW)
        b=dict(mode="live",trialSeconds=0,proof="off",ready="off",passed=True,task="on" if on else "off",
               success="off",summary="fresh" if on else "off",heartbeat="fresh" if on else "off",
               backlog=0 if on else None,oldestSeconds=0 if on else None)
        status=dict(service=dict(observedMs=NOW,uptimeMinutes=1445,restarts=0,memoryMiB=20,enabled=True,
                                 running=True,writerLock=True),
                    storage=dict(availableMiB=7050,pressure=None,inodeFreePercent=56.0,ioFullAvg10=[0.5]),
                    business=b,history=history,v17=dict(package="absent",mode="off",timerActive=False),
                    queues={k:dict(sequence=2000,queued=0,paused=0,failures=0,dropped=0)
                            for k in ("host","application")})
        data=dict(status=status,timerMs=NOW-425000 if on else None,product=dict(sinceMs=NOW-2500000,restarts=0),
                  traffic=dict(state="ok",windows=windows,anomalies=stats),
                  activity=dict(newPairs=3,taskPairs=3 if on else 0,pilotVisible=True,
                                lastThreeTask=on,lastThreeOrdinary=not on))
        if c.VERSION=="v1.3":
            ref=data['timerMs'] or PILOT['task']['observed_at']
            data['activity']['performance']=dict(observedMs=NOW,referenceMs=ref,
                currentApplicationSequence=2000,windowStartsMs=[i*60000 for i in (ref//60000-3,ref//60000,NOW//60000-3)],
                poolRead='attempted',pool={k:dict(timeouts=0,acquireFailures=0,saturated=0,unclassified=0,
                missingMinutes=0) for k in ('before','start','recent')})
        issues,impact,recent=self.peer.evaluate(data,PILOT)
        return dict(format=1,applicationSequence=7,issues=issues,impact=impact,recent=recent,**data)

    def decision(self,on,windows,**stats):
        entry=self.entry(on,windows,stats)
        b=dict(self.report,approvalSeries=t.evidence([t.row(i,off=not on) for i in range(3)]))
        blocked=self.peer.platform(b,NOW,PILOT["receiptMs"])
        return c.assess_a(self.peer,PILOT,entry,b,blocked,NOW)

    def test_comparable_with_both_streams_and_real_policy(self):
        self.assertEqual(self.decision(False,normal(),out_of_window=2)["state"],"operator_review")
        self.assertEqual(self.decision(True,normal())["state"],"advancing")
        self.assertEqual(self.decision(True,normal(),config_layout=1)["state"],"review_running")
        self.assertEqual(self.decision(False,normal(),unattributed_5xx=1)["state"],"hold")
        self.assertRaises(ValueError,self.decision,False,normal(),raw_request=1)

    def test_zero_requests_missing_windows_and_one_unknown_field(self):
        w=[None]*6+[dict(n=0,errors=0,p95ms=None)]*3
        d=self.decision(False,w,minutes_missing=6)
        self.assertEqual((d["state"],d["impact"]),("hold","insufficient"))
        self.assertEqual(d["minutes"]["recent"]["empty"],3)
        for key in ("p95ms","errors"):
            w=normal()
            w[4][key]=None
            self.assertEqual(self.decision(False,w)["state"],"hold")
            self.assertEqual(self.decision(True,w)["state"],"review_running")

    def test_increase_visible_even_when_latency_unknown_or_sample_small(self):
        w=normal()
        w[8]=dict(n=2,errors=1,p95ms=None)
        self.assertEqual(self.decision(True,w)["state"],"stop_and_review")
        w=normal()
        for minute in w[3:6]:
            minute["p95ms"]=140
        self.assertEqual(self.decision(True,w)["state"],"stop_and_review")

    def test_independent_pool_signals_are_not_an_activation(self):
        request=dict(before=normal()[:3],start=normal()[:3],recent=normal()[:3],anomalies={},
                     pool=dict(before=None,start=None,recent=dict(timeouts=1,acquireFailures=0,
                               saturated=1,unclassified=0,missingMinutes=1)))
        with redirect_stdout(StringIO()),patch.object(c.observe,"fetch") as b:
            stats=c.review_windows.independent(self.peer,request)
            self.assertEqual(stats["poolSignals"],["recent"])
            self.assertEqual(stats["poolIncomplete"],["before","start","recent"])
            self.assertNotIn("state",stats)
            self.assertFalse(stats["performanceProven"])
            self.assertEqual(stats["poolWait"],"unknown")
            self.assertRaises(ValueError,c.review_windows.independent,self.peer,dict(request,raw="forbidden"))
            request["pool"]["recent"]["saturated"]=2
            self.assertRaises(ValueError,c.review_windows.independent,self.peer,request)
            b.assert_not_called()

    def test_wrong_bootstrap_or_manifest_cannot_execute(self):
        for key in ("FIELD_SHA","SUMS_SHA"):
            with patch.object(c,key,"changed"),patch.object(c.subprocess,"run") as run:
                self.assertRaises(ValueError,c.verified_peer)
                run.assert_not_called()

    def test_joint_check_and_offline_pair_from_the_same_round(self):
        obs=test_observe.Observe()
        obs.full=test_observe.operating(1440)
        obs.setUp()
        obs.lines.insert(-1,t.evidence([t.row(0,off=True)]))
        packet=test_observe.encode(obs.lines)
        entry=self.entry(False,[None]*6+[dict(n=0,errors=0,p95ms=None)]*3,{"minutes_missing":6})
        def private(path,data):
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_text(json.dumps(data))
            path.chmod(0o600)
        task=dict(schema_version=1,task_key="approval-notice",observed_at=NOW-600000,
                  last_heartbeat_at=NOW-606000,last_success_at=None,backlog=0,oldest_pending_age_seconds=0)
        a=dict(PILOT,format=1,installation="vite-ai-production-a",task=task,temporaryFlag="off",taskStatus="ok")
        b=dict(format=1,releaseId=c.observe.PILOT_RELEASE,business="vite-ai",environment="production",
               applicationSequence=7,installation=a["installation"],task=task,taskError="ok",
               applicationObservedMs=NOW-583000,applicationReceivedMs=NOW-582000)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            local=root/".local/e039"
            work=root/"vite-ai-site"
            kit=work/"output/deploy"/c.KIT.name
            private(work/"monitoring/.local/approval/7/A.json",a)
            private(local/"approval/7-100/B.json",b)
            private(kit/"observations"/f"A-{NOW}.json",entry)
            out=StringIO()
            old=os.umask(0o077)
            self.addCleanup(os.umask,old)
            with patch.object(c,"WORK",work),patch.object(c,"KIT",kit),patch.object(c,"LOCAL",local), \
                 patch.object(c.observe,"ROOT",root),patch.object(c,"verified_peer",return_value=self.peer), \
                 patch.object(c,"now_ms",return_value=NOW),patch.object(c,"command",return_value="offline"), \
                 patch.object(c.observe,"fetch",return_value=packet) as fetch, \
                 patch.object(c,"collect_a",return_value=entry) as collect,redirect_stdout(out):
                self.assertEqual(c.main(["check","7"]),2)
                self.assertEqual(c.main(["review","7"]),2)
                fetch.assert_called_once_with("offline")
                collect.assert_called_once_with(self.peer,"assess",7)
            summaries=[json.loads(line) for line in out.getvalue().splitlines() if line.startswith("{")]
            self.assertEqual([d.pop("mode") for d in summaries],["check","review"])
            self.assertEqual(summaries[0],summaries[1])
            self.assertEqual(summaries[0]["issues"],["insufficient"])
            self.assertEqual(summaries[0]["observer"],c.VERSION)
            self.assertEqual(summaries[0]["release"],c.observe.RELEASE)
            self.assertEqual(summaries[0]["currentApplicationSequence"],2000)
            self.assertEqual(summaries[0]["bApplicationSequence"],2000)
            self.assertEqual(summaries[0]["pilotSequence"],7)
            self.assertTrue((local/("pairs-"+c.VERSION)).exists())
            self.assertNotIn("do-not-print",out.getvalue())

    if '--v13' in sys.argv:
        def test_same_capture_pool_signals(self):
            def decide(on,mutate):
                entry=self.entry(on,normal(),{})
                perf=entry['activity']['performance']
                mutate(perf)
                issues,impact,recent=self.peer.evaluate(entry,PILOT)
                entry.update(issues=issues,impact=impact,recent=recent)
                b=dict(self.report,release=c.observe.RELEASE,
                       approvalSeries=t.evidence([t.row(i,off=not on) for i in range(3)]))
                return c.assess_a(self.peer,PILOT,entry,b,[],NOW)
            for key in ('timeouts','acquireFailures','saturated'):
                def risk(p):
                    p['pool']['recent'].update(acquireFailures=1)
                    p['pool']['recent'][key]=1
                self.assertEqual(decide(False,risk)['state'],'hold')
                d=decide(True,risk)
                self.assertEqual(d['state'],'stop_and_review')
                self.assertEqual(d['pool']['pressure'],['recent'])
                self.assertFalse(d['performanceProven'])
            for key,issue in [('unclassified','pool_review'),('missingMinutes','pool_incomplete')]:
                d=decide(True,lambda p:p['pool']['before'].update({key:1}))
                self.assertEqual((d['state'],d['issues']),('review_running',[issue]))
            d=decide(False,lambda p:p['pool'].update(start=None))
            self.assertEqual(d['pool']['incomplete'],['start'])
            self.assertIsNone(d['pool']['windows']['start'])
            self.assertEqual(d['state'],'hold')
            for key,value in [('referenceMs',NOW),('observedMs',NOW-1),('currentApplicationSequence',7),
                              ('windowStartsMs',[0]*3),('poolRead','pressure'),('secret','redacted')]:
                with self.assertRaises(ValueError):
                    decide(True,lambda p:p.update({key:value}))


if __name__=="__main__":
    if sys.argv[1:]==['--v13']:
        c.select_v13()
        sys.argv.pop()
    unittest.main()
