"""Build a reproducible, narrowly pinned E049 service credential compatibility change."""
import json
from pathlib import Path
import runpy
import subprocess as sp
from review import ROOT,BASE,NAME,DEB,PINS,verify,require,sha,read,members

HERE=Path(__file__).resolve().parent
MAIN='/usr/lib/viteai-e049/main.mjs'
ORIGINAL='1599881dceff11643d0fb5207c828cd4f6a34ec280d0edee2acc95cec1b2b63a'
PATCHED='5e65c28b8d18ba73968ec7c4c3fd39d69069e20523ddbb5fdcdb0df29c0bc1e6'
IMPORT="import {openSync,fstatSync,closeSync,constants} from 'node:fs';\n"


def build():
    verify()
    deb=read(BASE/NAME/DEB)
    require(sha(deb)==PINS[DEB])
    parts=runpy.run_path(str(ROOT/'scripts/release/e039/read-deb.py'))['parts'](deb)
    files=members(parts['data.tar.gz'])
    old=files['.'+MAIN]
    require(sha(old)==ORIGINAL)
    acl=read(HERE/'credential-fd.py').decode()
    compile(acl,'credential-fd.py','exec')
    secret=read(HERE/'secret.js.in').decode().replace('@CHECK_ACL@',json.dumps(acl))
    src=old.decode()
    start=src.index('function secret(name)')
    stop=src.index('function credentials()')
    new=(IMPORT+src[:start]+secret+src[stop:]).encode()
    sp.run(['node','--input-type=module','--check'],input=new,check=True)
    probe=IMPORT+"""import {readFileSync,realpathSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
const demand=v=>{if(!v)throw Error('probe')};
const live=true,base=process.env.CREDENTIALS_DIRECTORY;
"""+secret+"""demand(secret('probe').length>0);console.log('verified');"""
    others={k[1:]:sha(v) for k,v in files.items() if k!='.'+MAIN}
    return old,new,probe,others


def checked():
    old,new,probe,others=build()
    require(sha(new)==PATCHED)
    return old,new,probe,others


def install_check(original):
    pattern=ORIGINAL+'  '+MAIN+'\n'
    require(original.count(pattern)==1)
    return original.replace(pattern,'')+f"""
d=$(sha256sum {MAIN} | cut -d' ' -f1)
test "$d" = "{ORIGINAL}" || test "$d" = "{PATCHED}"
"""
