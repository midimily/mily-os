"""Fixed-scope Mac operator review. Never turns on a writer, timer or business feature."""
import hashlib
import json
import os
from pathlib import Path
import shlex
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone, timedelta

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import approval
import notice
import observe
import peer_kit
import review_windows
import taskseries
from notice import integer,require

WORK = observe.ROOT.parent/"vite-ai-site"
VERSION = "v1.2"
KIT = WORK/("output/deploy/viteai-approval-review-"+VERSION)
LOCAL = observe.ROOT/".local/e039"
FIELD_SHA = "c65e07a60b855762ae196f94529b11c974228be3d60481a731d02a9b0bf0e231"
SUMS_SHA = "569750741273ba6a930eb1088558d3c75c8a5b682f9bbeed07c102c8264b155a"
TTL = taskseries.TTL


def select_v13():
    global VERSION,KIT,FIELD_SHA,SUMS_SHA
    VERSION="v1.3"
    KIT=WORK/"output/deploy/viteai-approval-review-v1.3"
    FIELD_SHA="9b92ebf0354654a760e64183cb060b9cee40aa03ed7ac5dc8eaeab3bd5d77473"
    SUMS_SHA="e2424cb41e28128463926b7e53b011002f60e4a62ad5e53e443f058e0611815a"


def now_ms():
    return time.time_ns()//1000000


def verified_peer():
    # Pin both the bootstrap and signed file list before invoking the fixed read-only A operation.
    require(KIT.resolve(strict=True)==KIT)
    for name,expected in [("field.sh",FIELD_SHA),("SHA256SUMS",SUMS_SHA)]:
        path=KIT/name
        require(path.resolve()==path and hashlib.sha256(path.read_bytes()).hexdigest()==expected)
    if VERSION=="v1.3":
        peer_kit.verify_kit(KIT,peer_kit.REVIEW_ZIP)
    entries=(KIT/"SHA256SUMS").read_text().splitlines()
    for name in [l.split("  ")[1] for l in entries]+["SHA256SUMS.sig"]:
        p=KIT/name
        s=p.lstat()
        require(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==os.getuid()
                and not s.st_mode & 0o022 and s.st_size<65536)
    subprocess.run(["/bin/bash",KIT/"field.sh","verify"],check=True,stdout=subprocess.DEVNULL)
    sys.path.insert(0,str(KIT))
    import review
    require(review.HERE==KIT and review.match.RELEASE==observe.PILOT_RELEASE)
    require(hasattr(review,"validate_performance")==(VERSION=="v1.3"))
    for module in (review,review.match,review.pool,review.traffic,review.report):
        require(Path(module.__file__).resolve()==KIT/(module.__name__+".py"))
    return review


def collect_a(peer,action,seq):
    require(action in ("assess","performance") and integer(seq)>0)
    observed=subprocess.run(["/bin/bash",KIT/"field.sh",action,str(seq)],check=True,
                            stdout=subprocess.PIPE,timeout=185)
    require(0<len(observed.stdout)<=32768)
    candidates=[line for line in observed.stdout.splitlines() if line.startswith(b"{")]
    require(len(candidates)==1)
    entry=peer.report.parse(candidates[0])
    if action=="assess":
        at=integer(entry["status"]["service"]["observedMs"])
        require(peer.read(KIT/"observations"/f"A-{at}.json")==entry)
    return entry


def pair_dir(seq):
    require(integer(seq)>0)
    folder=LOCAL/("pairs-"+VERSION)
    if observe.RELEASE in (observe.COST_RELEASE,observe.DIAGNOSIS_RELEASE):
        folder=folder/observe.RELEASE
    return folder/str(seq)


def pair_reference(seq,a,b):
    # Bind the two already redacted snapshots. Never associate a later independent
    # performance sample or a different check with this assessment.
    def digest(obj):
        return hashlib.sha256(json.dumps(obj,sort_keys=True,allow_nan=False).encode()).hexdigest()
    require(a["applicationSequence"]==seq and b["scope"]==observe.SCOPE and b["release"]==observe.RELEASE)
    return dict(sequence=seq,manifest=SUMS_SHA,aMs=integer(a["status"]["service"]["observedMs"]),
                bMs=integer(b["observedAt"]),aDigest=digest(a),bDigest=digest(b))


