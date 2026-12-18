"""Offline staging on Debian amd64 containers, using the signed field tools."""
from pathlib import Path
import importlib.util
import io
import subprocess as sp
import sys
import tarfile

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[2]
kit=Path(sys.argv[1]).resolve()


def module(home):
    spec=importlib.util.spec_from_file_location('field',home/'field.py')
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


old=module(ROOT/'artifacts/e029-vps')
new=module(kit)
info,_=new.verified()
docker=['docker','--host','unix://'+str(Path.home()/'.colima/mily-os-p0/docker.sock')]


def run(role, image, script, files, scripts):
    code,payload=new.remote(info,role,'check')
    scripts['stage']=code.split('/bin/bash manage.sh')[0]
    dest='/opt/mily-e031-'+role.lower()+'-'+info['hashes']['E031-'+role+'.tar.gz'][:16]
    marker='/opt/viteai-product' if role=='A' else '/opt/mily-os/e025'
    scripts['suite']=f'''set -euo pipefail
mkdir -p /run/systemd/system {marker}
root={dest}
bash stage < addon
bash stage < addon
if bash stage </dev/null 2>/dev/null; then exit 1; fi
touch "$root/extra"
if bash stage <addon 2>/dev/null; then exit 1; fi
unlink "$root/extra"
echo "PASS {role} signature, staging twice and altered content refusal"
'''+script
    cmd=[*docker,'run','--rm','--pull=never','-i','--network','none','--platform','linux/amd64',
         '--add-host','mily.midimily.com:127.0.0.1','--memory','1g','--user','0','--entrypoint','/bin/bash',
         image,'-ec','mkdir /tmp/e030; cd /tmp/e030; tar xf -; timeout 240 bash suite']
    with sp.Popen(cmd,stdin=sp.PIPE) as p:
        with tarfile.open(mode='w|',fileobj=p.stdin) as tar:
            for name,path in files.items():
                tar.add(path,arcname=name)
            for name,data in [('addon',payload),*((k,v.encode()) for k,v in scripts.items())]:
                f=tarfile.TarInfo(name)
                f.size=len(data)
                tar.addfile(f,io.BytesIO(data))
        p.stdin.close()
        if p.wait(timeout=260):
            raise SystemExit('Debian '+role+' smoke failed')


run('B','mily-kit-test:platform','test -r "$root/rotate.py"',{},{})

item,agent=old.verified('A')
run('A','mily-kit-test:collector',r'''
bash upload <agent
bash install
tar xzf receiver
base=/opt/mily-e029-a-'''+item['sha256'][:16]+r'''
(cd "$root"; sha256sum -c node.sha256)
install -d -o mily-collector -g mily-collector -m 0700 probe
cd probe
runuser -u mily-collector -- openssl req -x509 -newkey rsa:2048 -nodes -keyout key -out cert -days 1 -subj /CN=mily.midimily.com -addext subjectAltName=DNS:mily.midimily.com 2>/dev/null
runuser -u mily-collector -- env NODE_EXTRA_CA_CERTS="$PWD/cert" "$base/agent/bin/node" /tmp/e030/loopback.mjs "$root" "$base" e031
''',{'agent':agent,'receiver':old.verified('B')[1],'loopback.mjs':HERE.parent/'e030/loopback.mjs'},
    {'upload':old.remote('A','upload',[])[0],'install':old.remote('A','install',[])[0]})
