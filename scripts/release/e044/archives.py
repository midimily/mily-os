"""Fixed E042 operator check. Keep file evidence separate from continuous-check decisions."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import shlex
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/"e039"))
import notice
import observe
from observe import count, require


def command():
    require(observe.RELEASE in (observe.DIAGNOSIS_RELEASE,observe.RECEIVER_RELEASE))
    base = observe.command()
    shared, marker, _ = Path(notice.__file__).read_text().partition('if __name__ == "__main__":')
    require(marker and base.endswith(observe.STAMP))
    probe = shared+"\n"+(HERE/"archive_probe.py").read_text()
    compile(probe, "e044-archives", "exec")
    return (base[:-len(observe.STAMP)] +
            "/usr/bin/timeout 10 /usr/bin/journalctl --quiet --no-pager --since='7 days ago' -n 512 "
            "-o json --output-fields=MESSAGE _SYSTEMD_UNIT=mily-e031-rotate.service | "
            "/usr/bin/timeout 20 /usr/bin/setpriv --reuid=mily-platform --regid=mily-platform "
            "--clear-groups --no-new-privs /usr/bin/nice -n 15 /usr/bin/python3 -I -B -c " +
            shlex.quote(probe)+"\n"+observe.STAMP)


def assess_pair(raw, now):
    require(0 < len(raw) <= 69632)
    lines = [line for line in raw.splitlines() if line.strip()]
    require(len(lines) == 9+int(observe.RELEASE==observe.RECEIVER_RELEASE))
    extra = json.loads(lines.pop(-2), object_pairs_hook=observe.unique)
    b = observe.assess(b"\n".join(lines), now)
    require(b["release"] == observe.RELEASE)
    return b, project(extra,b["observedAt"],b["serviceStartedAtMs"],b["rotations"])


def project(extra, at, since, rotations):
    channels = {}
    for kind in ("host", "application"):
        item = extra["channels"][kind]
        n, latest = count(item["files"]), item["latestFileMs"]
        require(n <= 10 and count(item["verifiedRows"]) == 720*min(n,2)
                and type(item["matchesFloor"]) is bool)
        require((n and 0 < count(latest) <= at) or (not n and latest is None and not item["matchesFloor"]))
        channels[kind] = dict(files=n, latestFileMs=latest, verifiedRows=item["verifiedRows"],
                              matchesFloor=item["matchesFloor"])
    require(sum(c["files"] for c in channels.values()) == rotations["archiveFiles"])
    log = extra["journal"]
    records, summaries = count(log["records"]), count(log["summaries"])
    require(summaries <= records <= 512 and count(log["archived"])+count(log["discarded"]) <= summaries*2)
    if records:
        require(0 < count(log["oldestMs"]) <= count(log["newestMs"]) <= at)
    else:
        require(log["oldestMs"] is None and log["newestMs"] is None)
    return dict(scope=observe.SCOPE, release=observe.RECEIVER_RELEASE if observe.RELEASE==observe.RECEIVER_RELEASE else observe.DIAGNOSIS_RELEASE, observedAt=at,
                serviceStartedAtMs=since, channels=channels,
                journal={key:log[key] for key in ("records","oldestMs","newestMs","summaries","archived","discarded")},
                signedToolLog=rotations["log"], currentRun=rotations["currentRun"],
                supplementalOnly=True, restoreVerified=False)


def assess(raw, now):
    return assess_pair(raw,now)[1]


def evidence(saved):
    # The Mac can retain evidence from multiple invocations. Do not merge
    # these checks with the separate observation or pair used for eligibility.
    at, since = count(saved["observedAt"]), count(saved["serviceStartedAtMs"])
    require(0 < since <= at and saved["release"] == observe.DIAGNOSIS_RELEASE
            and saved["scope"] == observe.SCOPE and saved["supplementalOnly"] is True
            and saved["restoreVerified"] is False)
    files = sum(count(saved["channels"][k]["files"]) for k in ("host","application"))
    report = project(saved,at,since,dict(archiveFiles=files,log=None,currentRun={}))
    journal = report["journal"]
    return dict(observedAt=at,serviceStartedAtMs=since,channels=report["channels"],journal=journal,
                supplementalOnly=True,restoreVerified=False,
                filesBeforeVisibleLog=[k for k,c in report["channels"].items()
                    if journal["oldestMs"] and c["latestFileMs"] and c["latestFileMs"] < journal["oldestMs"]])


def describe(report):
    def stamp(at):
        return datetime.fromtimestamp(at/1000,timezone(timedelta(hours=8))).strftime("%m-%d %H:%M") if at else "无"
    log = report["journal"]
    print("B · vite-ai/production · UTC+8 · 只读补充核验")
    print(f"轮换服务日志 {log['records']} 条，{stamp(log['oldestMs'])} 至 {stamp(log['newestMs'])}，"
          f"本业务摘要 {log['summaries']} 条，已归档 {log['archived']} 批，未归档 {log['discarded']} 批。")
    for kind, name in (("host","主机"),("application","应用")):
        c = report["channels"][kind]
        status = "一致" if c["matchesFloor"] else "未确认"
        print(f"{name}共 {c['files']} 份，最近 {c['verifiedRows']//720} 份共核实 {c['verifiedRows']} 条，"
              f"最新文件时间 {stamp(c['latestFileMs'])}，与数据库轮换序号{status}。")
        if c["latestFileMs"] and log["oldestMs"] and c["latestFileMs"] < log["oldestMs"]:
            print(name+"最新文件早于可见日志起点。")
    print("仅核对文件与轮换记录，未执行恢复，不改变双机验收或生产授权。")


def save_pair(observation, report):
    dual = observe.RELEASE == observe.RECEIVER_RELEASE
    require(observation['release']==report['release']==observe.RELEASE and
            observation['observedAt']==report['observedAt'] and
            observation['serviceStartedAtMs']==report['serviceStartedAtMs'])
    folder = observe.ROOT/(".local/e045/archives" if dual else ".local/e044/archives")
    folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    require(folder.resolve()==folder and folder.stat().st_uid==os.getuid() and not folder.stat().st_mode & 0o077)
    path = folder/(str(report["observedAt"])+".json")
    with path.open("x") as output:
        print(json.dumps(report),file=output)
    stored,_ = observe.save(observation)
    return stored, path


def main():
    require(sys.argv[1:] in ([],['--e045']))
    dual=len(sys.argv)==2
    if dual:
        observe.select_receiver_release()
    else:
        observe.select_diagnosis_release()
    print("只读检查 B",observe.HOST,flush=True)
    observation, report = assess_pair(observe.fetch(command()),time.time_ns()//1000000)
    stored,path = save_pair(observation,report)
    observe.describe(observation)
    print("同轮 B 观察记录",stored.relative_to(observe.ROOT))
    print("vite-ai/test",json.dumps(observation["test"]))
    if dual:
        print('vite-ai/production v2',json.dumps(observation['pilot']))
    describe(report)
    print(path.relative_to(observe.ROOT))
    print(json.dumps(report))
    ok = all(c["matchesFloor"] for c in report["channels"].values())
    return 0 if ok and not report["journal"]["discarded"] else 2


if __name__ == "__main__":
    os.umask(0o077)
    try:
        sys.exit(main())
    except Exception as exc:
        sys.exit("B 归档核对未完成，未改变服务或验收结论。"+type(exc).__name__)