def save_pair(seq,a,b):
    ref=pair_reference(seq,a,b)
    folder=pair_dir(seq)
    folder.mkdir(parents=True,mode=0o700,exist_ok=True)
    require(folder.resolve()==folder and folder.stat().st_uid==os.getuid() and not folder.stat().st_mode & 0o077)
    with (folder/f'{ref["aMs"]}.json').open("x") as f:
        json.dump(ref,f)


def read_pair(peer,seq):
    paths=sorted(pair_dir(seq).glob("*.json"))
    if not paths:
        return None,None
    ref=peer.read(paths[-1])
    at=integer(ref["aMs"])
    require(paths[-1].stem==str(at))
    a=peer.read(KIT/"observations"/f"A-{at}.json")
    name=datetime.fromtimestamp(integer(ref["bMs"])/1000,timezone.utc).strftime("%Y%m%dT%H%M%SZ.json")
    b=peer.read(LOCAL/"observations"/name)
    require(ref==pair_reference(seq,a,b))
    return a,b


def command():
    original=observe.command()
    require(original.endswith(observe.STAMP))
    shared,marker,_=Path(notice.__file__).read_text().partition('if __name__ == "__main__":')
    require(marker and notice.RELEASE==observe.PILOT_RELEASE)
    script=shared+"\n"+Path(taskseries.__file__).read_text()
    compile(script,"approval-series","exec")
    return (original[:-len(observe.STAMP)]+
            "/usr/sbin/runuser -u mily-platform -- /usr/bin/nice -n 15 /usr/bin/python3 -I -B -c "+
            shlex.quote(script)+"\n"+observe.STAMP)


def validate_series(r,now):
    require(type(r) is dict and set(r)=={"asOfMs","boundary","rounds","newSummaries","receipts","firstReceivedMs",
            "longestGapMs","delayedRounds","lastThreeAdvancing","latest"})
    require(r["boundary"] in ("earlier_process","available_history","history_limit","off","missing","stale",
            "service_unknown","invalid","scope_changed","summary_conflict","regression","stream_gap","expired_between"))
    at=integer(r["asOfMs"])
    n=integer(r["rounds"])
    require(at<=now and integer(r["newSummaries"])<=n<=taskseries.CAP and integer(r["delayedRounds"])<=n
            and integer(r["longestGapMs"])<TTL and type(r["lastThreeAdvancing"]) is bool)
    receipts=r["receipts"]
    require(type(receipts) is list and len(receipts)<=3)
    for i,row in enumerate(receipts):
        require(type(row) is list and len(row)==2 and integer(row[0])>0 and 0<integer(row[1])<=at)
        if i:
            require(row[0]+1==receipts[i-1][0] and 0<receipts[i-1][1]-row[1]<TTL)
    p=r["latest"]
    if not n:
        require(p is None and len(receipts)<=1 and r["firstReceivedMs"] is None and not r["lastThreeAdvancing"])
        return
    require(len(receipts)==min(n,3) and 0<integer(r["firstReceivedMs"])<=receipts[-1][1] and
            (not r["lastThreeAdvancing"] or r["newSummaries"]>=3))
    require(set(p)=={"sequence","receivedMs","observedMs","summaryMs","beatMs","backlog","oldestSeconds","expiresMs"})
    for v in p.values():
        integer(v)
    require(receipts[0]==[p["sequence"],p["receivedMs"]] and (p["backlog"] or p["oldestSeconds"]==0))
    require(-5000<=p["summaryMs"]-p["beatMs"]<TTL and p["summaryMs"]<=p["observedMs"]+5000)
    end=min(p[k] for k in ("observedMs","receivedMs","summaryMs","beatMs"))+TTL
    require(p["expiresMs"]==end and at<end and max(p["beatMs"],p["summaryMs"],p["observedMs"])<=p["receivedMs"]+5000)


def collect_b(raw,now):
    require(0<len(raw)<=65536)
    lines=[line for line in raw.splitlines() if line.strip()]
    require(len(lines)==9)
    series=notice.parse(lines.pop(-2))
    report=observe.assess(b"\n".join(lines),now)
    validate_series(series,report["observedAt"])
    require(notice.parse(lines[0])["now"]<=series["asOfMs"])
    report["approvalSeries"]=series
    return report


def stored_live(event):
    return (event["event"]=="reported" and event["host"]==event["application"]=="stored"
            and event["live"]=="pass")


