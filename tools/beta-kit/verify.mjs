// Standalone bootstrap. Obtain this file and the verification public key from
// an independently trusted source. No code in a ZIP runs during verification.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

export const version='0.5.0-beta.1',receiver='beta-multi-v1';
export const roles=['standard','skill','sdk','runtime','operator'];
export const filename=role=>(role==='skill'?'mily-monitoring-onboard':'mily-os-'+role)+'-'+version+'.zip';
const sha=data=>createHash('sha256').update(data).digest('hex');
function check(ok,error){if(!ok)throw Error(error);}
export function bytes(file,limit=1024*1024){
  const stat=lstatSync(file);
  check(stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<=limit&&realpathSync(file)===file,'invalid_input');
  return readFileSync(file);
}
export function verifyBundle(folder,publicFile,role,profile){
  check(roles.includes(role),'invalid_role');
  check(profile===receiver,'incompatible_receiver');
  const pem=bytes(publicFile,4096);
  check(pem.toString().startsWith('-----BEGIN PUBLIC KEY-----'),'public_key_required');
  const key=createPublicKey(pem);
  check(key.asymmetricKeyType==='ed25519','wrong_key_type');
  function signed(name,limit){
    const file=join(folder,name),data=bytes(file,limit),signature=bytes(file+'.sig',64);
    check(signature.length===64&&verify(null,data,key,signature),'bad_signature');
    return data;
  }
  const record=JSON.parse(signed('release.json',32768));
  check(record.format===1&&record.channel==='local-candidate'&&record.version===version&&
    record.receiver===receiver&&record.production===false&&record.keySha256===sha(pem),'incompatible_release');
  const now=Date.now();
  check(Number.isSafeInteger(record.issuedAt)&&Number.isSafeInteger(record.expiresAt)&&record.issuedAt<=now&&
    record.expiresAt>now&&record.expiresAt-record.issuedAt<=30*86400000,'expired_release');
  check(Array.isArray(record.packages)&&record.packages.length===roles.length&&
    roles.every((r,i)=>record.packages[i].role===r&&record.packages[i].file===filename(r)),'invalid_inventory');
  const entry=record.packages.find(item=>item.role===role);
  const archive=signed(entry.file,2*1024*1024);
  check(entry.bytes===archive.length&&entry.sha256===sha(archive),'archive_mismatch');
  return {entry,archive,record};
}

// Extract exactly the verified bytes, with no second read of the archive.
const extract=String.raw`
from io import BytesIO
from pathlib import Path
import json, os, re, shutil, stat, sys, zipfile
os.umask(0o077)
root=Path(sys.argv[1])
if root.parent.resolve()!=root.parent or root.exists() or root.is_symlink(): raise ValueError()
with zipfile.ZipFile(BytesIO(sys.stdin.buffer.read())) as z:
    files=z.infolist()
    if not 1<=len(files)<=160 or sum(f.file_size for f in files)>4194304: raise ValueError()
    seen=set()
    for f in files:
        parts=f.filename.split('/')
        if not stat.S_ISREG(f.external_attr>>16) or f.filename.lower() in seen: raise ValueError()
        if not all(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*',p) for p in parts): raise ValueError()
        seen.add(f.filename.lower())
    meta=json.loads(z.read('kit.json'))
    if [meta[k] for k in ('role','version','receiver')]!=sys.argv[2:5]: raise ValueError()
    root.mkdir(mode=0o700)
    try:
        for f in files:
            p=root/f.filename
            p.parent.mkdir(parents=True,exist_ok=True)
            with p.open('xb') as out: out.write(z.read(f))
    except BaseException:
        shutil.rmtree(root)
        raise
`;
export function unpack(folder,publicFile,role,profile,destination){
  const {entry,archive,record}=verifyBundle(resolve(folder),resolve(publicFile),role,profile);
  const target=resolve(destination);
  check(!lstatSync(target,{throwIfNoEntry:false}),'destination_exists');
  try{
    execFileSync('python3',['-I','-B','-c',extract,target,role,version,receiver],{input:archive,stdio:'pipe',timeout:15000});
  }catch{throw Error('extraction_refused');}
  return {verified:true,version,receiver,expiresAt:record.expiresAt,...entry,production:false};
}
if(typeof MILY_BETA_TEST_PUBLIC_KEY==='undefined'&&process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    check(process.argv.length===7,'usage');
    console.log(JSON.stringify(unpack(...process.argv.slice(2))));
  }catch(error){
    console.error(JSON.stringify({verified:false,error:/^[a-z_]+$/.test(error.message)?error.message:'invalid_input',
      usage:'node verify.mjs RELEASE_DIRECTORY PUBLIC_KEY ROLE beta-multi-v1 NEW_DIRECTORY'}));
    process.exitCode=1;
  }
}
