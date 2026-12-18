import importlib.util
from pathlib import Path
import tempfile
import unittest

spec=importlib.util.spec_from_file_location('trend',Path(__file__).with_name('trend.py'))
trend=importlib.util.module_from_spec(spec)
spec.loader.exec_module(trend)


class TrendTest(unittest.TestCase):
    def test_memory_and_cpu(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)
            for name,content in [('memory.current','10485760'),('memory.swap.current','0'),('pids.current','2'),
                                 ('cpu.stat','usage_usec 42'),('memory.events','oom 0\noom_kill 0\nhigh 1\nmax 0'),
                                 ('meminfo','MemAvailable: 2048 kB\nSwapFree: 0 kB')]:
                (path/name).write_text(content)
            _,row=trend.sample(path,path/'meminfo')
            later=dict(row,at=row['at']+60,cpuUsec=600042,current=12582912,memoryHigh=2)
            result=trend.summarize([row,later])
            self.assertEqual(result['cpuOneCoreMeanPct'],1)
            self.assertEqual(result['currentWindowDeltaMiB'],2)
            self.assertEqual(result['minAvailableMiB'],2)
            self.assertEqual(result['eventDeltas']['memoryHigh'],1)
            for change in [dict(at=row['at']+90),dict(at=row['at']),dict(restart=True),dict(cpuUsec=0)]:
                self.assertEqual(trend.summarize([row,{**later,**change}])['state'],'discontinuous')
            self.assertEqual(trend.summarize([row])['state'],'insufficient_samples')
            (path/'pids.current').write_text('0')
            with self.assertRaises(ValueError):
                trend.sample(path,path/'meminfo')


if __name__=='__main__':
    unittest.main()