def receipt_window(status,series):
    """Describe the observed tail independently of whether the saved pair is still fresh."""
    detail=status["history"]["detail"]
    tail=detail["tail"]
    latest=tail[-1] if tail else None
    stamps=series["receipts"] if series else []
    received=stamps[0][1] if stamps else None
    queues=status["queues"]
    same=bool(queues and stamps and queues["application"]["sequence"]==stamps[0][0])
    # Tail events carry no sequence. A nearby successful event can explain
    # timing but must never be substituted for a skipped or failed round.
    last=next((r["atMs"] for r in reversed(tail) if stored_live(r)),None)
    return dict(latestEvent=latest["event"] if latest else None,latestReason=latest.get("reason") if latest else None,
                latestAtMs=latest["atMs"] if latest else None,latestDualLiveAtMs=last,bReceivedMs=received,
                timestampDeltaMs=last-received if same and last is not None else None,
                hourEvents=detail["hourEvents"],hourStored=detail["hourStored"],
                hourStorageSkips=detail["hourStorageSkips"],hourErrors=detail["hourErrors"])


def join_issues(series,a,now,seq):
    # Require overlapping, newly stored A/B observations. Local queue head and latest log entry
    # are independent reads. A rollover between them must lead to a retry, never a false match.
    if not series:
        return ["missing_b_series"]
    validate_series(series,now)
    status=a["status"]
    timer=a["timerMs"]
    stamps=series["receipts"]
    at=status["service"]["observedMs"]
    if not (-5000<=now-at<TTL and -5000<=at-series["asOfMs"]<TTL):
        return ["snapshot_mismatch"]
    if not stamps or not status["queues"] or stamps[0][0]<=seq or not -5000<=now-stamps[0][1]<TTL:
        return ["missing_new_receipt"]
    tail=status["history"]["detail"]["tail"]
    offset=status["queues"]["application"]["sequence"]-stamps[0][0]
    if not (0<=offset<3 and len(tail)==3):
        return ["no_overlap"]
    for i,(number,received) in enumerate(stamps[:3-offset]):
        event=tail[-1-offset-i]
        if event["event"]=="skipped" and event.get("reason")=="storage":
            return ["receipt_storage_skip"]
        if not (stored_live(event) and event["atMs"]<=at and -5000<=event["atMs"]-received<TTL):
            return ["receipt_timing"]
    if timer is None:
        return [] if series["boundary"]=="off" and not series["rounds"] else ["unexpected_task"]
    if not series["lastThreeAdvancing"] or stamps[-1][0]<=seq or stamps[-1][1]<timer-5000:
        return ["need_new_summaries"]
    p=series["latest"]
    if now>=p["expiresMs"]:
        return ["expired"]
    if p["backlog"]>notice.PLAN["maxBacklog"] or p["oldestSeconds"]>notice.PLAN["maxPendingAgeSeconds"]:
        return ["queue_delayed"]
    return []


def verdict(issues,active):
    if active and ({"latency","errors","product_instance","pool_pressure"} & set(issues)):
        return "stop_and_review"
    if issues:
        return "review_running" if active else "hold"
    return "advancing" if active else "operator_review"


def traffic_note(state):
    if state=="format":
        return ("A 的访问日志存在不匹配行，无法计算业务接口 P95 和 5xx。"
                "请微搭 AI 核对日志格式和解析器，仅返回脱敏统计，不重做试采。")
    if state!="ok":
        return "未取得可用的接口性能窗口，保留未知。"
    return ""


