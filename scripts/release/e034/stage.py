"""Exercise the exact upload command in a disposable, networkless Debian 12 filesystem."""
import importlib.util
import io
from pathlib import Path
import secrets
import subprocess as sp
import sys
import tarfile

root=Path(__file__).resolve().parents[3]
folder=Path(sys.argv[1]).resolve()
spec=importlib.util.spec_from_file_location('field',folder/'field.py')
field=importlib.util.module_from_spec(spec)
spec.loader.exec_module(field)
info,_=field.verified()
test=r'''set -euo pipefail
mkdir -p /opt/mily-os/e025 /run/systemd/system
cp base /opt/mily-os/e025/SHA256SUMS
reject(){ if "$@" >/dev/null 2>&1; then echo 'Unexpected success'; exit 1; fi; }
reject bash upload < /dev/null
bash upload < bundle
bash upload < bundle
# Independently check the installed tree before tampering.
(cd "$dest" && sha256sum --check --strict SHA256SUMS >/dev/null)
test -r "$dest/core.py" && test -r "$dest/control.mjs"

test -f "$dest/app/server.mjs"
tar --no-same-owner -xzf previous
tar --no-same-owner -xzf rotation
tar --no-same-owner -xzf billing
mv E041 /opt/mily-os/e041-d28893078c0d57e2c3b3dc33
mv E038 /opt/mily-os/e038-d7ab1f6d10314276799f3974
mv E031-B /opt/mily-e031-b-5486ce7f37c79a6f
python3 -I -B - "$dest" <<'PYCODE'
from pathlib import Path
import importlib.util
import sys
spec=importlib.util.spec_from_file_location('upgrade', Path(sys.argv[1])/'upgrade.py')
u=importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)
u.verify_tree(u.PREVIOUS,u.PRIOR_SUMS)
u.verify_tree(u.E041,u.E041_SUMS)
assert u.digest(u.E041/'usage.py')==u.digest(u.HERE/'usage.py')
u.core.UNIT=Path('/etc/systemd/system/test.service')
u.core.UNIT.parent.mkdir(exist_ok=True,parents=True)
for unit,body in u.usage_units().items():
    unit.write_text(body.replace(u.HERE.name,u.E041.name))
assert all(unit.read_text()==body for unit,body in u.usage_units().items())
print('PASS E041-B inventory and existing projection reuse')
u.verify_tree(u.ROTATOR,u.ROTATE_SUMS)
for path in (u.PREVIOUS/'app/app.js',u.ROTATOR/'rotate.py'):
    path.write_bytes(b'changed')
    try:
        u.verify_tree(u.PREVIOUS,u.PRIOR_SUMS) if path.suffix=='.js' else u.verify_tree(u.ROTATOR,u.ROTATE_SUMS)
    except RuntimeError as e:
        assert 'Changed release input' in str(e)
    else:
        raise RuntimeError('accepted a modified prerequisite')
print('PASS signed E038 and E031-B inventories and refusal of modified prerequisites')
PYCODE
cp "$dest/app/app.js" original
echo tamper >> "$dest/app/app.js"
reject bash upload < bundle
cp original "$dest/app/app.js"
touch "$dest/extra"
reject bash upload < bundle
unlink "$dest/extra"
chmod o+w "$dest/upgrade.py"
reject bash upload < bundle
chmod o-w "$dest/upgrade.py"
ln -s /dev/null "$dest/symlink"
reject bash upload < bundle
unlink "$dest/symlink"
echo tamper >> /opt/mily-os/e025/SHA256SUMS
reject bash upload < bundle
echo 'PASS duplicate stage, missing archive, changed app, extra file, writable tool, symlink and wrong base'
'''
docker=['docker','--host','unix://'+str(Path.home()/'.colima/mily-os-p0/docker.sock')]
name='e034-stage-'+secrets.token_hex(6)
cmd=[*docker,'run','--rm','--name',name,'--pull=never','-i','--network=none','--platform=linux/amd64',
     '--user=0:0','--memory=512m','--cpus=1','--pids-limit=128','--security-opt=no-new-privileges','--entrypoint=/bin/bash',
     'sha256:e2cefe50236665fd18c2132a1ee1e9fe9154ddb2f1a56edabc93c935ead939c6','-ec',
     'cd /tmp; tar xf -; bash suite']
with sp.Popen(cmd,stdin=sp.PIPE) as proc:
    try:
        with tarfile.open(mode='w|',fileobj=proc.stdin) as tar:
            tar.add(folder/field.ARCHIVE,arcname='bundle')
            tar.add(root/'artifacts/e031-continuous/E031-B.tar.gz',arcname='rotation')
            tar.add(root/'artifacts/e041-platform/mily-os-platform_0.1.0-alpha.1-test.e041_debian12_amd64.tar.gz',arcname='billing')
            tar.add(root/'artifacts/e038-platform/mily-os-platform_0.1.0-alpha.1-test.e038_debian12_amd64.tar.gz',arcname='previous')
            tar.add(root/'artifacts/e025-direct/E025/SHA256SUMS',arcname='base')
            for name_,code in [('upload',field.remote('upload',info)),('suite','dest=/opt/mily-os/'+info['releaseId']+'\n'+test)]:
                data=code.encode()
                member=tarfile.TarInfo(name_)
                member.size=len(data)
                tar.addfile(member,io.BytesIO(data))
        proc.stdin.close()
        if proc.wait(timeout=90)!=0:
            sys.exit('Debian upload test failed')
    finally:
        if proc.poll() is None:
            sp.run([*docker,'rm','-f',name],stdout=sp.DEVNULL)
            proc.wait()
