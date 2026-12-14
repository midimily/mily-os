#!/usr/bin/env python3
"""No root, SSH, real service operations, network or production data."""
import contextlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'deploy/e025'))
import deploy as ops
import launch
import migrate


class DeploymentTests(unittest.TestCase):
    def test_ready_needs_matching_identity_event_for_this_release(self):
        good = dict(event='ready', origin=ops.ORIGIN, identityAvailable=True, buildId='new')
        for bad in [dict(identityAvailable=False), dict(origin='https://127.0.0.1:8448'), dict(buildId='earlier')]:
            self.assertFalse(ops.identity_ready(json.dumps({**good, **bad}), 'new'))
        log = 'systemd starting\n' + json.dumps(good)
        self.assertTrue(ops.identity_ready(log, 'new'))
        self.assertFalse(ops.identity_ready(log + '\n{"event":"identity_unavailable"}', 'new'))

    def test_absent_systemd_unit_and_incomplete_output(self):
        for rc in (0, 1, 4):
            with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], rc, 'LoadState=not-found\nActiveState=inactive\n')):
                self.assertEqual(ops.show(ops.OLD, 'ActiveState')['ActiveState'], 'inactive')
        for rc, text in [(4, 'LoadState=loaded\nActiveState=active'), (0, 'LoadState=not-found')]:
            with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], rc, text)):
                with self.assertRaises(RuntimeError):
                    ops.show(ops.OLD, 'ActiveState')

    def test_unowned_previous_service_never_stopped(self):
        for state in [{'Transient': 'no', 'Description': 'Mily E024 watched ' + 'a' * 32},
                      {'Transient': 'yes', 'Description': 'foreign'}]:
            with patch.object(ops, 'show', return_value={'ActiveState': 'active', **state}):
                with self.assertRaises(RuntimeError):
                    ops.previous_live()

    def test_quota_and_memory_must_be_effective(self):
        with tempfile.TemporaryDirectory() as path:
            group = Path(path)
            values = {'cpu.max': '100000 100000', 'pids.max': '256',
                      **{k: str(512 * 1024**2) for k in ('memory.max', 'memory.high', 'memory.swap.max')}}
            for name, val in values.items():
                (group / name).write_text(val)
            launch.check_budget(group)
            for name, val in values.items():
                (group / name).write_text('max 100000' if name == 'cpu.max' else 'max')
                with self.assertRaises(SystemExit):
                    launch.check_budget(group)
                (group / name).write_text(val)

    def test_migration_rejects_symlinks_and_hardlinks(self):
        with tempfile.TemporaryDirectory() as path:
            parent = Path(path).resolve()
            target = parent / 'real'
            target.write_text('test')
            link = parent / 'symlink'
            link.symlink_to(target)
            with self.assertRaises(RuntimeError):
                migrate.owned(link)
            (parent / 'other').hardlink_to(target)
            with self.assertRaises(RuntimeError):
                migrate.owned(target)

    def test_uncommitted_files_retained(self):
        with tempfile.TemporaryDirectory() as path:
            root = Path(path).resolve()
            (root / 'app').mkdir()
            for f in ('app/release.json', 'state.json'):
                (root / f).write_text('{"profile":"a","compatibility":1}')
            (root / 'identity.sqlite').touch()
            for suffix in ('-wal', '-journal'):
                side = root / ('identity.sqlite' + suffix)
                side.write_bytes(b'pending')
                with self.assertRaisesRegex(RuntimeError, 'Uncheckpointed'):
                    migrate.check_state(root, root)
                self.assertEqual(side.read_bytes(), b'pending')
                side.unlink()

    def test_concurrent_instance_rejects_migration(self):
        with tempfile.TemporaryDirectory() as path:
            root = Path(path).resolve()
            for name in ('manager', 'activity'):
                with contextlib.closing(sqlite3.connect(root / (name + '.sqlite'))) as con:
                    con.executescript('CREATE TABLE mutex(n INTEGER); INSERT INTO mutex VALUES(1);')
            with migrate.stopped(root):
                with self.assertRaises(sqlite3.OperationalError), migrate.stopped(root):
                    self.fail('second lock unexpectedly succeeded')
            with migrate.stopped(root):
                self.assertTrue((root / 'activity.sqlite').is_file())

    def test_preflight_failure_never_stops_old(self):
        with patch.object(ops, 'free'), patch.object(ops, 'preflight', side_effect=RuntimeError('no cert')), \
                patch.object(ops, 'run') as run, patch.object(ops, 'install_files') as install:
            with self.assertRaisesRegex(RuntimeError, 'no cert'):
                ops.apply({}, None)
            run.assert_not_called()
            install.assert_not_called()

    def test_failure_sequence_preserves_current_data_before_recovery(self):
        for live in (True, False):
            events = []
            with tempfile.TemporaryDirectory() as temp, contextlib.ExitStack() as mocks:
                data = Path(temp)
                mocks.enter_context(patch.object(ops, 'DATA', data))
                mocks.enter_context(patch.object(ops, 'previous_live', return_value=live))
                for f in ['preflight', 'install_files', 'free']:
                    mocks.enter_context(patch.object(ops, f))
                def migration(direction):
                    events.append(direction)
                    if direction == 'forward':
                        (data / 'instance').mkdir()
                mocks.enter_context(patch.object(ops, 'migrate', side_effect=migration))
                mocks.enter_context(patch.object(ops, 'run', side_effect=lambda *args: events.append(args[1])))
                mocks.enter_context(patch.object(ops, 'record', side_effect=lambda _, stage: events.append(stage)))
                mocks.enter_context(patch.object(ops, 'healthy', side_effect=RuntimeError('degraded')))
                mocks.enter_context(patch.object(ops, 'recover_previous', side_effect=lambda: events.append('recover')))
                with self.assertRaisesRegex(RuntimeError, 'degraded'):
                    ops.apply({}, None)
                self.assertEqual(events, ['switching'] + (['stop'] if live else []) +
                                 ['forward', 'starting', 'start', 'disable', 'stop', 'rollback', 'rolled_back'] +
                                 (['recover'] if live else []))


if __name__ == '__main__':
    unittest.main()
