import importlib.util
from pathlib import Path
import unittest


def module(path):
    spec=importlib.util.spec_from_file_location('fixture',path)
    result=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


here=Path(__file__).resolve().parent
cli=module(here/'operator.py')
upgrade=module(cli.ROOT/'artifacts/e048-platform/E048/upgrade.py')


class Continuity(unittest.TestCase):
    def test_registry(self):
        data=dict(production='configured',revision='1.0.0',generation=2,committedAt=11,issuedAt=10,expiresAt=999)
        self.assertTrue(upgrade.same_production(data,dict(data,used=2)))
        self.assertTrue(upgrade.same_production(data,dict(data,production='expired')))
        for patch in (dict(production='revoked'),dict(generation=3),dict(issuedAt=99),dict(expiresAt=1001)):
            self.assertFalse(upgrade.same_production(data,dict(data,**patch)))
        self.assertFalse(upgrade.same_production(dict(data,production='expired'),data))

    def test_projections(self):
        pilot=dict(production='configured',revision='1.0.0',issuedAt=100,committedAt=102,
                   expiresAt=1000,generation=2,used=1,remaining=319,lastReceivedMs=90,planRevision='private')
        records=[dict(activeRelease=cli.RELEASE,pageDigestVerified=True),
                 dict(production=dict(scope='vite-ai/production',hostRows=2,applicationRows=2)),
                 dict(resources=dict(test='configured',revision='1.2.0')),dict(pilot=pilot)]
        self.assertFalse(cli.project(records,500)['receivedAfterRotation'])
        pilot['lastReceivedMs']=120
        result=cli.project(records,500)
        self.assertTrue(result['receivedAfterRotation'])
        self.assertNotIn('private',str(result))
        records[0]['pageDigestVerified']=False
        with self.assertRaises(ValueError):
            cli.project(records,500)


if __name__=='__main__':
    unittest.main()
