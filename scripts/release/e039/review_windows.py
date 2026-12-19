"""Explain bounded v1.2/v1.3 observations without substituting traffic."""
from notice import require

GROUPS = ("before", "start", "recent")
LABELS = ("采集前", "开始时", "近期")


def minute(w):
    if w is None:
        return "窗口缺失"
    if not w["n"]:
        return "0 次请求，P95 无样本"
    errors = "未知" if w["errors"] is None else str(w["errors"])
    p95 = "未知" if w["p95ms"] is None else str(w["p95ms"])+" ms"
    return f'{w["n"]} 次 / 5xx {errors} / P95 {p95}'


def describe(windows):
    require(len(windows)==3)
    present = [w for w in windows if w is not None]
    return dict(missing=3-len(present), empty=sum(w["n"]==0 for w in present),
                observedRequests=sum(w["n"] for w in present) if present else None,
                sparse=sum(0<w["n"]<20 for w in present),
                unknown5xx=sum(w["errors"] is None for w in present),
                unknownP95=sum(w["n"]>0 and w["p95ms"] is None for w in present))


def explain(windows, active):
    """Mirror v1.2's comparison prerequisites for display only. Never grant from them."""
    require(len(windows)==9)
    stats = {key:describe(windows[i:i+3]) for key,i in zip(GROUPS,(0,3,6))}
    reasons = []
    for key in GROUPS if active else GROUPS[:2]:
        for name in ("missing","empty","sparse","unknown5xx","unknownP95"):
            if stats[key][name]:
                reasons.append(key+"_"+name)
        if key!="before":
            offset=3 if key=="start" else 6
            for a,b in zip(windows[:3],windows[offset:offset+3]):
                if a and b and min(a["n"],b["n"])>=20 and 4*abs(b["n"]-a["n"])>a["n"]:
                    reasons.append(key+"_volume")
                    break
    return dict(minutes=stats,comparisonGaps=reasons)


def show(windows, anomalies, details, *, pilot):
    for i,label in enumerate(LABELS):
        print(label," · ".join(map(minute,windows[3*i:3*i+3])))
    if anomalies:
        print("日志分类计数（可能重复）"," ".join(f"{k}={v}" for k,v in sorted(anomalies.items())))
    if details["comparisonGaps"]:
        print("性能窗口待核",", ".join(details["comparisonGaps"]))
        if pilot:
            print("试采前后为固定分钟。仅等待或重复查询无法增加当时的请求。请核对同窗独立记录，"
                  "隔离负载对照单独评估，不补入生产窗口，不重做生产试采。")


def bound_pool(peer, data, pilot, issues):
    """Recheck timing, sequence and risk signals independently of the peer verdict."""
    evidence=data["activity"]["performance"]
    service=data["status"]
    now=service["service"]["observedMs"]
    current=service["queues"]["application"]["sequence"] if service["queues"] else None
    ref=data["timerMs"] if data["timerMs"] is not None else pilot["task"]["observed_at"]
    starts=[ref//60000*60000-180000,ref//60000*60000,now//60000*60000-180000]
    require(evidence["observedMs"]==now and evidence["referenceMs"]==ref<=now
            and evidence["currentApplicationSequence"]==current and evidence["windowStartsMs"]==starts)
    pools=peer.pool.validate_pool(evidence["pool"])
    read=evidence["poolRead"]
    require(read in ("attempted","unknown","pressure"))
    incomplete=[]
    signals=[]
    unknown=[]
    for group,start in zip(GROUPS,starts):
        counts=pools[group]
        if read!="attempted" or start+180000>now:
            require(counts is None)
        if not counts or counts["missingMinutes"]:
            incomplete.append(group)
        if counts and counts["unclassified"]:
            unknown.append(group)
        if counts and any(counts[k] for k in ("timeouts","acquireFailures","saturated")):
            signals.append(group)
    for name,items in (("pool_pressure",signals),("pool_incomplete",incomplete),("pool_review",unknown)):
        require((name in issues)==bool(items))
    return dict(read=read,referenceMs=ref,windowStartsMs=starts,windows=pools,
                pressure=signals,incomplete=incomplete,review=unknown,wait="unknown")


def show_pool(pool):
    if pool=="not_checked":
        print("v1.2 未核对同轮连接池。独立 performance 不参与判定。")
        return
    print("同轮连接池日志",pool["read"],"· 每次获取连接的等待时长仍未知。")
    for key,label in zip(GROUPS,LABELS):
        row=pool["windows"][key]
        print("连接池",label,"未取得记录" if row is None else
              f'超时 {row["timeouts"]}，获取失败 {row["acquireFailures"]}，未分类 {row["unclassified"]}，'
              f'其中明确满池 {row["saturated"]}，缺失 {row["missingMinutes"]} 分钟')


def independent(peer, obj):
    """The separate performance response carries no timer, installation or collection ID."""
    require(type(obj) is dict and set(obj)=={*GROUPS,"anomalies","pool"})
    require(all(type(obj[k]) is list and len(obj[k])==3 for k in GROUPS))
    windows = [w for k in GROUPS for w in obj[k]]
    checked = peer.traffic.projection(dict(state="ok",windows=windows,anomalies=obj["anomalies"]))
    pool = peer.pool.validate_pool(obj["pool"])
    signals = [k for k,v in pool.items() if v and any(v[s] for s in peer.pool.SIGNALS)]
    incomplete = [k for k,v in pool.items() if not v or v["missingMinutes"]]
    impact = peer.traffic.compare(windows[:3],windows[3:6])
    result = dict(mode="independent",impact=impact,anomalies=checked["anomalies"],
                  poolSignals=signals,poolIncomplete=incomplete,poolWait="unknown",
                  performanceProven=False,**explain(windows,False))
    show(windows,checked["anomalies"],result,pilot=True)
    for k,label in zip(GROUPS,LABELS):
        v=pool[k]
        print("连接池",label,"无可用记录" if v is None else
              f'超时 {v["timeouts"]}，获取失败 {v["acquireFailures"]}，未分类 {v["unclassified"]}，'
              f'其中明确满池 {v["saturated"]}，缺失 {v["missingMinutes"]} 分钟')
    if signals or impact in ("errors","latency"):
        print("存在风险信号，请先复核现场。若常驻已开启且有主服务风险，请维护人执行 tasks-off。")
    print("独立参考。未测量连接等待时长，不据此放行常驻。")
    return result
