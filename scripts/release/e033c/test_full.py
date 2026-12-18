import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location('full',Path(__file__).with_name('full.py'))
full=importlib.util.module_from_spec(spec)
spec.loader.exec_module(full)


def view(lag):
    rows=[dict(checkId=k,receivedAt=1797493884420,reason='clock_skew' if lag else 'fresh')
          for k in ('cpu','memory','disk','inode','uptime')]
    rows.append(dict(checkId='service',reason='fresh',receivedAt=1797493884171))
    return dict(checks=rows,health='unknown',evaluatedAt=1797493884420-lag,
                coverage=dict(fresh=1 if lag else 6,failed=0))


class Readback(unittest.TestCase):
    def test_transient_recheck_only(self):
        reads=iter([view(248),view(0)])
        delays=[]
        full.verify_overview(lambda:next(reads),41,delays.append)
        self.assertEqual(delays,[0.348])

    def test_persistent_and_other_gaps_still_fail(self):
        for lag in [248,5001]:
            delays=[]
            with self.assertRaises(AssertionError):
                full.verify_overview(lambda:view(lag),41,delays.append)
            self.assertEqual(len(delays),int(lag<=5000))
        for reason in ['expired','missing','clock_skew']:
            v=view(0)
            v['checks'][0]['reason']=reason
            with self.assertRaises(AssertionError):
                full.verify_overview(lambda:v,41,self.fail)


if __name__=='__main__':
    unittest.main()
