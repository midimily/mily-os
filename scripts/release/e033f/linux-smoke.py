"""Isolated E030-B → E033-F → E030-B, with real workerd and synthetic identities."""
import importlib.util
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def host():
    here = Path(__file__).resolve()
    root = here.parents[3]
    baseline = here.parents[1] / 'e030b/linux-smoke.py'
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp).resolve()
        subprocess.run(['node', here.with_name('linux-fixture.mjs'), stage], check=True)
        extra = [(baseline, 'baseline.py'), (root/'docs/integration/wire/batch.json', 'batch.json')]
        extra.extend((here.parents[1]/'e033c'/name, name) for name in ['cold.py', 'seal.mjs'])
        extra.extend((p, 'E033F/' + p.relative_to(stage).as_posix()) for p in stage.rglob('*') if p.is_file())
        load('baseline', baseline).stage(baseline, root/'artifacts/e030-overview', 'qemu-900', here, extra)


ROUNDS = 16


def resources(api, cookie, src, v1, restart):
    active = '/v2/plans/active'
    send = '/collector/v2/batches'
    read = '/monitor/api/businesses/vite-ai/test/resources'
    extra = {'Authorization': 'Bearer ' + Path('E033F/test-collector').read_text()}
    assert api(active, collector=True)[0] == 401
    code, _, plan = api(active, collector=True, extra=extra)
    assert code == 200
    revision = json.loads(plan)['plan_revision']
    def send_and_read(batch, expected):
        code, _, ack = api(send, batch, collector=True, extra=extra)
        assert code == 200 and json.loads(ack)['status'] == expected
        code, _, data = api(read, cookie=cookie)
        assert code == 200
        view = json.loads(data)
        assert view['health'] == 'unknown' and view['planRevision'] == revision
        ratio = next(c for c in view['checks'] if c['template'] == 'ratio.v1')
        assert ratio['value']['ratio'] == 0.85 and ratio['quality'] == 'partial'
        task = next(c for c in view['checks'] if c['template'] == 'task.v1')
        assert task['observedAt'] == batch['events'][0]['sample']['observed_at']
        assert task['quality'] == 'partial' and task['value']['lastSuccessAt'] is None

    assert api(read.replace('/test/', '/production/'), cookie=cookie)[0] == 404
    if not restart:
        batch = json.loads(Path('batch.json').read_text())
        batch['plan_revision'] = revision
        t, r = [e['sample'] for e in batch['events']]
        r['observed_at'] = r['window_end'] = int(time.time()*1000)
        r['window_start'] = r['window_end'] - 900000
        group = Path('/sys/fs/cgroup')
        samples = []
        for i in range(ROUNDS):
            start = time.monotonic()
            if i:
                batch['events'] = batch['events'][:1]
            batch['sequence'] = i+1
            t['observed_at'] = t['last_heartbeat_at'] = int(time.time()*1000)
            send_and_read(batch, 'stored')
            v1(i+2)
            samples.append({'roundMs':round((time.monotonic()-start)*1000),
                            'memory':int((group/'memory.current').read_text()),
                            'swap':int((group/'memory.swap.current').read_text())})
        Path('replay.json').write_text(json.dumps(batch))
        print(json.dumps(dict(mixedRounds=ROUNDS, first=samples[0], last=samples[-1],
                              worstMs=max(r['roundMs'] for r in samples), maxSwap=max(r['swap'] for r in samples))))
        return
    send_and_read(json.loads(Path('replay.json').read_text()), 'duplicate')
    (src/'resources/activation.json').rename(src/'resources/disabled.json')
    assert api(read, cookie=cookie)[0] == 403
    assert api(active, collector=True, extra=extra)[0] == 403
    assert api(send, json.loads(Path('replay.json').read_text()), collector=True, extra=extra)[0] == 403


