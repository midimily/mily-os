"""Check the exact transported ZIP and every installed member before loading peer code."""
import hashlib
import os
import shutil
import stat
import subprocess
import zipfile
from pathlib import Path

PUBLIC_DER='9f536a5b51d4577b72954322b536b90cd3fb8809c8c150325f17c4686bd7a414'
REVIEW_ZIP='690a38d05811dee2b7467a133b6a775b630f6f64e24b03b159b54fd960a9c048'
ALPHA_ZIP='b2f586745a677d88a943743b18af5d62c94c3fac23cca94941c3b727d009bdb0'


def require(ok):
    if not ok:
        raise ValueError('unexpected signed handoff')


def private_file(path):
    s=path.lstat()
    require(path.resolve(strict=True)==path and stat.S_ISREG(s.st_mode) and s.st_nlink==1
            and s.st_uid==os.getuid() and not s.st_mode & 0o022 and 0<s.st_size<=131072)
    return path.read_bytes()


def verify_kit(directory, pin):
    archive=directory.with_name(directory.name+'.zip')
    require(directory.resolve(strict=True)==directory and directory.stat().st_uid==os.getuid()
            and not directory.stat().st_mode & 0o022 and hashlib.sha256(private_file(archive)).hexdigest()==pin)
    with zipfile.ZipFile(archive) as zip_file:
        files=zip_file.infolist()
        require(len(files)==len(set(zip_file.namelist()))==13)
        for member in files:
            name=Path(member.filename).name
            require(member.filename==directory.name+'/'+name and not member.is_dir()
                    and 0<member.file_size<=131072 and zip_file.read(member)==private_file(directory/name))
        allowed={Path(m.filename).name for m in files}
    # Do not allow extra Python packages to shadow any signed imports.
    require(all(p.name in allowed or p.name=='observations' and p.is_dir() and not p.is_symlink()
                for p in directory.iterdir()))
    ssl='/opt/homebrew/opt/openssl@3/bin/openssl'
    if not Path(ssl).is_file():
        ssl=shutil.which('openssl')
    key=directory/'test-public.pem'
    der=subprocess.check_output([ssl,'pkey','-pubin','-in',key,'-outform','DER'])
    require(hashlib.sha256(der).hexdigest()==PUBLIC_DER)
    sums=directory/'SHA256SUMS'
    subprocess.run([ssl,'pkeyutl','-verify','-pubin','-inkey',key,'-rawin','-in',sums,
                    '-sigfile',directory/'SHA256SUMS.sig'],check=True,stdout=subprocess.DEVNULL)
    remaining=allowed-{'SHA256SUMS','SHA256SUMS.sig'}
    for line in sums.read_text().splitlines():
        digest,name=line.split('  ')
        require(name in remaining and hashlib.sha256(private_file(directory/name)).hexdigest()==digest)
        remaining.remove(name)
    require(not remaining)