def assess_a(peer,pilot,entry,report,blocked,now):
    keys=("status","product","timerMs","traffic","activity")
    require(type(entry) is dict and set(entry)=={*keys,"format","applicationSequence","issues","impact","recent"})
    require(integer(entry["format"])==1 and integer(entry["applicationSequence"])==pilot["applicationSequence"])
    data={k:entry[k] for k in keys}
    at=integer(data["status"]["service"]["observedMs"])
    peer.validate(data,at,pilot)
    issues,impact,recent=peer.evaluate(data,pilot)
    require(issues==entry["issues"] and impact==entry["impact"] and recent==entry["recent"])
    issues=list(issues)+list(blocked)
    active=data["timerMs"] is not None or data["status"]["business"]["task"]=="on"
    bound=hasattr(peer,"validate_performance")
    require(bound or VERSION=="v1.2")
    pool=review_windows.bound_pool(peer,data,pilot,issues) if bound else "not_checked"
    queues=data["status"]["queues"]
    current=queues["application"]["sequence"] if queues else None
    series=(report or {}).get("approvalSeries")
    receipts=series["receipts"] if series else []
    projection=peer.traffic.projection(data["traffic"])
    anomalies=projection["anomalies"]
    details=review_windows.explain(projection["windows"],active)
    if any(anomalies.get(k) for k in ("unknown_scope","unattributed_5xx")) and "traffic_review" not in issues:
        issues.append("traffic_review")
    if details["comparisonGaps"] and "insufficient" not in issues:
        issues.append("insufficient")
    if report:
        issues+=join_issues(series,data,now,pilot["applicationSequence"])
    else:
        issues.append("missing_b")
    state=verdict(issues,active)
    return dict(state=state,issues=issues,active=active,traffic=data["traffic"]["state"],
                impact=impact,recent=recent,performanceProven=False,observer="v1.3" if bound else "v1.2",
                pilotSequence=pilot["applicationSequence"],currentApplicationSequence=current,
                bApplicationSequence=receipts[0][0] if receipts else None,
                receiptWindow=receipt_window(data["status"],series),
                aObservedMs=at,bObservedMs=report["observedAt"] if report else None,
                release=report["release"] if report else None,productionV2=False,
                anomalies=anomalies,pool=pool,**details)


def display_a(peer,entry,decision):
    s=entry["status"]
    print("A",peer.display(s["service"]["observedMs"]),"task="+s["business"]["task"],
          "timer="+("on" if entry["timerMs"] else "off"),"三轮任务回执" if entry["timerMs"] else "三轮普通回执",
          entry["activity"]["lastThreeTask" if entry["timerMs"] else "lastThreeOrdinary"],
          "压力",s["storage"]["pressure"] or "未触发","流量解析",entry["traffic"]["state"])
    history=s["history"]
    detail=history["detail"]
    print("可见日志内试采后双路回执",entry["activity"]["newPairs"],"其中任务回执",entry["activity"]["taskPairs"],
          "近一小时入库",detail["hourStored"],"/",detail["hourEvents"],
          "存储保护跳采",detail["hourStorageSkips"],"上报错误",detail["hourErrors"],
          "Product 重启计数",entry["product"]["restarts"])
    print("A 可见日志内双路成功且 live 通过的回执间隔 ≥180 秒",detail["gaps180"],"次，最长",
          history["maxGapSeconds"] if history["maxGapSeconds"] is not None else "未知","秒。此间隔不等于 B 断流。")
    note=traffic_note(entry["traffic"]["state"])
    if note:
        print(note)
    review_windows.show(entry["traffic"]["windows"] or [None]*9,decision["anomalies"],decision,
                        pilot=not decision["active"] and entry["traffic"]["state"]=="ok")
    print("历史试采序号",decision["pilotSequence"],"当前应用序号 A / B",
          decision["currentApplicationSequence"],"/",decision["bApplicationSequence"])
    window=decision["receiptWindow"]
    if window["latestEvent"]=="skipped" and window["latestReason"]=="storage":
        print("A 最后一轮因存储保护跳采，连续三轮条件未满足。取证时压力状态仅反映检查当时。")
        if window["timestampDeltaMs"] is not None:
            print("A 尾部最近成功与 B 入库时间戳之差",window["timestampDeltaMs"],
                  "毫秒。单条日志没有序号，不能用上一轮成功代替跳采。")
    if "snapshot_mismatch" in decision["issues"]:
        print("双机快照已过期或采样时间不匹配。历史事件仅供回看。")
    review_windows.show_pool(decision["pool"])


