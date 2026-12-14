#!/usr/bin/env python3
"""Verify on host before executing any SDK binary; safe extraction and fixed GitHub downloads."""
import argparse, hashlib, json, os, pathlib, re, subprocess, tarfile, urllib.request

def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for data in iter(lambda: f.read(1024 * 1024), b''): h.update(data)
    return h.hexdigest()

def unpack(archive, destination):
    dest = pathlib.Path(destination)
    if dest.is_symlink() or dest.resolve() != dest.absolute() or not dest.is_dir() or any(dest.iterdir()):
        raise ValueError('Extraction requires an empty real directory')
    with tarfile.open(archive, 'r:gz') as tar:
        members = tar.getmembers()
        if len(members) > 12000 or sum(m.size for m in members) > 2 * 1024**3: raise ValueError('Archive exceeds budget')
        seen = set()
        for m in members:
            parts = m.name.rstrip('/').split('/')
            if not m.name or m.name.startswith('/') or any(p in ('', '.', '..') for p in parts) or '\\' in m.name or not (m.isdir() or m.isfile()) or m.name in seen:
                raise ValueError('Unsafe archive entry')
            seen.add(m.name)
        for m in members:
            target = dest / m.name
            if m.isdir(): target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open('xb') as f, tar.extractfile(m) as source:
                    for data in iter(lambda: source.read(1024 * 1024), b''): f.write(data)
                target.chmod(0o755 if m.mode & 0o111 else 0o644)

def verify_signature(data, signature, key):
    subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey',str(key),'-rawin','-in',str(data),'-sigfile',str(signature)],check=True,stdout=subprocess.DEVNULL)

def verify_tree(directory, key, lock):
    root = pathlib.Path(directory)
    if root.is_symlink() or root.resolve() != root.absolute(): raise ValueError('SDK must be a real absolute directory')
    verify_signature(root/'sdk.json',root/'sdk.json.sig',key)
    if digest(root/'sdk.json') != lock['manifestSha256']: raise ValueError('SDK manifest mismatch')
    m = json.loads((root/'sdk.json').read_text())
    if (m['format'],m['id'],m['arch'],m['debian']) != (1,lock['id'],'amd64','12'): raise ValueError('Unsupported SDK identity')
    actual = {}
    for p in root.rglob('*'):
        if p.is_symlink() or not (p.is_dir() or p.is_file()): raise ValueError('SDK links or special files refused')
        if p.is_file() and p.name not in ():
            name = p.relative_to(root).as_posix()
            if name not in ('sdk.json','sdk.json.sig'): actual[name] = digest(p)
    if actual != m['files']: raise ValueError('SDK file inventory or hash mismatch')

def read_lock(path, key):
    lock = json.loads(pathlib.Path(path).read_text())
    if lock.get('format') != 1 or lock.get('repository') != 'midimily/mily-os' or lock.get('arch') != 'amd64' or lock.get('debian') != '12': raise ValueError('Unsupported source lock')
    for field in ('asset','tag','id'):
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}',lock[field]): raise ValueError('Invalid asset identifier')
    for field in ('sha256','manifestSha256','publicKeyFingerprintSha256DER'):
        if not re.fullmatch('[a-f0-9]{64}',lock[field]): raise ValueError('Invalid digest')
    der = subprocess.check_output(['openssl','pkey','-pubin','-in',str(key),'-outform','DER'])
    if hashlib.sha256(der).hexdigest() != lock['publicKeyFingerprintSha256DER']: raise ValueError('Trusted key fingerprint mismatch')
    return lock

def fetch(url, target, limit):
    with urllib.request.urlopen(url,timeout=120) as response, target.open('xb') as f:
        if not response.url.startswith('https://'): raise ValueError('HTTPS required')
        size = 0
        for data in iter(lambda: response.read(1024 * 1024), b''):
            size += len(data)
            if size > limit: raise ValueError('Download exceeds budget')
            f.write(data)

def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest='operation',required=True)
    unpacker = commands.add_parser('unpack-input');unpacker.add_argument('archive');unpacker.add_argument('destination')
    for name in ('prepare','verify'):
        p=commands.add_parser(name);p.add_argument('lock');p.add_argument('key');p.add_argument('directory')
        if name=='prepare': p.add_argument('--archive',help='Local archive; detached .sig must be alongside it')
    args=parser.parse_args()
    if args.operation=='unpack-input': unpack(args.archive,args.destination);return
    key=pathlib.Path(args.key).resolve();lock=read_lock(args.lock,key);dest=pathlib.Path(args.directory).absolute()
    if args.operation=='verify': verify_tree(dest,key,lock);print('SDK verified');return
    if dest.exists() or dest.is_symlink(): raise ValueError('Choose a new destination; no overwrite')
    if dest.parent.resolve()!=dest.parent or not dest.parent.is_dir(): raise ValueError('Real existing parent required')
    dest.mkdir(mode=0o700)
    if args.archive:
        archive=pathlib.Path(args.archive).resolve();signature=pathlib.Path(str(archive)+'.sig')
    else:
        archive=dest/lock['asset'];signature=dest/(lock['asset']+'.sig')
        url='https://github.com/midimily/mily-os/releases/download/'+lock['tag']+'/'+lock['asset']
        fetch(url,archive,512*1024**2);fetch(url+'.sig',signature,4096)
    if digest(archive)!=lock['sha256']: raise ValueError('Archive digest mismatch')
    verify_signature(archive,signature,key)
    extracted=dest/'extracted';extracted.mkdir();unpack(archive,extracted)
    if sorted(p.name for p in extracted.iterdir())!=['mily-platform-sdk']: raise ValueError('Unexpected archive root')
    sdk=extracted/'mily-platform-sdk';verify_tree(sdk,key,lock)
    print(sdk)

if __name__=='__main__': main()
