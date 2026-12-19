"""Offline samples only. No SSH, assessment bundle or operator records required."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent))
import continuous as c
import review_windows as windows
import notice
import observe
import taskseries as series
import test_approval
import test_observe

NOW=test_observe.NOW
M=60000
STREAM="1"*32
PACKET=json.loads((observe.ROOT/"docs/integration/wire/application.json").read_text())


def row(i,*,observed=None,delay=1000,summary=None,beat=None,stream=STREAM,backlog=0,oldest=0,off=False):
    packet=deepcopy(PACKET)
    obs=NOW-3000-i*M if observed is None else observed
    packet.update(stream_id=stream,sequence=2000-i,observed_at=obs)
    v=packet["values"]
    t=obs-30000 if summary is None else summary
    v["task"].update(observed_at=t,last_heartbeat_at=t-2000 if beat is None else beat,
                     backlog=backlog,oldest_pending_age_seconds=oldest)
    if off:
        v.update(task=None,taskError="not_configured")
    raw=json.dumps(packet)
    return (packet["sequence"],stream,obs,obs+delay,hashlib.sha256(raw.encode()).hexdigest(),raw,json.dumps(notice.PLAN))


def evidence(rows):
    r=series.aggregate(rows,NOW,NOW-2*observe.DAY)
    c.validate_series(r,NOW)
    return r


def a_snapshot():
    tail=[dict(atMs=NOW-1900-i*M,event="reported",host="stored",application="stored",live="pass")
          for i in (2,1,0)]
    return dict(status=dict(queues={"application":dict(sequence=2000)},service=dict(observedMs=NOW+1000),
                            history=dict(detail=dict(tail=tail))),timerMs=NOW-4*M)


class TestContinuous(unittest.TestCase):
    def test_v13_same_capture_and_pool_risk_independent_of_sibling_checkout(self):
        data=a_snapshot()
        now=data['status']['service']['observedMs']
        ref=data['timerMs']
        peer=SimpleNamespace(pool=SimpleNamespace(validate_pool=lambda x:x))
        counts=dict(timeouts=0,acquireFailures=0,saturated=0,unclassified=0,missingMinutes=0)
        perf=dict(observedMs=now,currentApplicationSequence=2000,referenceMs=ref,poolRead='attempted',
                  windowStartsMs=[i*M for i in (ref//M-3,ref//M,now//M-3)],
                  pool={k:dict(counts) for k in windows.GROUPS})
        data['activity']=dict(performance=perf)
        self.assertEqual(windows.bound_pool(peer,data,{},[])['wait'],'unknown')
        for key,issue in [('timeouts','pool_pressure'),('acquireFailures','pool_pressure'),
                          ('saturated','pool_pressure'),('unclassified','pool_review'),('missingMinutes','pool_incomplete')]:
            perf['pool']['recent']=dict(counts,**{key:1})
            with self.assertRaises(ValueError):
                windows.bound_pool(peer,data,{},[])
            windows.bound_pool(peer,data,{},[issue])
            self.assertEqual(c.verdict([issue],True),'stop_and_review' if issue=='pool_pressure' else 'review_running')
            self.assertEqual(c.verdict([issue],False),'hold')
        perf['pool']['recent']=None
        for key in ('currentApplicationSequence','observedMs','referenceMs','windowStartsMs'):
            with patch.dict(perf,{key:1848}),self.assertRaises(ValueError):
                windows.bound_pool(peer,data,{},['pool_incomplete'])

    def test_v12_missing_zero_and_partial_are_distinct(self):
        empty=dict(n=0,errors=0,p95ms=None)
        ok=dict(n=30,errors=0,p95ms=0)
        self.assertIn("缺失",windows.minute(None))
        self.assertIn("0 次请求",windows.minute(empty))
        self.assertIn("P95 0 ms",windows.minute(ok))
        self.assertIn("5xx 未知",windows.minute(dict(ok,errors=None)))
        self.assertIn("P95 未知",windows.minute(dict(ok,p95ms=None)))
        d=windows.explain([None]*6+[empty]*3,False)
        self.assertEqual(d["comparisonGaps"],["before_missing","start_missing"])
        self.assertIsNone(d["minutes"]["before"]["observedRequests"])
        self.assertEqual(d["minutes"]["recent"]["observedRequests"],0)
        self.assertEqual(d["minutes"]["recent"]["empty"],3)
        d=windows.explain([ok]*6+[dict(ok,p95ms=None),dict(ok,errors=None),empty],True)
        self.assertEqual(set(d["comparisonGaps"]),{"recent_unknownP95","recent_unknown5xx","recent_empty"})

    def test_v12_volume_boundaries_and_timer_reference(self):
        w=dict(n=20,errors=0,p95ms=12)
        data=[w]*3+[dict(w,n=25)]*3+[dict(w,n=26)]*3
        self.assertEqual(windows.explain(data,False)["comparisonGaps"],[])
        self.assertEqual(windows.explain(data,True)["comparisonGaps"],["recent_volume"])
        data[2]=dict(w,n=19)
        self.assertIn("before_sparse",windows.explain(data,False)["comparisonGaps"])
        self.assertRaises(ValueError,windows.explain,data[:-1],False)

    def test_v12_review_binds_the_exact_two_files_and_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            peer=SimpleNamespace(read=lambda p: json.loads(p.read_bytes()))
            with patch.object(c,"LOCAL",root),patch.object(c,"KIT",root/"v1.2"):
                a=dict(applicationSequence=1848,status=a_snapshot()["status"])
                b=dict(scope=observe.SCOPE,release=observe.RELEASE,observedAt=NOW)
                a_dir=c.KIT/"observations"
                b_dir=root/"observations"
                a_dir.mkdir(parents=True)
                b_dir.mkdir()
                stamp=c.datetime.fromtimestamp(NOW/1000,c.timezone.utc).strftime("%Y%m%dT%H%M%SZ.json")
                (b_dir/stamp).write_text(json.dumps(b))
                path=a_dir/f"A-{NOW+1000}.json"
                path.write_text(json.dumps(a))
                # Neither an independent report nor a loose A file can complete a joint review.
                (a_dir/"performance-1234.json").write_text("{}")
                self.assertEqual(c.read_pair(peer,1848),(None,None))
                c.save_pair(1848,a,b)
                self.assertEqual(c.read_pair(peer,1849),(None,None))
                (b_dir/"20990101T000000Z.json").write_text("{}")
                self.assertEqual(c.read_pair(peer,1848),(a,b))
                with patch.object(c,"SUMS_SHA","changed"):
                    self.assertRaises(ValueError,c.read_pair,peer,1848)
                self.assertRaises(ValueError,c.save_pair,1848,a,dict(b,scope="vite-ai/test"))
                self.assertRaises(ValueError,c.save_pair,1848,dict(a,applicationSequence=1849),b)
                path.write_text(json.dumps(dict(a,timerMs=0)))
                self.assertRaises(ValueError,c.read_pair,peer,1848)

    def test_action_allowlist_and_no_duplicate_ssh(self):
        peer=SimpleNamespace(report=SimpleNamespace(parse=notice.parse))
        with patch.object(c.subprocess,"run") as run:
            self.assertRaises(ValueError,c.collect_a,peer,"tasks",1848)
            self.assertRaises(ValueError,c.collect_a,peer,"performance","1848")
            run.assert_not_called()
            run.return_value.stdout=b"{}\n"
            self.assertEqual(c.collect_a(peer,"performance",1848),{})
            run.assert_called_once()
            self.assertEqual(run.call_args.args[0],["/bin/bash",c.KIT/"field.sh","performance","1848"])
            run.return_value.stdout=b"{}\n{}\n"
            self.assertRaises(ValueError,c.collect_a,peer,"assess",1848)

    def test_actual_sql_many_minutes_scope_and_immutable(self):
        fixture=test_approval.Receipt()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        db=fixture.db
        db.execute("DELETE FROM application_samples")
        for i in range(1442):
            seq,stream,obs,received,digest,raw,_=row(i)
            db.execute("INSERT INTO application_samples VALUES(?,?,?,?,?,?,?)",
                       (notice.INSTALL,stream,seq,obs,received,digest,raw))
        db.commit()
        before=fixture.path.read_bytes()
        out=series.measure(fixture.path,NOW,NOW-2*observe.DAY)
        c.validate_series(out,NOW)
        self.assertTrue(out["lastThreeAdvancing"])
        self.assertEqual((out["newSummaries"],out["longestGapMs"]),(1442,M))
        self.assertNotIn(STREAM,json.dumps(out))
        self.assertEqual(fixture.path.read_bytes(),before)
        for sql in ["UPDATE installations SET enabled=0","UPDATE installations SET environment='test'",
                    "UPDATE application_plans SET body='{}'","UPDATE application_samples SET digest='bad' WHERE sequence=2000"]:
            db.execute(sql)
            db.commit()
            self.assertRaises(ValueError,series.measure,fixture.path,NOW,NOW-observe.DAY)
            db.execute("UPDATE installations SET enabled=1,environment='production'")
            db.execute("UPDATE application_plans SET body=?",(json.dumps(notice.PLAN),))
            db.commit()

    def test_pilot_not_counted_after_close_or_restart(self):
        r=evidence([row(0,off=True),row(1)])
        self.assertEqual((r["boundary"],r["rounds"],r["latest"]),("off",0,None))
        self.assertFalse(r["lastThreeAdvancing"])
        self.assertEqual(series.aggregate([row(0)],NOW,NOW-500)["rounds"],0)
        self.assertEqual(evidence([])["rounds"],0)

    def test_reused_summary_and_heartbeat_do_not_renew_evidence(self):
        r=evidence([row(0,summary=NOW-94000),row(1,summary=NOW-94000),row(2)])
        self.assertEqual((r["rounds"],r["newSummaries"]),(3,2))
        self.assertFalse(r["lastThreeAdvancing"])
        r=evidence([row(i,beat=NOW-155000) for i in range(3)])
        self.assertFalse(r["lastThreeAdvancing"])
        self.assertEqual(evidence([row(0,beat=NOW-180000)])["boundary"],"stale")
        self.assertEqual(evidence([row(0),row(1,beat=NOW-190000)])["boundary"],"expired_between")
        self.assertEqual(evidence([row(0,beat=NOW-90000)])["rounds"],1)
        self.assertRaises(ValueError,notice.task,json.loads(row(0,beat=NOW-100000)[5])["values"]["task"])

    def test_conflicts_changes_and_visible_failure(self):
        self.assertEqual(evidence([row(0),row(2)])["boundary"],"stream_gap")
        self.assertEqual(evidence([row(0),row(1,stream="b"*32)])["boundary"],"stream_gap")
        self.assertEqual(evidence([row(0,summary=NOW-95000),row(1)])["boundary"],"regression")
        self.assertEqual(evidence([row(0,summary=NOW-93000,backlog=3),row(1)])["boundary"],"summary_conflict")
        r=evidence([row(0,backlog=11),row(1,backlog=1,oldest=301),row(2)])
        self.assertTrue(r["lastThreeAdvancing"])
        self.assertEqual(r["delayedRounds"],2)
        self.assertEqual(c.join_issues(r,a_snapshot(),NOW,1848),["queue_delayed"])

    def test_join_across_natural_tick_requires_overlap(self):
        r=evidence([row(i) for i in range(3)])
        a=a_snapshot()
        self.assertEqual(c.join_issues(r,a,NOW,1848),[])
        self.assertEqual(c.join_issues(r,a,NOW+181000,1848),["snapshot_mismatch"])
        a["status"]["queues"]["application"]["sequence"]+=1
        tail=a["status"]["history"]["detail"]["tail"]
        tail.append(dict(tail[-1],atMs=NOW+M-1900))
        tail.pop(0)
        a["status"]["service"]["observedMs"]+=M
        self.assertEqual(c.join_issues(r,a,NOW+M,1848),[])
        tail[1]["application"]="duplicate"
        self.assertEqual(c.join_issues(r,a,NOW+M,1848),["receipt_timing"])
        a["status"]["queues"]["application"]["sequence"]+=2
        self.assertEqual(c.join_issues(r,a,NOW+M,1848),["no_overlap"])

    def test_recent_storage_skip_never_substitutes_an_earlier_ack_for_the_latest_round(self):
        r=evidence([row(0,off=True)])
        a=a_snapshot()
        a['timerMs']=None
        status=a['status']
        detail=status['history']['detail']
        detail.update(hourEvents=60,hourStored=59,hourStorageSkips=1,hourErrors=0)
        received=r['receipts'][0][1]
        tail=detail['tail']
        tail[-2]['atMs']=received+387
        tail[-1]=dict(atMs=received+58366,event='skipped',reason='storage',
                      host='missing',application='missing',live='unknown')
        status['service']['observedMs']=NOW+M
        window=c.receipt_window(status,r)
        self.assertEqual(window['timestampDeltaMs'],387)
        self.assertEqual(window['latestReason'],'storage')
        self.assertEqual(c.join_issues(r,a,NOW+M,1848),['receipt_storage_skip'])
        self.assertEqual(c.join_issues(r,a,NOW+5*M,1848),['snapshot_mismatch'])
        self.assertEqual(c.receipt_window(status,r),window)
        tail[-1]['reason']='other'
        self.assertEqual(c.join_issues(r,a,NOW+M,1848),['receipt_timing'])
        status['queues']['application']['sequence']+=1
        self.assertIsNone(c.receipt_window(status,r)['timestampDeltaMs'])
        detail['tail']=[]
        self.assertIsNone(c.receipt_window(status,None)['latestEvent'])

    def test_release_bound_frame_and_untrusted_projection(self):
        obs=test_observe.Observe()
        obs.full=test_observe.operating(1440)
        obs.setUp()
        frames=obs.lines
        frames.insert(-1,evidence([row(i) for i in range(3)]))
        out=c.collect_b(test_observe.encode(frames),NOW)
        self.assertEqual(out["approvalSeries"]["newSummaries"],3)
        self.assertNotIn("do-not-print",str(out))
        frames[-2]["latest"]["stream"]=STREAM
        self.assertRaises(ValueError,c.collect_b,test_observe.encode(frames),NOW)
        frames[-2]=evidence([])
        frames[2]["activeRelease"]="other"
        self.assertRaises(ValueError,c.collect_b,test_observe.encode(frames),NOW)

    def test_risk_and_unknowns_are_not_a_start_or_health_signal(self):
        self.assertIn("不匹配行",c.traffic_note("format"))
        self.assertIn("未知",c.traffic_note("partial"))
        self.assertEqual(c.traffic_note("ok"),"")
        for k in ("latency","errors","product_instance"):
            self.assertEqual(c.verdict([k],True),"stop_and_review")
            self.assertEqual(c.verdict([k],False),"hold")
        for k in ("insufficient","pressure","day","host_rotation","application_rotation"):
            self.assertEqual(c.verdict([k],False),"hold")
            self.assertEqual(c.verdict([k],True),"review_running")
        self.assertEqual(c.verdict([],False),"operator_review")
        self.assertEqual(c.verdict([],True),"advancing")
        with patch.object(c,"verified_peer") as verify:
            for args in ([],["enable","1848"],["check","1;uname"],["check","1848","--force"]):
                self.assertRaises(ValueError,c.main,args)
            verify.assert_not_called()


if __name__=="__main__":
    unittest.main()
