// All bytes are pinned by the invitation. No path supplied by a browser is opened.
import {crc32} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdirSync,writeFileSync} from 'node:fs';
import {bytes,filename,receiver,roles,verifyBundle} from '../../tools/beta-kit/verify.mjs';
import {digest} from '../platform/activation.mjs';

const paths=['release.json',...roles.map(filename)].flatMap(name=>[name,name+'.sig']);
const bundle='mily-os-invitation.zip';
const all=['verify.mjs','verify.pem',...paths];

// A fixed list of already signed archives. STORE keeps the guest independent
// of Python and preserves each signed byte. All names are ASCII constants.
function invitationZip(entries){
  const body=[],directory=[];
  let offset=0;
  for(const [name,content] of entries){
    const path=Buffer.from(name,'ascii');
    const local=Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20,4);
    local.writeUInt16LE(33,12); // DOS date 1980-01-01
    local.writeUInt32LE(crc32(content),14);
    local.writeUInt32LE(content.length,18);
    local.writeUInt32LE(content.length,22);
    local.writeUInt16LE(path.length,26);
    const central=Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x0314,4);
    local.copy(central,6,4,30);
    central.writeUInt32LE(0o100600*65536,38);
    central.writeUInt32LE(offset,42);
    body.push(local,path,content);
    directory.push(central,path);
    offset+=local.length+path.length+content.length;
  }
  const index=Buffer.concat(directory),end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length,8);
  end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(index.length,12);
  end.writeUInt32LE(offset,16);
  if(offset+index.length+end.length>2097152)throw Error('oversized_invitation');
  return Buffer.concat([...body,index,end]);
}

export function checkPackages(candidate,keySha256){
  const key=join(candidate,'trust/verify.pem'),release=join(candidate,'release');
  if(digest(bytes(key))!==keySha256||digest(bytes(join(candidate,'verify.mjs')))!==digest(bytes(
    fileURLToPath(new URL('../../tools/beta-kit/verify.mjs',import.meta.url)))))throw Error('kit_trust_mismatch');
  let expiresAt=Infinity;
  for(const role of roles)expiresAt=Math.min(expiresAt,verifyBundle(release,key,role,receiver).record.expiresAt);
  return expiresAt;
}
export function stagePackages(candidate,dir,keySha256){
  const key=join(candidate,'trust/verify.pem'),release=join(candidate,'release');
  checkPackages(candidate,keySha256);
  mkdirSync(dir,{mode:0o700});
  const hashes={},entries=[];
  for(const name of all){
    const input=name==='verify.pem'?key:name==='verify.mjs'?join(candidate,name):join(release,name);
    const data=bytes(input,2097152);
    writeFileSync(join(dir,name),data,{mode:0o600,flag:'wx'});
    hashes[name]=digest(data);
    const prefix=name==='verify.mjs'?'':name==='verify.pem'?'trust/':'release/';
    entries.push([prefix+name,data]);
  }
  // The outer container is a convenience download. Every inner role must
  // still be verified against an independently trusted key before extraction.
  const outer=invitationZip(entries);
  writeFileSync(join(dir,bundle),outer,{mode:0o600,flag:'wx'});
  hashes[bundle]=digest(outer);
  if(hashes['verify.pem']!==keySha256||hashes['verify.mjs']!==digest(bytes(
    fileURLToPath(new URL('../../tools/beta-kit/verify.mjs',import.meta.url)))))throw Error('kit_trust_mismatch');
  for(const role of roles)verifyBundle(dir,join(dir,'verify.pem'),role,receiver);
  packages(dir,hashes);
  return hashes;
}
export function packages(dir,hashes,selected){
  const files=[];
  let data;
  for(const name of [bundle,...all]){
    const content=bytes(join(dir,name),2097152);
    if(digest(content)!==hashes[name])throw Error('invalid_package');
    files.push({name,bytes:content.length,sha256:hashes[name]});
    if(name===selected)data=content;
  }
  const {record}=verifyBundle(dir,join(dir,'verify.pem'),'skill',receiver);
  if(selected&&!data)throw Error('unknown_file');
  const {version,issuedAt,expiresAt}=record;
  return {info:{version,receiver,issuedAt,expiresAt,files},data};
}
