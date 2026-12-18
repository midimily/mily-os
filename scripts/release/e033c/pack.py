"""Offline, allowlisted observer and resource sampler. No installation or network."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root=Path(__file__).resolve().parents[3]
files=[
    'deploy/e033c/mily-observer.service','scripts/platform-observer.mjs','scripts/lib/foundation.mjs',
    'p0/platform/observer.mjs','p0/platform/notifications.mjs','p0/platform/private-file.mjs',
    'p0/platform/self-check.mjs','tools/monitoring-kit/input.mjs','scripts/release/e033c/trend.py',
    'scripts/platform-channels.mjs','docs/p0/E033C_OPERATIONS.md'
]
payload={name:(root/name).read_bytes() for name in files}
payload['SHA256SUMS']=''.join(f'{sha256(data).hexdigest()}  {name}\n' for name,data in payload.items()).encode()
out=BytesIO()
with ZipFile(out,'w') as archive:
    for name,data in payload.items():
        info=ZipInfo('e033c-ops/'+name)
        info.external_attr=0o100644<<16
        archive.writestr(info,data,compress_type=ZIP_DEFLATED)
data=out.getvalue()
digest=sha256(data).hexdigest()
target=root/'artifacts'/('mily-os-e033c-ops-preview-'+digest[:12]+'.zip')
target.parent.mkdir(exist_ok=True)
if target.exists():
    if target.is_symlink() or target.read_bytes()!=data:
        raise ValueError('Unexpected existing archive')
else:
    with target.open('xb') as f:
        f.write(data)
print(target.name,digest)
