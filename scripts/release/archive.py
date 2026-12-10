"""Portable tar.gz without host ownership, timestamps, or macOS xattrs."""
import gzip,pathlib,sys,tarfile
parent,name,target=sys.argv[1:]
source=pathlib.Path(parent)/name
if not source.is_dir() or source.is_symlink():raise ValueError('Expected package directory')
def normalize(info):
    if not (info.isfile() or info.isdir()):raise ValueError('Only regular files and directories allowed')
    info.uid=info.gid=0;info.uname=info.gname='';info.mtime=0;info.pax_headers={}
    return info
with open(target,'xb') as raw:
    with gzip.GzipFile(filename='',mode='wb',fileobj=raw,mtime=0) as gz:
        with tarfile.open(fileobj=gz,mode='w',format=tarfile.USTAR_FORMAT,dereference=True) as tar:
            tar.add(source,arcname=name,filter=normalize)
