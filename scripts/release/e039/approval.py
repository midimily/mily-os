"""Mac operator. One fixed E038 v1 receipt, no deployment, no arbitrary host, path or SQL."""
from pathlib import Path
import json
import os
import re
import shlex
import subprocess
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
import observe
import notice
from notice import require, integer


class EvidenceError(Exception):
    pass


def from_a(a):
    require(set(a) == {"format","installation","applicationSequence","receiptMs","temporaryFlag","task","taskStatus"})
    require(integer(a["format"]) == 1 and a["installation"] == notice.INSTALL and
            a["taskStatus"] == "ok" and a["temporaryFlag"] == "off")
    start,beat = notice.task(a["task"])
    ack = integer(a["receiptMs"])
    require(start <= ack < start+180000 and -5000 <= ack-beat < 180000)
    n = integer(a["applicationSequence"])
    require(n > 0)
    return n


def compare(a,b):
    notice.validate(b,from_a(a))
    require(b["task"] == a["task"] and b["applicationObservedMs"] <= a["receiptMs"] and
            b["applicationReceivedMs"] <= a["receiptMs"]+5000)
    t = b["task"]
    return "delayed" if t["backlog"] > 10 or t["oldest_pending_age_seconds"] > 300 else "ok"


def command(seq):
    require(integer(seq)>0 and notice.RELEASE==observe.RELEASE)
    field,info = observe.verified_operator()
    script = field.remote("status",info)
    end = "exec /usr/bin/python3 -I -B ./upgrade.py status\n"
    require(script.endswith(end))
    # Only the numeric sequence is supplied by the operator. No A values leave the Mac.
    worker = Path(notice.__file__).read_text(encoding="utf8")
    return (script[:-len(end)] + observe.STAMP + end[5:] +
            "/usr/sbin/runuser -u mily-platform -- /usr/bin/python3 -I -B -c " +
            shlex.quote(worker) + " " + str(seq) + "\n" + observe.STAMP)


def extract(raw,seq,now):
    require(0 < len(raw) <= 65536)
    first,identity,page,prod,access,retention,result,last = [
        json.loads(line,object_pairs_hook=notice.unique) for line in raw.splitlines() if line.strip()]
    marker = last["marker"]
    elapsed = integer(last["now"])-integer(first["now"])
    require(marker==first["marker"] and marker["ActiveState"]=="active" and re.fullmatch("[a-f0-9]{32}",marker["InvocationID"])
            and 0<=elapsed<=120000 and abs(now-last["now"])<60000
            and abs(elapsed-(integer(last["mono"])-integer(first["mono"])))<1000)
    since = last["now"]-last["mono"]+int(marker["ActiveEnterTimestampMonotonic"])//1000
    require(page["activeRelease"]==observe.RELEASE and page["builtAt"]==observe.BUILT and
            page["pageDigestVerified"] is True and identity["https"]==200)
    if "service" in identity:
        require(identity["releaseId"]==observe.RELEASE and identity["identityReady"] is True and
                identity["service"]["InvocationID"]==marker["InvocationID"])
    else:
        require(identity["identityEvent"]=="not_observed" and identity["identityProbe"]=="expected_refusal"
                and identity["listenerOwnersVerified"] is True)
    require(prod["production"]["scope"]==retention["retention"]["scope"]==observe.SCOPE)
    if result == {"error":"not_found"}:
        raise EvidenceError("未找到该应用序号。检查应用序号及保留范围，可能已经轮换。")
    if result == {"error":"ambiguous"}:
        raise EvidenceError("多个应用流使用相同序号，不能确定同一条记录。")
    if "error" in result:
        raise EvidenceError("缺少符合试采标准的记录，或只读查询失败。")
    b = notice.validate(result,seq)
    require(0 < since <= first["now"] and since <= b["applicationReceivedMs"] <= last["now"])
    return b


def save(b,a=None):
    seq = b["applicationSequence"]
    base = observe.ROOT/".local/e039/approval"
    base.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(base.resolve()==base and base.stat().st_uid==os.getuid() and not base.stat().st_mode & 0o077)
    out = base/(str(seq)+"-"+str(time.time_ns()))
    out.mkdir(mode=0o700)
    for key,item in [("B",b),("A",a)]:
        if item is not None:
            fd = os.open(out/(key+".json"),os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with os.fdopen(fd,"w") as handle:
                handle.write(json.dumps(item,separators=(",",":"))+"\n")
    return out


def main(args):
    if args == ["verify"]:
        code = command(1)
        subprocess.run(["/bin/bash","-n"],input=code.encode(),check=True)
        print("E039-E B 只读核对工具离线检查通过",observe.RELEASE)
        return
    require(len(args)<=1)
    a = None
    if args:
        seq = notice.sequence(args[0])
    else:
        print("粘贴 A 端带 temporaryFlag 的单行 JSON，或仅输入 applicationSequence 整数。请勿输入密码。",file=sys.stderr)
        line = sys.stdin.buffer.readline(4098)
        require(len(line)<=4097 and line.endswith(b"\n"))
        if line.lstrip().startswith(b"{"):
            a = notice.parse(line.strip())
            seq = from_a(a)
        else:
            seq = notice.sequence(line.strip().decode("ascii"))
    code = command(seq)
    cmd = ["ssh","-T","-F","/dev/null","-o","StrictHostKeyChecking=yes","-o","ClearAllForwardings=yes",
           "-o","ForwardAgent=no","-o","ForwardX11=no","-o","ControlPath=none","-o","ConnectTimeout=12",
           "-o","ServerAliveInterval=15","root@"+observe.HOST,"/bin/bash -c "+shlex.quote(code)]
    print("B",observe.HOST,"只读核对 vite-ai/production 应用序号",seq,file=sys.stderr)
    raw = subprocess.check_output(cmd,input=b"",timeout=180)
    b = extract(raw,seq,time.time_ns()//1000000)
    out = save(b,a)
    print("本机私有目录",out,file=sys.stderr)
    if a is not None:
        try:
            state = compare(a,b)
        except ValueError:
            raise EvidenceError("A、B 字段或时间不匹配，请保留证据并暂停扩量。") from None
        print("A、B 同一应用序号、任务字段和时间相符。queue="+state+"。仅核对历史记录，未证明送达或持续健康。",file=sys.stderr)
    else:
        print("仅导出 B.json，尚未核对 A 的字段和时间。",file=sys.stderr)
    print(json.dumps(b,separators=(",",":")))


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main(sys.argv[1:])
    except EvidenceError as error:
        sys.exit(str(error))
    except Exception:
        sys.exit("未确认本次试采。请核对输入、SSH、E038 当前进程、主机时间及业务范围。")
