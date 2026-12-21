// Invoked via the signed, interactive Mac operator. All secret output goes to its private pipe.
import {createPrivateKey} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseJson} from '../../../tools/monitoring-kit/input.mjs';
import {issueProduction,confirmProduction,firstWindowMs} from '../../../deploy/e045/authority.mjs';

process.umask(0o077);
const home=join(dirname(fileURLToPath(import.meta.url)),'../../.local/e045-owner');
function require(ok){if(!ok)throw Error('owner_refused');}
function checked(file,dir=false){
  const st=lstatSync(file);
  require(st.uid===process.getuid()&&realpathSync(file)===file&&!(st.mode&0o077)&&
    (dir?st.isDirectory():st.isFile()&&st.nlink===1&&st.size>0&&st.size<=4096));
  return file;
}
try{
  const [op,id,old]=process.argv.slice(2);
  const firstWindow=typeof MILY_FIRST_WINDOW!=='undefined'&&MILY_FIRST_WINDOW===true;
  if(typeof MILY_RENEW_ONLY!=='undefined'&&MILY_RENEW_ONLY===true)
    require((op==='confirm'&&process.argv.length===4)||(op==='rotate-production'&&process.argv.length===5));
  if(firstWindow)require(process.argv.length===4&&['confirm','authorize-production'].includes(op));
  require(!process.stdout.isTTY&&/^[0-9a-f]{32}$/.test(id));
  checked(home,true);
  const folder=join(home,id),pem=MILY_PRODUCTION_PUBLIC_KEY;
  function receipt(name){
    require(/^[0-9a-f]{32}$/.test(name));
    const d=checked(join(home,name),true);
    return {token:readFileSync(checked(join(d,'collector-token')),'utf8'),
      grant:parseJson(readFileSync(checked(join(d,'grant.json'))))};
  }
  if(op==='confirm'){
    const raw=readFileSync(0);
    require(raw.length<=4096);
    const entry=receipt(id);
    const confirmed=confirmProduction(entry,pem,MILY_PRODUCTION_PROPOSAL,parseJson(raw));
    if(firstWindow)require(confirmed.expiresAt-entry.grant.approval.issuedAt===firstWindowMs);
    process.stdout.write(JSON.stringify(confirmed));
  }else{
    require(op==='authorize-production'&&!old||op==='rotate-production'&&old);
    const previous=old?receipt(old):null;
    const key=createPrivateKey(readFileSync(checked(join(home,'owner.pem'))));
    const {activation,grant,token}=issueProduction({key,pem,testPem:MILY_OPERATOR_PUBLIC_KEY,previous,firstWindow});
    mkdirSync(folder,{mode:0o700});
    const save=(name,bytes)=>writeFileSync(join(folder,name),bytes,{mode:0o600,flag:'wx',flush:true});
    save('grant.json',JSON.stringify(grant)+'\n');
    save('collector-token',token);
    process.stdout.write(JSON.stringify(activation));
  }
}catch{
  console.error('Production receipt or signer rejected.');
  process.exitCode=1;
}
