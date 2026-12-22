"""Offline split-stream and release binding checks on the operator Mac."""
import json
from pathlib import Path
import runpy
import unittest

HERE = Path(__file__).resolve().parent
field = runpy.run_path(str(HERE.parent / 'alpha/field.py'))
operator = runpy.run_path(str(HERE / 'operator.py'))
release = operator['RELEASE']
robot = dict(state='configured', generation=1, issuedAt=100, expiresAt=5000, lastReceivedMs=300)


def output(version, extra):
    rows = [{}, {}, {'activeRelease': version}, {}, *extra, {'pilot': {}}, *[{}]*7]
    return b'\n'.join(json.dumps(row).encode() for row in rows)


class ReleaseChecks(unittest.TestCase):
    def test_shape(self):
        baseline, edition = field['normalize'](output(release, [{'robot': robot}]))
        self.assertEqual(edition, release)
        self.assertEqual(baseline, output(release, []))
        older = output(field['SCHEDULE'], [])
        self.assertEqual(field['normalize'](older)[0], older)
        for raw in (output(field['SCHEDULE'], [{'robot': robot}]), output(release, []),
                    output(release, [{'pilot': {}}]),
                    output(release, [{'robot': dict(robot, generation=False)}])):
            with self.assertRaises(ValueError):
                field['normalize'](raw)

    def test_projection(self):
        rows = [{'activeRelease': release, 'pageDigestVerified': True},
                {'production': dict(scope='vite-ai/production', hostRows=8, applicationRows=8)},
                {'resources': dict(test='configured', revision='1.2.0')},
                {'pilot': dict(production='absent')}, {'robot': robot},
                {'backupVerified': True}, {'usage': dict(timer='active', snapshot='readable')},
                dict(scope='vite-ai/production', timer=True, state='ranked', observedAt=350)]
        result = operator['project'](rows, 450, release)
        self.assertEqual(result['robot']['lastReceivedMs'], 300)
        self.assertNotIn('lastReceivedMs', result)
        self.assertTrue(result['backupVerified'] and result['usageReadable'] and result['aiTimer'])
        rows[1]['production']['scope'] = 'vite-ai/test'
        with self.assertRaises(ValueError):
            operator['project'](rows, 450, release)
        with self.assertRaises(ValueError):
            operator['project'](rows, 450, field['SCHEDULE'])

    def test_signed_maintenance_kit(self):
        api = runpy.run_path(str(HERE.parent / 'e049/activate.py'))
        api['use_dashboard']()
        prefix, payload = api['verified']()
        self.assertIn(release, prefix)
        self.assertNotIn('owner.mjs', payload)
        self.assertEqual(field['select'](release)[1]['sha256'], operator['ARCHIVE'])


if __name__ == '__main__':
    unittest.main()
