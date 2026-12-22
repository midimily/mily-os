"""Metadata only. fd 3 is the open systemd credential descriptor, never its contents."""
import os
import stat
import struct
import sys


def allowed(uid, info, readonly, acl):
    # Linux POSIX ACL xattr v2. No group, other or additional named users.
    none=0xffffffff
    expected=struct.pack('<I',2)+b''.join(struct.pack('<HHI',*entry) for entry in (
        (1,4,none), (2,4,uid), (4,0,none), (16,4,none), (32,0,none)))
    return (uid>0 and readonly and stat.S_ISREG(info.st_mode) and info.st_nlink==1
            and info.st_uid==0 and stat.S_IMODE(info.st_mode)==0o440 and acl==expected)


if __name__=='__main__':
    if not allowed(os.getuid(),os.fstat(3),os.fstatvfs(3).f_flag & os.ST_RDONLY,
                   os.getxattr(3,'system.posix_acl_access')):
        sys.exit(78)
