"""Run a reviewed copy of the v1.7 test sender. Neither DB nor network access is needed."""
import json
from pathlib import Path
import sys
import time


def restrict(event, _):
    if event.startswith(("socket.", "subprocess.", "os.system", "os.exec", "os.spawn")):
        raise RuntimeError("offline_only")


sys.addaudithook(restrict)
sys.path.insert(0, str(Path.cwd()))
import agent
import sources


def check(value):
    if not value:
        raise ValueError("incompatible_v17")


def row(*fields):
    return ("\t".join(str(i) for i in fields) + "\n").encode()


def synthetic_rows(now):
    end = now // sources.WINDOW * sources.WINDOW
    return {
        sources.task_sql(sources.APP): row(now, now-1000, 0, 0, "NULL"),
        sources.task_sql(sources.MOM): row(now, "NULL", 1, 1, 30),
        sources.task_sql(sources.WX): row(now, now-5000, 20, 17, 55),
        sources.ratio_sql(end): row(now, end-sources.WINDOW, end, 20, 17, 2, 1, 20),
    }

def run():
    active = json.loads(sys.stdin.readline())
    now = time.time_ns() // 1000000
    replies = synthetic_rows(now)
    enabled = list(agent.definitions())
    check(len(enabled) == 4)
    folder = Path("queue")
    folder.mkdir()
    source = sources.Source(replies.__getitem__, "test", proof=False, clock=lambda: now)

    # Exercising shadow may produce a local observation, never a sendable batch.
    shadow = Path("shadow")
    shadow.mkdir()
    local = sources.Source(replies.__getitem__, "shadow", proof=False, clock=lambda: now)
    with agent.Agent(shadow, "shadow", [sources.WX], local, clock=lambda: now, guard=lambda _: None) as offline:
        state = offline.tick()
        check(state["sources"][sources.WX]["backlog"] == 17 and state["queued"] == 0)
        check(state["ack"] is None and state["plan"] is None and state["points"] == 0)

    def transport(body=None):
        # Only the parent can talk to its temporary TLS server.
        print(json.dumps({"body": None if body is None else body.decode("ascii")}), flush=True)
        reply = json.loads(sys.stdin.readline())
        if reply is None:
            raise OSError("simulate_lost_receipt")
        return reply

    def sender():
        return agent.Agent(folder, "test", enabled, source, active, transport,
                           clock=lambda: now, guard=lambda _: None)

    with sender() as first:
        state = first.tick()
        check(state["failures"] == 1 and state["queued"] == 1 and state["ack"] is None)
    with sender() as second:
        second.deliver(second.state["nextRetry"])
        restored = second.state
        check(restored["queued"] == 0 and restored["points"] == 4 and restored["ack"]["status"] == "duplicate")
    with sender() as third:
        check(third.state["queued"] == 0 and third.state["points"] == 4)


def day():
    config = json.loads(sys.stdin.readline())
    folder = Path("queue")
    folder.mkdir()
    enabled = list(agent.definitions())
    peak = 0

    def transport(body=None):
        if 601 <= minute < 611:
            raise OSError("offline")
        print(json.dumps({"now": now, "body": None if body is None else body.decode("ascii")}), flush=True)
        reply = json.loads(sys.stdin.readline())
        if reply is None:
            raise OSError("lost_receipt")
        return reply

    for minute in range(1440):
        now = config["start"] + minute * 60000
        rows = synthetic_rows(now)
        source = sources.Source(rows.__getitem__, "test", proof=False, clock=lambda: now)
        # A new task every minute. State and the failed head must survive closing SQLite.
        with agent.Agent(folder, "test", enabled, source, config["active"], transport,
                         clock=lambda: now, guard=lambda _: None) as sender:
            state = sender.tick()
            check(state["halt"] is None and state["skipped"] == 0)
            peak = max(peak, state["queued"])
    check(peak >= 11 and state["queued"] == 0 and state["points"] == 1968)
    check(state["ack"]["sequence"] == 1440)
    print(json.dumps({"peakQueued": peak, "finalQueued": state["queued"]}), flush=True)


if __name__ == "__main__":
    if sys.argv[1:] == ["--day"]:
        day()
    else:
        run()
