import {realpathSync,openSync,fstatSync,readFileSync,closeSync,constants} from 'node:fs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';

export function readPrivate(file) {
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const s=fstatSync(fd);
    // LoadCredential may be a root-owned 0440 file with an ACL granting
    // just the service user read access. Only this fixed systemd path qualifies.
    const dir='/run/credentials/mily-observer.service';
    const credential=process.platform==='linux'&&file===dir+'/channels'&&
      process.env.CREDENTIALS_DIRECTORY===dir&&realpathSync(file)===file&&
      s.uid===0&&s.gid===0&&(s.mode&0o777)===0o440;
    const owned=s.uid===process.getuid()&&!(s.mode&0o077);
    if(!s.isFile()||s.size>4096||s.nlink!==1||!(owned||credential))
      throw Error('unsafe_credentials');
    return parseJson(readFileSync(fd));
  } finally {closeSync(fd);}
}