def guest():
    phase, mib = sys.argv[1:]
    root, group = Path('/lab'), Path('/sys/fs/cgroup')
    assert Path.cwd() == root and os.getuid() == 1000 and {p.name for p in Path('/sys/class/net').iterdir()} == {'lo'}
    assert 'VERSION_ID="12"' in Path('/etc/os-release').read_text().splitlines()
    limits = {'memory.max': str(int(mib)*1024**2), 'cpu.max': '100000 100000',
              'memory.swap.max': '536870912', 'pids.max': '256'}
    for key, value in limits.items():
        assert (group/key).read_text().strip() == value
    lab = load('lab', 'lab.py')
    base = load('baseline', 'baseline.py')
    release, app, tls, src = base.prepare(root, lab, phase)
    if phase == 'old':
        app.rename(root/'prior-app')
        (root/'E030B/app').rename(app)
    elif phase == 'new':
        app.rename(root/'rollback-app')
        (root/'E033F/app').rename(app)
        (root/'E033F/resources').rename(src/'resources')
        (src/'resources').chmod(0o700)
        for file in (src/'resources').iterdir():
            file.chmod(0o600)
    else:
        app.rename(root/'E033F/app')
        (root/'rollback-app').rename(app)
        (src/'resources').rename(root/'E033F/resources')
    account = json.loads(Path('accounts').read_text())['accounts'][0]
    # Same application process tree is explicitly stopped and restarted before rollback.
    prior = {'old':0, 'new':1, 'rollback':ROUNDS+2}[phase]
    recovering = False
    credential = Path('token').read_text().strip()
    def checks(api, cookie, ready):
        assert ready['buildId'] == json.loads((app/'release.json').read_text())['buildId']
        prefix = '/monitor/api/businesses'
        def get(path):
            status, _, raw = api(prefix + path, cookie=cookie)
            assert status == 200
            return json.loads(raw)
        def uptime():
            return next(c['value'] for c in get('/vite-ai/production/host')['checks'] if c['checkId'] == 'uptime')
        def grants():
            return [b['environment'] for b in get('')['businesses'] if b.get('resourceMetrics')]
        assert uptime() == (prior or None)

        def v1(sequence):
            probe = {'state':'unknown', 'reason':'not_configured'}
            for channel, values in [('host', {'cpu':0.1, 'memory':0.2, 'disk':0.3, 'inode':0.4, 'uptime':sequence}),
                ('application', {'healthProfile':'product-v1', 'service':{'unit':'viteai-product.service', 'state':'pass',
                 'reason':'ok', 'restarts':0}, 'live':probe, 'ready':probe, 'task':None, 'taskError':'not_configured'})]:
                sample = {'schema_version':1, 'sequence':sequence, 'stream_id':'b'*32,
                          'observed_at':int(time.time()*1000), 'values':values}
                code, _, receipt = api('/collector/v1/'+channel, sample, collector=True)
                assert code == 200 and json.loads(receipt)['status'] == 'stored'
            assert uptime() == sequence
            view = get('/vite-ai/production/overview')
            assert view['coverage']['fresh'] == 6 and view['health'] == 'unknown'

        if recovering:
            assert not grants()
            assert api(prefix+'/vite-ai/test/resources', cookie=cookie)[0] == 404
            assert api('/v2/plans/active', cookie=cookie)[0] == 404
            assert api('/collector/v1/host', {'schema_version':1}, collector=True,
                       extra={'Authorization':'Bearer '+credential})[0] == 401
            v1(prior+1)
            return
        if phase == 'new':
            assert grants() == ['test']
            resources(api, cookie, src, v1, restart)
            if not restart:
                assert grants() == ['test']
                return
        else:
            assert api(prefix+'/vite-ai/test/resources', cookie=cookie)[0] == 404
            assert api('/v2/plans/active', cookie=cookie)[0] == 404
        assert not grants()
        v1(prior+1)
        print(json.dumps(dict(phase=phase, build=ready['buildId'], login=200, v1StoredBoth=True,
                              sequence=prior+1, coverage=6, v2='stored_restart_duplicate_disabled' if restart else 'absent')))
        return cookie

    for restart in ([False, True] if phase == 'new' else [False]):
        cookie = lab.exercise(src, tls/'tls-cert.pem', account, credential, [], on_session=checks)
        prior += ROUNDS if phase == 'new' and not restart else 1
    if phase == 'new':
        recovering = True
        def quarantine(frozen, job):
            assert frozen == job/'previous/resources/platform.sqlite'
            result = subprocess.check_output([release/'bin/node', root/'E033F/quarantine.mjs', job], timeout=60)
            return Path(json.loads(result)['file'])

        def resume(dest, token):
            folder = dest/'resources'
            assert [f.name for f in folder.iterdir()] == ['platform.sqlite']
            with closing(sqlite3.connect((folder/'platform.sqlite').as_uri()+'?mode=ro', uri=True)) as db:
                def one(query):
                    return db.execute(query).fetchone()[0]
                assert one('PRAGMA quick_check') == 'ok'
                assert one('SELECT count(*) FROM e033_roles') == 0
                assert one('SELECT count(*) FROM e033_pulse') == 0
                assert one('SELECT count(*) FROM e033_latest') == 2
                assert one('SELECT max(seq) FROM e033_receipts') == ROUNDS
                assert one("SELECT plan FROM e033_changes WHERE state='active'") == json.loads(
                    Path('replay.json').read_text())['plan_revision']
            lab.exercise(dest, tls/'tls-cert.pem', account, token, [cookie], on_session=checks)
            print(json.dumps(dict(coldResume=True, login=200, oldSessionDenied=True, oldCollectorDenied=True,
                                  v1StoredBoth=True, v2Series=2, v2LastSequence=ROUNDS, v2Grants=0, v2Enabled=False)))
        load('cold', 'cold.py').drill(root, src, release, tls, base, resume, resource_copy=quarantine)
    events = dict(line.split() for line in (group/'memory.events').read_text().splitlines())
    assert events['oom'] == events['oom_kill'] == '0'
    print(json.dumps(dict(phase=phase, peak=int((group/'memory.peak').read_text()),
                          swapAtEnd=int((group/'memory.swap.current').read_text()), events=events)))


if __name__ == '__main__':
    if not __debug__:
        sys.exit('Assertions required')
    if __file__ == '/lab/suite.py':
        guest()
    else:
        host()
