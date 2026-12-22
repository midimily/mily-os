"""Build a reproducible source handoff and test the exact archive offline."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[3]
DOC = 'docs/integration/e049/'
MOD = 'tools/monitoring-kit/'
FILES = ([DOC + name for name in ('README.md', 'manifest.json', 'bot-delivery.sample.json', 'smoke.mjs')]
         + [MOD + name + '.mjs' for name in ('input', 'contract', 'bot-source', 'bot-reader',
                                              'bot-queue', 'bot-grant', 'bot-sender')]
         + [MOD + 'schema/' + name + '.v1.json' for name in ('manifest', 'ratio', 'task')])


def sha(data):
    return hashlib.sha256(data).hexdigest()


def build():
    archive = ROOT / 'artifacts/vite-ai-e049-bot-kit.zip'
    archive.parent.mkdir(exist_ok=True)
    files = {}
    for name in FILES:
        path = ROOT / name
        if path.resolve() != path or not path.is_file():
            raise ValueError(name)
        files[name] = path.read_bytes()
    files['README.md'] = ('# vite-ai · 企微机器人自动通知监控\n\n'
                          '先读[接入说明](docs/integration/e049/README.md)。仅含源码和离线样例。\n').encode()
    files['SHA256SUMS'] = ''.join(f'{sha(data)}  {name}\n' for name, data in sorted(files.items())).encode()
    with tempfile.TemporaryDirectory(dir=archive.parent) as work:
        staged = Path(work) / archive.name
        with zipfile.ZipFile(staged, 'x') as z:
            for name, data in sorted(files.items()):
                z.writestr(zipfile.ZipInfo(name), data, compress_type=zipfile.ZIP_DEFLATED)
        with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(staged) as z:
            if z.namelist() != sorted(files):
                raise ValueError('kit file list')
            z.extractall(tmp)
            for name, expected in files.items():
                if (Path(tmp) / name).read_bytes() != expected:
                    raise ValueError(name)
            subprocess.run(['node', DOC + 'smoke.mjs'], cwd=tmp, check=True, timeout=30)
        os.replace(staged, archive)
    print(archive.relative_to(ROOT), sha(archive.read_bytes()))


if __name__ == '__main__':
    build()
