"""Verify the Linux install layout and all archived bytes without extracting files."""
import hashlib
import pathlib
import sys
import tarfile


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check_archive(directory, target):
    allowed = {}
    for line in (directory / 'SHA256SUMS').read_text().splitlines():
        digest, path = line.split('  ', 1)
        require(path not in allowed, 'Duplicate inventory entry')
        allowed[path] = digest
    for path in ('SHA256SUMS', 'SHA256SUMS.sig'):
        allowed[path] = hashlib.sha256((directory / path).read_bytes()).hexdigest()
    folders = {'E025'}
    for path in allowed:
        folders.update(str(p) for p in (pathlib.PurePosixPath('E025') / path).parents if str(p) != '.')
    with tarfile.open(target, 'r|gz') as archive:
        for member in archive:
            require(member.uid == member.gid == 0, 'Unexpected tar ownership')
            if member.isdir():
                require(member.name in folders and member.mode == 0o755, 'Invalid directory: ' + member.name)
                folders.remove(member.name)
                continue
            require(member.isfile() and member.name.startswith('E025/'), 'Invalid archive member')
            name = member.name[5:]
            require(name in allowed, 'Unlisted or duplicate archive member: ' + member.name)
            executable = name in ('bin/node', 'bin/workerd') or ('/' not in name and name.endswith('.py'))
            require(member.mode == (0o755 if executable else 0o644), 'Unexpected mode: ' + name)
            digest = hashlib.sha256()
            with archive.extractfile(member) as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            require(digest.hexdigest() == allowed.pop(name), 'Archive checksum mismatch: ' + name)
    require(not folders and not allowed, 'Incomplete archive')


if __name__ == '__main__':
    check_archive(pathlib.Path(sys.argv[1]), sys.argv[2])
