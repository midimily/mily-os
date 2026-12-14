#!/usr/bin/env python3
"""Host-independent failure tests. This suite does not claim systemd execution."""
import argparse
import ast
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import subprocess
import sys
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('vps', ROOT / 'deploy/prebuilt/vps.py')
vps = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vps)
M = vps.MIB
MARKER = 'Mily E024 watched ' + 'a' * 32


def host(available=571):
    return {'totalBytes': 954*M, 'availableBytes': available*M, 'swapFreeBytes': 2191*M,
            'memoryFullAvg10': 0.0, 'ioFullAvg10': 0.0, 'swapInPages': 0, 'swapOutPages': 0}


def group():
    return {'currentBytes': 120*M, 'peakBytes': 150*M, 'swapBytes': 0,
            'events': {'oom': 0, 'oom_kill': 0, 'high': 0, 'max': 0},
            'swapEvents': {'high': 0, 'max': 0, 'fail': 0},
            'memoryFullAvg10': 0.0, 'ioFullAvg10': 0.0}


def state(**changes):
    result = dict.fromkeys(vps.SHOW_KEYS, '')
    result.update(LoadState='loaded', ActiveState='active', SubState='running', Result='success',
                  ExecMainStatus='0', MainPID='123', ControlGroup='/system.slice/' + vps.unit_name('run'),
                  Transient='yes', Description=MARKER)
    return {**result, **changes}