def arrival_notes(report):
    """Only B's committed arrivals can date the end of a rolling-window gap."""
    arrivals=report["operating"].get("arrivalGaps",{})
    if arrivals.get("resolution")!="committed_arrivals":
        return []
    lines=[]
    ends=[]
    def stamp(ms):
        return datetime.fromtimestamp(ms/1000,timezone(timedelta(hours=8))).strftime("%m-%d %H:%M:%S")
    for kind,title in (("host","主机"),("application","应用")):
        event=arrivals[kind]
        if event is None:
            continue
        end,span=integer(event["endMs"]),integer(event["durationMs"])
        require(TTL<=span<end<=report["observedAt"])
        ends.append(end)
        lines.append(f"B {title}最近一次达到 180 秒的入库间隔 {span/1000:.3f} 秒，"
                     f"结束于 {stamp(end)}.{end%1000:03d} UTC+8。")
    if ends:
        # The worker includes endMs == cutoff. Show the first strictly later second.
        after=(max(ends)//1000+1)*1000+observe.DAY
        lines.append(f"若无新超时，本轮已知间隔到 {stamp(after)} UTC+8 均已移出全天窗口。仍须核对采样、进程及归档。")
    return lines


def display(report,blocked,decision):
    if report:
        op=report["operating"]
        print("B 报告时间",time.strftime("%m-%d %H:%M:%S",time.localtime(report["observedAt"]/1000)),
              "，已运行",report["serviceMinutes"],"分钟，全天窗口",op.get("day","unknown"))
        if observe.start_note(report):
            print(observe.start_note(report))
        if report.get('test'):
            test=report['test']
            print("vite-ai/test",test["state"],test.get("revision",""),"授权探测",test["authenticatedPlan"])
        if op.get("minimumFurtherMinutes"):
            print("满 24 小时至少还需",op["minimumFurtherMinutes"],"分钟，届时仍需核实采样与轮换。")
        print("B 观察缺口",", ".join(report["gaps"]) or "无")
        for line in arrival_notes(report):
            print(line)
        rotations=report["rotations"]
        if rotations.get("archiveFiles") and len(rotations["currentRun"])<2:
            print("B 归档文件共",rotations["archiveFiles"],"份，本轮双路轮换日志不齐。文件数量不能证明逐路成功。")
            if report.get("release")==observe.DIAGNOSIS_RELEASE:
                print("可单独只读核对 B 归档及日志范围 · pnpm --silent platform:e044:archives")
        for k,title in [("host","主机"),("application","应用")]:
            stream=report["streams"][k]
            rotation=report["rotations"]["currentRun"].get(k)
            status=(f"已见归档轮换 {rotation['retired']} 条" if rotation and rotation["archived"] else "未确认归档轮换")
            print(title,stream["rows"],"条，",status,"，距下次门槛",stream["rowsToThreshold"],"条")
        r=report.get("approvalSeries")
        if r:
            validate_series(r,report["observedAt"])
            print("B 取证时审批连续有效",r["rounds"],"轮，独立摘要",r["newSummaries"],"份，边界",r["boundary"])
            if r["latest"]:
                p=r["latest"]
                print("应用序号",p["sequence"],"入库时心跳年龄",round((p["receivedMs"]-p["beatMs"])/1000,3),
                      "秒，积压",p["backlog"],"条，最长等待",p["oldestSeconds"],"秒")
    print("B 待核",", ".join(blocked) if blocked else "无新增项，仍需人工核实")
    if decision["mode"]=="review":
        print("离线复核结果",decision["state"],"。操作前请以新一轮现场 check 为准。")
    else:
        print(dict(hold="保持关闭，先核对缺口。",review_running="定时器或任务已开启，仍有待核项，请勿重复开启。",
                   stop_and_review="主服务出现性能、连接池或实例风险，请维护人立即用 tasks-off 停止任务采集并复查。",
                   advancing="已观察到连续更新。继续核实生产负载和连接池，不能据此证明零开销。",
                   operator_review="本轮检查未发现超线。请维护人核实连接池及业务负载后决定是否常驻。")[decision["state"]])
    print(json.dumps(decision,separators=(",",":")))


def e041_issues(report,now,receipt_ms,release=None):
    """Judge the new B process independently of the E038 historical pilot receipt."""
    release=release or observe.COST_RELEASE
    require(release in (observe.COST_RELEASE,observe.DIAGNOSIS_RELEASE) and
            report['release']==release and report['scope']==observe.SCOPE
            and integer(report['format'])==1 and report['productionV2'] is False)
    at=integer(report['observedAt'])
    require(1600000000000<at<=now+5000)
    result=[]
    if at<receipt_ms:
        result.append('before_pilot')
    if now-at>3600000:
        result.append('old_report')
    run=integer(report['serviceMinutes'])
    since=integer(report.get('serviceStartedAtMs',at-(run+1)*60000+1))
    require((at-since)//60000==run)
    op=report['operating']
    if (run<1440 or op.get('state')!='recent' or op.get('day')!='observed' or
            op.get('minutes',0)<1440 or op.get('reasons')!=[] or
            op.get('maxGapMs',90001)>90000 or op.get('ageSeconds',121)>120):
        result.append('day')
    window=op.get('window24h',{})
    total=integer(window.get('samples',0))
    if (total<960 or any(window.get(k)!=total for k in ('recentHostSamples','recentApplicationSamples')) or
            any(window.get(k)!=0 for k in ('unconfirmedHostSamples','unconfirmedApplicationSamples','pressureSamples','processChanges')) or
            any(op.get(k)!=0 for k in ('pressureEvictions','lostHistoryGroups'))):
        result.append('day_quality')
    if (report['evidence']!='observed' or report['gaps']!=[] or report['restarts']!=0 or
            report['availableMiB']<1024):
        result.append('platform_review')
    rotations=report['rotations']
    for channel in ('host','application'):
        point=rotations['currentRun'].get(channel,{})
        if (rotations['log']!='observed' or not rotations['archiveFiles'] or rotations['withoutArchive']!=0 or
                point.get('archived') is not True or point.get('retired')!=720 or
                not since<=point.get('at',0)<=at):
            result.append(channel+'_rotation')
        if not 0<=report['streams'][channel]['ageSeconds']<180:
            result.append(channel+'_stale')
    return result


def main(args):
    if args[:1] in (['--e041'],['--e042']):
        if args[0]=='--e042':
            observe.select_diagnosis_release()
            if args[1:2]==['review-v12']:
                args=['--e042','review',*args[2:]]
            else:
                select_v13()
        else:
            observe.select_cost_release()
        args=args[1:]
        print('B 当前版本',observe.RELEASE,'· 试采历史版本',observe.PILOT_RELEASE,flush=True)
    require(len(args)==2 and args[0] in ("verify","check","review","performance"))
    action=args[0]
    seq=notice.sequence(args[1])
    peer=verified_peer()
    pilot,b,state=peer.receipt(WORK,LOCAL,seq)
    require(approval.compare(pilot,b)==state)
    print("微搭 AI 复查包",VERSION,"已核对 A 与 B 历史回执",seq,"queue="+state,flush=True)
    if action=="verify":
        subprocess.run(["/bin/bash","-n"],input=command().encode(),check=True)
        print("双方验签与固定只读命令检查通过，未连接 VPS。")
        return
    if action=="performance":
        print("单独复核 A 119.29.100.138 的试采时段与近期业务日志，不连接 B。",flush=True)
        stats=review_windows.independent(peer,collect_a(peer,action,seq))
        print(json.dumps(stats,separators=(",",":")))
        return 0  # Statistics collected. No joint verdict.
    if action=="check":
        print("只读检查 B 64.176.43.239",flush=True)
        result=collect_b(observe.fetch(command()),now_ms())
        path,_=observe.save(result)
        print("B 脱敏报告",path.relative_to(observe.ROOT),flush=True)
        print("只读检查 A 119.29.100.138",flush=True)
        entry=collect_a(peer,"assess",seq)
        now=now_ms()
        if observe.RELEASE in (observe.COST_RELEASE,observe.DIAGNOSIS_RELEASE):
            report=peer.read(path)
            blocked=e041_issues(report,now,pilot['receiptMs'],observe.RELEASE)
        else:
            report,blocked=peer.latest_platform(LOCAL,now,pilot["receiptMs"])
        require(report==result)
    else:
        print("只读本机同轮历史报告，未连接 VPS。不能用离线结果启用常驻。")
        entry,report=read_pair(peer,seq)
        if not entry:
            print("尚无该序号的",VERSION,"双机记录。旧包或单独的 performance 结果不会代替 check。")
            return 2
        now=now_ms()
        if observe.RELEASE in (observe.COST_RELEASE,observe.DIAGNOSIS_RELEASE):
            blocked=e041_issues(report,now,pilot['receiptMs'],observe.RELEASE)
        else:
            blocked=peer.platform(report,now,pilot['receiptMs'])
    if state!="ok":
        blocked.append("pilot_queue_delayed")
    decision=assess_a(peer,pilot,entry,report,blocked,now)
    decision["mode"]=action
    if action=="check":
        save_pair(seq,entry,report)
    display_a(peer,entry,decision)
    display(report,blocked,decision)
    if decision["issues"]:
        print("退出码 2 表示复查完成，仍有待核项。")
        return 2
    return 0


if __name__=="__main__":
    os.umask(0o077)
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as exc:
        sys.exit("未完成对账。请核对双方验签包、序号、SSH、目标版本当前实例和报告时间。"+type(exc).__name__)
