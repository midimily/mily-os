"""Read three bounded, regular files from the already authenticated ViteAI Debian archive."""
import base64
import io
import json
import sys
import tarfile


def require(ok):
    if not ok:
        raise ValueError('unexpected_deb_layout')


def read(blob):
    buf = io.BytesIO(blob)
    require(buf.read(8)==b'!<arch>\n')
    for name in ('debian-binary','control.tar.gz','data.tar.gz'):
        header = buf.read(60)
        require(header[:16].rstrip()==name.encode()+b'/' and header[58:]==b'`\n')
        length = int(header[48:58])
        require(0<length<=1024*1024)
        part = buf.read(length)
        require(len(part)==length and (length%2==0 or buf.read(1)==b'\n'))
        if name=='debian-binary':
            require(part==b'2.0\n')
    require(not buf.read(1))
    allow = {'./usr/lib/viteai-v17/'+n:n for n in ('agent.py','sources.py','manifest.json')}
    result = {}
    with tarfile.open(fileobj=io.BytesIO(part),mode='r:gz') as tar:
        for entry in tar:
            if entry.name in allow:
                name = allow[entry.name]
                require(name not in result and entry.isfile() and 0<entry.size<=65536)
                result[name] = base64.b64encode(tar.extractfile(entry).read()).decode('ascii')
    require(len(result)==len(allow))
    return result


if __name__=='__main__':
    print(json.dumps(read(sys.stdin.buffer.read(1024*1024+1))))