class Operations(unittest.TestCase):
    def test_hangup_and_termination_enter_the_same_cleanup_path(self):
        with patch.object(vps.signal, 'signal') as register:
            vps.install_signal_handlers()
        self.assertEqual([c.args[0] for c in register.call_args_list], [vps.signal.SIGTERM, vps.signal.SIGHUP])
        handlers = [c.args[1] for c in register.call_args_list]
        self.assertIs(handlers[0], handlers[1])
        with self.assertRaises(KeyboardInterrupt):
            handlers[0](vps.signal.SIGHUP, None)

    def test_planned_runtime_deadline_is_not_setup_success(self):
        timed_out = state(Result='timeout', ExecMainStatus='15')
        self.assertEqual(vps.completion('run', timed_out, 1, 3600, True), 'trial_deadline')
        self.assertEqual(vps.completion('run', state(), 0, 30, True), 'completed')
        for phase, elapsed, observed in [('init', 3600, True), ('install', 3600, True),
                                         ('run', 600, True), ('run', 3600, False)]:
            with self.assertRaises(RuntimeError):
                vps.completion(phase, timed_out, 1, elapsed, observed)

    def test_host_admission_is_separate_from_ceiling(self):
        vps.admission(host())
        vps.admission(host(256))
        for field, value in [('totalBytes', 899*M), ('availableBytes', 255*M),
                             ('swapFreeBytes', 255*M), ('ioFullAvg10', 20)]:
            bad = {**host(), field: value}
            with self.assertRaises(RuntimeError):
                vps.admission(bad)

    def test_missing_pressure_never_means_normal(self):
        self.assertEqual(vps.pressure('some avg10=1 avg60=1 avg300=1 total=3\nfull avg10=0.5 total=3'), 0.5)
        for content in ('', 'some avg10=0', 'full avg10=nan', 'full avg10=-1', 'full avg10=101',
                        'full avg10=0 avg10=1'):
            with self.assertRaises(RuntimeError):
                vps.pressure(content)

    def test_strict_control_group_and_limits(self):
        u = vps.unit_name('run')
        root = '/sys/fs/cgroup/system.slice/' + u + '/'
        files = {'memory.max': str(512*M), 'memory.high': str(512*M), 'memory.swap.max': str(512*M),
                 'pids.max': '256', 'cpu.max': '100000 100000', 'memory.current': str(60*M),
                 'memory.peak': str(100*M), 'memory.swap.current': '0',
                 'memory.events': 'low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\noom_group_kill 0',
                 'memory.swap.events': 'high 0\nmax 0\nfail 0',
                 'memory.pressure': 'full avg10=0 total=0', 'io.pressure': 'full avg10=0 total=0'}
        read = lambda p: files[p.removeprefix(root)]
        self.assertTrue(vps.group_sample(u, '/system.slice/' + u, read)['limitsVerified'])
        for name, bad in [('memory.max', str(768*M)), ('memory.swap.max', 'max'), ('cpu.max', 'max 100000'),
                          ('cpu.max', '50000 100000'), ('pids.max', '128'), ('memory.peak', ''),
                          ('memory.events', 'high 0\nmax 0')]:
            original = files[name]
            files[name] = bad
            with self.assertRaises(RuntimeError):
                vps.group_sample(u, '/system.slice/' + u, read)
            files[name] = original
        with self.assertRaises(RuntimeError):
            vps.group_sample(u, '/system.slice/nginx.service', read)

    def test_oom_still_stops_immediately(self):
        for key in ('oom', 'oom_kill'):
            g = group()
            g['events'][key] = 1
            with self.assertRaisesRegex(RuntimeError, 'OOM'):
                vps.Watch(host(), group(), 0).observe(host(), g, 2)

    def test_swap_failure_events_are_reported_without_independently_stopping(self):
        watch = vps.Watch(host(), group(), 0)
        g = group()
        g['swapEvents']['fail'] = 39
        result = watch.observe(host(), g, 2)
        self.assertTrue(result['swapFailuresObserved'])
        self.assertEqual(result['swapFailureCount'], 39)
        self.assertEqual(result['swapFailureDelta'], 39)
        self.assertEqual(result['swapFailurePolicy'], 'diagnostic-only')
        result = watch.observe(host(), g, 4)
        self.assertEqual(result['swapFailureDelta'], 0)
        g['swapEvents']['fail'] = 40
        self.assertEqual(watch.observe(host(), g, 6)['swapFailureDelta'], 1)

    def test_swap_counter_regression_and_missing_evidence_still_refuse(self):
        for key in ('high', 'max', 'fail'):
            g = group()
            g['swapEvents'][key] = 1
            watch = vps.Watch(host(), g, 0)
            with self.assertRaisesRegex(RuntimeError, 'Swap event counter decreased'):
                watch.observe(host(), group(), 2)
        for bad in (None, {}, {'high': 0, 'max': 0, 'fail': True}, {'high': 0, 'max': 0, 'fail': -1}):
            g = {**group(), 'swapEvents': bad}
            with self.assertRaisesRegex(RuntimeError, 'Swap event evidence'):
                vps.Watch(host(), group(), 0).observe(host(), g, 2)

    def test_low_headroom_and_pressure_must_be_persistent(self):
        for key in ('availableBytes', 'memoryFullAvg10', 'ioFullAvg10'):
            low = {**host(), key: 95*M if key == 'availableBytes' else 20}
            watch = vps.Watch(host(), group(), 0)
            watch.observe(low, group(), 2)
            watch.observe(low, group(), 4)
            with self.assertRaises(RuntimeError):
                watch.observe(low, group(), 6)
        watch = vps.Watch(host(), group(), 0)
        watch.observe(host(95), group(), 2)
        watch.observe(host(), group(), 4)
        watch.observe(host(95), group(), 6)
        watch.observe(host(95), group(), 8)

    def test_swap_traffic_is_bounded_and_counters_cannot_reset(self):
        watch = vps.Watch(host(), group(), 0)
        pages = 64*M//4096*2
        for i in (1, 2):
            watch.observe({**host(), 'swapOutPages': i*pages}, group(), i*2)
        with self.assertRaisesRegex(RuntimeError, 'Swap traffic'):
            watch.observe({**host(), 'swapOutPages': 3*pages}, group(), 6)
        watch = vps.Watch({**host(), 'swapOutPages': 5}, group(), 0)
        with self.assertRaisesRegex(RuntimeError, 'decreased'):
            watch.observe(host(), group(), 2)
        watch = vps.Watch({**host(), 'swapInPages': 5}, group(), 0)
        with self.assertRaisesRegex(RuntimeError, 'decreased'):
            watch.observe({**host(), 'swapOutPages': 10}, group(), 2)

    def test_commands_cannot_target_unrelated_services_or_accept_arbitrary_shell(self):
        for name in ('nginx.service', '../foo', 'mily-platform-e024-run.service;touch /tmp/x'):
            with self.assertRaises(RuntimeError):
                vps.systemctl_args('stop', name)
        with self.assertRaises(RuntimeError):
            vps.systemctl_args('restart', vps.unit_name('run'))
        args = vps.run_args('run', ['/srv/mily-platform-e024/current/milyctl', 'run'], 990, 989, MARKER)
        for item in ('--uid=990', '--gid=989', '--property=MemoryHigh=512M', '--property=MemoryMax=512M',
                     '--property=MemorySwapMax=512M', '--property=CPUQuota=100%', '--property=TasksMax=256',
                     '--property=Restart=no', '--property=RuntimeMaxSec=3600'):
            self.assertIn(item, args)
        self.assertEqual(args[args.index('--') + 1:],
                         ['/usr/bin/python3', '-c', vps.TRIAL_EXEC,
                          '/srv/mily-platform-e024/current/milyctl', 'run'])
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            vps.parser().parse_args(['exec', 'sh'])

    def test_every_phase_preserves_arguments_and_enrollment_tty(self):
        command = ['/synthetic/ctl', 'literal argument', '$(not-a-command); value', '']
        for phase in vps.PHASES:
            args = vps.run_args(phase, command, 990, 989, MARKER)
            self.assertEqual(args[args.index('--') + 1:], ['/usr/bin/python3', '-c', vps.TRIAL_EXEC] + command)
            self.assertIn('--pty' if phase == 'enrollment' else '--pipe', args)
            self.assertNotIn('--pipe' if phase == 'enrollment' else '--pty', args)
        for uid, gid in ((0, 989), (990, 0), (-1, 989), ('990', 989), (True, 989)):
            with self.assertRaises(RuntimeError):
                vps.run_args('run', command, uid, gid, MARKER)
        for bad in ([], 'sh', ['relative'], ['/bin/true', 'a\0b'], [None]):
            with self.assertRaises(RuntimeError):
                vps.run_args('run', bad, 990, 989, MARKER)

    def test_trial_exec_is_a_literal_and_nonlinux_cannot_run_payload(self):
        tree = ast.parse((ROOT / 'deploy/prebuilt/vps.py').read_text())
        values = [ast.literal_eval(node.value) for node in tree.body
                  if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and
                      target.id == 'TRIAL_EXEC' for target in node.targets)]
        self.assertEqual(values, [vps.TRIAL_EXEC])
        with tempfile.TemporaryDirectory() as tmp:
            payload = Path(tmp) / 'payload-ran'
            code = vps.TRIAL_EXEC
            if sys.platform == 'linux':
                code = "import sys; sys.platform = 'darwin'\n" + code
            result = subprocess.run([sys.executable, '-c', code, sys.executable, '-c',
                                     'from pathlib import Path; Path(' + repr(str(payload)) + ').touch()'],
                                    capture_output=True, text=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('E024 process memory policy refused', result.stderr)
            self.assertFalse(payload.exists())

    def test_trial_exec_rejects_root_missing_target_and_prctl_failures(self):
        # Injected syscall outcomes test fail-closed control flow, not a Linux
        # or QEMU claim. The real syscall is verified by the isolated suite.
        import ctypes
        cases = [(0, ['-c', '/synthetic/ctl'], [0, 1]),
                 (990, ['-c'], [0, 1]), (990, ['-c', 'relative'], [0, 1]),
                 (990, ['-c', '/synthetic/ctl'], [-1]),
                 (990, ['-c', '/synthetic/ctl'], [0, -1]),
                 (990, ['-c', '/synthetic/ctl'], [0, 0]),
                 (990, ['-c', '/synthetic/ctl'], [0, 3])]
        for uid, argv, outcomes in cases:
            with patch.object(sys, 'platform', 'linux'), patch.object(sys, 'argv', argv), \
                    patch.object(os, 'geteuid', return_value=uid), patch.object(os, 'execv') as execute, \
                    patch.object(ctypes, 'CDLL') as library:
                library.return_value.prctl.side_effect = outcomes
                with self.assertRaisesRegex(SystemExit, 'E024 process memory policy refused'):
                    exec(compile(vps.TRIAL_EXEC, '<E024 trial exec>', 'exec'), {})
                execute.assert_not_called()
        with patch.object(sys, 'platform', 'linux'), patch.object(sys, 'argv', ['-c', '/synthetic/ctl']), \
                patch.object(os, 'geteuid', return_value=990), patch.object(os, 'execv') as execute, \
                patch.object(ctypes, 'CDLL', side_effect=OSError('synthetic-private-detail')):
            with self.assertRaisesRegex(SystemExit, '^E024 process memory policy refused$'):
                exec(compile(vps.TRIAL_EXEC, '<E024 trial exec>', 'exec'), {})
            execute.assert_not_called()

    def test_trial_exec_sets_and_checks_before_replacing_itself(self):
        import ctypes
        command = ['/synthetic/ctl', 'space and ; shell characters', '']
        with patch.object(sys, 'platform', 'linux'), patch.object(sys, 'argv', ['-c'] + command), \
                patch.object(os, 'geteuid', return_value=990), patch.object(os, 'execv') as execute, \
                patch.object(ctypes, 'CDLL') as library:
            library.return_value.prctl.side_effect = [0, 1]
            exec(compile(vps.TRIAL_EXEC, '<E024 trial exec>', 'exec'), {})
            self.assertEqual(library.return_value.prctl.call_args_list,
                             [unittest.mock.call(41, 1, 0, 0, 0), unittest.mock.call(42, 0, 0, 0, 0)])
            execute.assert_called_once_with(command[0], command)

    def test_foreign_and_running_units_not_replaced(self):
        for value in (state(), state(ActiveState='inactive', Transient='no'),
                      state(ActiveState='failed', Description='some existing service')):
            with patch.object(vps, 'systemctl_show', return_value=value), self.assertRaises(RuntimeError):
                vps.ensure_inactive(vps.unit_name('run'))

    def test_symlinks_wrong_owner_and_public_private_input_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            f = base / 'secret'
            f.write_text('synthetic')
            f.chmod(0o600)
            uid = f.stat().st_uid
            vps.owned_path(str(f), uid, private=True, under=base)
            with self.assertRaises(RuntimeError):
                vps.owned_path(str(f), uid+1, under=base)
            f.chmod(0o644)
            with self.assertRaises(RuntimeError):
                vps.owned_path(str(f), uid, private=True, under=base)
            link = base / 'link'
            link.symlink_to(f)
            with self.assertRaises(RuntimeError):
                vps.owned_path(str(link), uid, under=base)
            with self.assertRaises(RuntimeError):
                vps.safe_path(str(base) + '/../secret')

    def test_input_setup_reuses_only_correct_private_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp).resolve()
            d.chmod(0o700)
            uid, gid = d.stat().st_uid, d.stat().st_gid
            keep = d / 'keep'
            keep.write_text('preserved')
            vps.make_private_dir(d, uid, gid)
            self.assertEqual(keep.read_text(), 'preserved')
            d.chmod(0o755)
            with self.assertRaises(RuntimeError):
                vps.make_private_dir(d, uid, gid)

    def test_failure_cleanup_stops_only_owned_current_unit(self):
        for foreign, failure in ((False, RuntimeError('missing metric')), (True, RuntimeError('missing metric')),
                                  (False, KeyboardInterrupt())):
            with tempfile.TemporaryDirectory() as tmp:
                base = Path(tmp).resolve()
                show = state(Description='foreign unit' if foreign else MARKER)
                child = types.SimpleNamespace(poll=lambda: None, wait=lambda **kw: 1)
                with contextlib.ExitStack() as stack:
                    stack.enter_context(patch.object(vps, 'LOCK', base/'helper.lock'))
                    stack.enter_context(patch.object(vps, 'LOGS', base))
                    stack.enter_context(patch.object(vps, 'identity', return_value=types.SimpleNamespace(pw_uid=990, pw_gid=989)))
                    stack.enter_context(patch.object(vps, 'operation', return_value=['/synthetic/ctl', 'run']))
                    stack.enter_context(patch.object(vps, 'host_sample', return_value=host()))
                    stack.enter_context(patch.object(vps, 'ensure_inactive'))
                    stack.enter_context(patch.object(vps, 'make_private_dir'))
                    stack.enter_context(patch.object(vps.os, 'fstat', return_value=types.SimpleNamespace(st_uid=0, st_mode=0o600)))
                    stack.enter_context(patch.object(vps.uuid, 'uuid4', return_value=types.SimpleNamespace(hex='a'*32)))
                    stack.enter_context(patch.object(vps.subprocess, 'Popen', return_value=child))
                    stack.enter_context(patch.object(vps, 'systemctl_show', return_value=show))
                    stack.enter_context(patch.object(vps, 'group_sample', side_effect=failure))
                    stop = stack.enter_context(patch.object(vps, 'stop_unit'))
                    stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
                    with self.assertRaises(type(failure)):
                        vps.bounded('run', argparse.Namespace())
                    self.assertEqual(stop.call_args_list, [] if foreign else [unittest.mock.call(vps.unit_name('run'))])
                    logs = list(base.glob('*.jsonl'))
                    self.assertEqual(len(logs), 1)
                    records = [json.loads(line) for line in logs[0].read_text().splitlines()]
                    self.assertTrue(any(r['event'] == 'stopped' for r in records))
                    self.assertFalse(records[-1]['resourceSamplesObserved'])


if __name__ == '__main__':
    unittest.main()
