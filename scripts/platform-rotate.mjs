// Operator-only local lab rotation. No HTTP mutation endpoint. Rotate exactly
// one expected generation and keep the credential off argv, stdout and history.
import {closeSync,constants,fsyncSync,lstatSync,openSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {root} from './lib/foundation.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {roles} from '../p0/platform/grants.mjs';

const [lab,role,generation]=process.argv.slice(2);
if(process.argv.length!==5||!/^lab-[a-zA-Z0-9]{6}$/.test(lab)||!roles.includes(role)||!/^\d{1,9}$/.test(generation))
  throw Error('Usage: pnpm platform:rotate lab-XXXXXX ROLE GENERATION');
const dir=join(root,'.local/e033',lab),dbFile=join(dir,'platform.sqlite'),output=join(dir,role+'.curl');
for(const file of [dir,dbFile,output]) {
  const s=lstatSync(file);
  if(realpathSync(file)!==file||s.uid!==process.getuid()||s.mode&0o077||
     (file===dir?!s.isDirectory():!s.isFile()||s.nlink!==1)) throw Error('unsafe_lab');
}
const db=new PlatformRegistry(dbFile);
const pending=output+'.new';
let written=false,committed=false;
try {
  const next=db.issue('local-test',role,{action:'rotate',generation:Number(generation)},key=>{
    const fd=openSync(pending,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    written=true;
    try {writeFileSync(fd,'header = "Authorization: Bearer '+key+'"\n');fsyncSync(fd);}
    finally {closeSync(fd);}
  });
  committed=true;
  if(!next||!written) throw Error('incomplete_rotation');
  renameSync(pending,output);
  console.log(JSON.stringify({lab,role,generation:Number(generation)+1,rotated:true}));
} finally {
  db.close();
  if(written&&!committed) unlinkSync(pending);
}
