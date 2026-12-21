"""Local tests for E045 package review. Read two pinned Debian files as data only."""
from pathlib import Path
import stat
import sys
import tempfile
import unittest
import warnings
from zipfile import ZipFile, ZipInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
import inventory as inv


class DeliveryTest(unittest.TestCase):
    def test_only_declared_regular_files(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root).resolve() / 'candidate'
            folder.mkdir()
            names = {'alpha', 'beta'}
            for name in names:
                (folder/name).write_bytes(b'data')

            def check(label, body=b'data', kind=stat.S_IFREG):
                with ZipFile(folder.with_suffix('.zip'), 'w') as z:
                    z.writestr('candidate/alpha', b'data')
                    entry = ZipInfo(label)
                    entry.external_attr = (kind | 0o644) << 16
                    with warnings.catch_warnings():
                        warnings.simplefilter('ignore', UserWarning)
                        z.writestr(entry, body)
                return inv.match_zip(folder,names)[1]

            self.assertEqual(set(check('candidate/beta')), names)
            for label in ('candidate/alpha','candidate/../beta','candidate/extra','/candidate/beta'):
                with self.subTest(label=label), self.assertRaises(ValueError):
                    check(label)
            with self.assertRaises(ValueError):
                check('candidate/beta', b'changed')
            with self.assertRaises(ValueError):
                check('candidate/beta', kind=stat.S_IFLNK)

    @classmethod
    def setUpClass(cls):
        def pinned(name, digest):
            raw = inv.bounded(inv.SENDER/name)
            inv.require(inv.sha(raw)==digest)
            return inv.deb(raw)
        cls.old = pinned('viteai-e039-v1.8/viteai-e039_1.8.0-1_amd64.deb',
                         'd3e49b577222ff434620cf1cdf26970f1fddfc275adb98c40b31fa821abe5194')
        cls.new = pinned('viteai-e039-v1.8.1/viteai-e039_1.8.1-1_amd64.deb',
                         '0f7bfb1cb3900f6e2c2c33238dc48f6a72d9caf5b847d849c031159c5d48e40c')
        cls.test_pin = inv.sha(cls.old[inv.BASE+'operator.pem'][3])
        cls.prod_pin = inv.sha(cls.new[inv.BASE+'operator.pem'][3])

    def compare(self, new):
        return inv.compare(self.old, new, self.test_pin, self.prod_pin)

    def test_package_files(self):
        self.assertEqual(self.compare(self.new), ['binding.py','control','operator.pem'])
        for name in ['./postinst','./prerm',inv.SYSTEMD+'timer',inv.SYSTEMD+'service',
                     inv.BASE+'wechat.sql',inv.BASE+'binding.py','./control']:
            row = self.new[name]
            with self.subTest(file=name), self.assertRaises(ValueError):
                self.compare({**self.new,name:(*row[:3],row[3]+b' ')})
        with self.assertRaises(ValueError):
            self.compare({**self.new,'./extra':self.new['./prerm']})

    def test_permissions_and_issuer(self):
        for name in self.new:
            mode,*rest = self.new[name]
            with self.subTest(file=name), self.assertRaises(ValueError):
                self.compare({**self.new,name:(mode ^ 2,*rest)})
        for name in (inv.BASE+'operator.pem',inv.BASE+'binding.py'):
            with self.subTest(file=name), self.assertRaises(ValueError):
                self.compare({**self.new,name:self.old[name]})


if __name__ == '__main__':
    unittest.main()
