"""Exercise the Mac command boundary without network, credentials or release artifacts."""
import contextlib
import importlib.util
import io
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('field', Path(__file__).with_name('field.py'))
field = importlib.util.module_from_spec(spec)
spec.loader.exec_module(field)


class Launcher(unittest.TestCase):
    def setUp(self):
        self.info = dict(role='B', platform='active', installation='absent')
        self.actions = []
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        for target, attr, value in (
                (field, 'verify', 'signed'), (field, 'session', contextlib.nullcontext(['ssh'])),
                (field.sys.stdin, 'isatty', True), (field.sys.stdout, 'isatty', True)):
            self.stack.enter_context(patch.object(target, attr, return_value=value))
        self.stack.enter_context(patch.object(field, 'remote', side_effect=self.remote))

    def remote(self, cmd, meta, action, *args):
        self.assertEqual((cmd, meta), (['ssh'], 'signed'))
        self.actions.append((action, *args))
        return self.info

    def test_inspect_and_recovery(self):
        field.main(['verify'])
        field.main(['check'])
        field.main(['status'])
        field.main(['receipt', 'a'*32])
        self.assertEqual(self.actions, [('inspect',), ('status',), ('receipt', 'a'*32)])

    def test_initial_and_existing(self):
        for state in ('absent', 'installed', 'no_ledger'):
            self.info['installation'] = state
            self.actions.clear()
            field.main(['run'])
            self.assertEqual(self.actions, [('inspect',)]+([('stage',)] if state=='absent' else [])+[('first',)])

    def test_invalid_input_never_connects(self):
        for args in (['receipt', '0'*32+';'], ['stage'], ['run','SEND-ONCE'], ['run','other-host']):
            with self.assertRaises(SystemExit):
                field.main(args)
        for handle in (field.sys.stdin, field.sys.stdout):
            with patch.object(handle, 'isatty', return_value=False), self.assertRaises(SystemExit):
                field.main(['run'])
        self.assertEqual(self.actions, [])

    def test_fail_closed(self):
        for change in (dict(role='A'), dict(platform='inactive'), dict(installation='other')):
            with patch.dict(self.info, change), self.assertRaises(ValueError):
                field.main(['run'])
        self.assertEqual(self.actions, [('inspect',)]*3)

    def test_failure_no_retry(self):
        for failure in ('stage', 'first'):
            self.actions.clear()
            def stop(cmd, meta, action, *args):
                self.remote(cmd, meta, action, *args)
                if action == failure:
                    raise RuntimeError('interrupted')
                return self.info
            with patch.object(field, 'remote', side_effect=stop), self.assertRaises(RuntimeError):
                field.main(['run'])
            self.assertEqual(self.actions, [('inspect',), ('stage',)]+([('first',)] if failure=='first' else []))


if __name__ == '__main__':
    unittest.main()
