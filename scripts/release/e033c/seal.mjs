// Private, bounded cold archive. Never expose unauthenticated plaintext to the extractor.
import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync, lstatSync} from 'node:fs';
const header=Buffer.from('MILY-COLD-01');
export function seal(data,key) {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(header);
  return Buffer.concat([header,iv,cipher.update(data),cipher.final(),cipher.getAuthTag()]);
}
export function open(bytes,key) {
  const offset=header.length;
  if(bytes.length<=offset+28 || !header.equals(bytes.subarray(0,offset))) throw Error('invalid_archive');
  const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(offset,offset+12));
  decipher.setAAD(header);
  decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(offset+12,-16)),decipher.final()]);
}
if(import.meta.url===new URL('file:///lab/seal.mjs').href) {
  const [action,source,target]=process.argv.slice(2);
  const stat=lstatSync(source);
  if(!stat.isFile()||stat.size>32*1024**2||!['seal','open'].includes(action)) throw Error('invalid_input');
  const key=readFileSync(0);
  writeFileSync(target,(action==='seal'?seal:open)(readFileSync(source),key),{mode:0o600,flag:'wx'});
}
