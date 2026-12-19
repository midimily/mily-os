"""Assemble the offline developer preview. Only the reviewed files below are shipped."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
NAME = 'mily-monitoring-onboard'
SOURCE = ROOT / 'tools' / 'skills' / NAME
FILES = ('SKILL.md', 'agents/openai.yaml', 'references/contract.md', 'scripts/starter.mjs',
         'assets/runtime.json', 'assets/reporter.mjs', 'assets/reporter.test.mjs', 'assets/verify.mjs')


def read(base, name):
    path = base / name
    if path.resolve() != path or not path.is_file():
        raise ValueError('invalid_skill_source')
    return path.read_bytes()


def build():
    files = {name: read(SOURCE, name) for name in FILES}
    runtime = json.loads(files['assets/runtime.json'])
    expected = ['p0/identity/policy.mjs', 'p0/collector/application-protocol.mjs']
    expected += ['tools/monitoring-kit/' + name for name in (
        'batch.mjs', 'contract.mjs', 'exchange.mjs', 'input.mjs', 'review.mjs',
        'schema/manifest.v1.json', 'schema/task.v1.json', 'schema/ratio.v1.json')]
    if runtime != expected:
        raise ValueError('review_runtime_dependencies')
    for name in runtime:
        files['assets/runtime/' + name] = read(ROOT, name)
    files['SHA256SUMS'] = ''.join(f'{sha256(data).hexdigest()}  {name}\n'
                                  for name, data in sorted(files.items())).encode()
    output = BytesIO()
    with ZipFile(output, 'w') as archive:
        for name, data in sorted(files.items()):
            info = ZipInfo(NAME + '/' + name)
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED)
    return output.getvalue()


if __name__ == '__main__':
    if len(sys.argv) > 2:
        raise SystemExit('Usage: pack-onboard.py [output-directory]')
    target = Path(sys.argv[1]) if len(sys.argv) == 2 else ROOT / 'artifacts' / 'e040-onboard'
    target.mkdir(parents=True, exist_ok=True)
    data = build()
    digest = sha256(data).hexdigest()
    filename = NAME + '-e040-preview-' + digest[:12] + '.zip'
    for name, payload in [(filename, data), (filename + '.sha256', f'{digest}  {filename}\n'.encode())]:
        path = target / name
        try:
            with path.open('xb') as dest:
                dest.write(payload)
        except FileExistsError:
            if path.is_symlink() or path.read_bytes() != payload:
                raise ValueError('existing_artifact_mismatch')
    print(json.dumps(dict(preview=True, signed=False, file=filename, sha256=digest)))
