"""Read recent E038 application rows, projecting only scoped approval evidence on B."""
import subprocess
import time

# On B this code is appended to notice.py's definitions, with no module search.
if __name__ != "__main__":
    from notice import DB, INSTALL, PLAN, application, integer, reader, require, task

TTL = PLAN["ttlMs"]
CAP = 1501


def sample(row):
    seq = integer(row[0])
    stream, observed, received = row[1:4]
    v = application(row[1:],seq)
    require(integer(received) and integer(observed))
    if not -5000 <= received-observed < TTL:
        return "stale", None
    if v["service"]["state"]!="pass" or v["live"]!={"state":"pass","reason":"ok"}:
        return "service_unknown",None
    if v["ready"]!={"state":"unknown","reason":"not_configured"}:
        return "scope_changed",None
    t = v["task"]
    if not t:
        return ("off" if t is None and v["taskError"]=="not_configured" else "missing"),None
    if v["taskError"]!="ok" or t["last_success_at"] is not None:
        return "scope_changed",None
    if any(t[k] is None for k in ("last_heartbeat_at","backlog","oldest_pending_age_seconds")):
        return "missing",None
    try:
        start,beat = task(t,pilot=False)
    except ValueError:
        return "invalid",None
    if max(start,beat)>min(observed,received)+5000:
        return "invalid",None
    expires = min(start,beat,observed,received)+TTL
    if received>=expires:
        return "stale",None
    return "fresh",dict(sequence=seq,observedMs=observed,receivedMs=received,expiresMs=expires,
                        summaryMs=start,beatMs=beat,backlog=t["backlog"],oldestSeconds=t["oldest_pending_age_seconds"])


def aggregate(rows,now,since):
    # Descending order. Do not join different writers or jump over a disabled, missing or expired observation.
    latest = None
    newer = None
    tail = []
    recent = []
    rounds = distinct = delayed = longest = 0
    boundary = "history_limit" if len(rows)==CAP else "available_history"
    for row in rows:
        if row[3] < since:
            boundary = "earlier_process"
            break
        require(row[3]<=now)
        if not recent:
            recent.append([integer(row[0]),integer(row[3])])
        quality,point = sample(row)
        if quality!="fresh":
            boundary = quality
            break
        if newer is None:
            if point["expiresMs"]<=now:
                boundary = "stale"
                break
            latest = point
            stream = row[1]
        else:
            gap = newer["receivedMs"]-point["receivedMs"]
            if row[1]!=stream or point["sequence"]+1!=newer["sequence"] or gap<=0 or point["observedMs"]>=newer["observedMs"]:
                boundary = "stream_gap"
                break
            if point["expiresMs"]<=newer["receivedMs"]:
                boundary = "expired_between"
                break
            if point["summaryMs"]>newer["summaryMs"] or point["beatMs"]>newer["beatMs"]:
                boundary = "regression"
                break
            if point["summaryMs"]==newer["summaryMs"] and any(
                    point[k]!=newer[k] for k in ("beatMs","backlog","oldestSeconds")):
                boundary = "summary_conflict"
                break
            longest = max(longest,gap)
        if not newer or point["summaryMs"]!=newer["summaryMs"]:
            distinct+=1
        delayed+=point["backlog"]>PLAN["maxBacklog"] or point["oldestSeconds"]>PLAN["maxPendingAgeSeconds"]
        rounds+=1
        if len(tail)<3:
            tail.append(point)
        newer = point
    # A retained summary can be legitimately transmitted twice. It never counts twice as a new observation.
    three = len(tail)==3 and len({p["summaryMs"] for p in tail})==3 and tail[0]["beatMs"]>tail[2]["beatMs"]
    if tail:
        recent = [[p["sequence"],p["receivedMs"]] for p in tail]
    return dict(asOfMs=now,boundary=boundary,rounds=rounds,newSummaries=distinct,receipts=recent,
                firstReceivedMs=newer["receivedMs"] if newer else None,longestGapMs=longest,
                delayedRounds=delayed,lastThreeAdvancing=three,latest=latest)


def measure(path,now,since):
    # Indexed by application_latest. Drop the read lock before hashing or parsing JSON.
    with reader(path) as db:
        db.execute("BEGIN")
        plan=db.execute("""SELECT p.body FROM installations i JOIN application_plans p ON p.installation=i.id
            WHERE i.id=? AND i.business=? AND i.environment=? AND i.enabled=1""",
            (INSTALL,"vite-ai","production")).fetchone()
        require(plan is not None)
        rows=db.execute("""SELECT sequence,stream,observed,received,digest,body,?
            FROM application_samples WHERE installation=? AND observed>=?
            ORDER BY observed DESC,received DESC LIMIT ?""",
            (plan[0],INSTALL,max(0,now-86400000-TTL),CAP)).fetchall()
    return aggregate(rows,now,since)


if __name__=="__main__":
    try:
        require(len(sys.argv)==1 and os.geteuid()!=0)
        entered = int(subprocess.check_output(["/usr/bin/systemctl","show","mily-platform-e025.service",
            "-p","ActiveEnterTimestampMonotonic","--value"],timeout=5))
        now = time.time_ns()//1000000
        since = now-(time.monotonic_ns()//1000-entered)//1000
        require(0<since<=now)
        print(json.dumps(measure(DB,now,since),separators=(",",":")))
    except Exception:
        sys.exit("E039-F approval evidence unavailable")
