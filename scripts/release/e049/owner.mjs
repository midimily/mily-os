// Owner only. The signed helper is called with private pipes by the attended Mac operator.
import {createPrivateKey} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseJson} from '../../../tools/monitoring-kit/input.mjs';
import {issueBot} from './authority.mjs';
import {verifyApproval,digest} from '../../../p0/platform/activation.mjs';
import {verifyBotGrant} from '../../../tools/monitoring-kit/bot-grant.mjs';

function check(ok){if(!ok)throw Error('owner_refused');}
function privatePath(path,dir=false){
  const s=lstatSync(path);
  check(realpathSync(path)===path&&s.uid===process.getuid()&&!(s.mode&0o077)&&
    (dir?s.isDirectory():s.nlink===1&&s.isFile()&&s.size>0&&s.size<4096));
  return path;
}
process.umask(0o077);
try{
  const pem=MILY_PRODUCTION_PUBLIC_KEY,testPem=MILY_OPERATOR_PUBLIC_KEY;
  check(process.argv.length===2&&!process.stdin.isTTY&&!process.stdout.isTTY);
  const {op,issuedAt}=parseJson(readFileSync(0));
  const home=resolve('.local/e049-bot-owner');
  mkdirSync(home,{mode:0o700,recursive:true});
  privatePath(home,true);
  const load=at=>{
    check(Number.isSafeInteger(at)&&at>0);
    const dir=privatePath(join(home,String(at)),true);
    const activation=parseJson(readFileSync(privatePath(join(dir,'activation.json'))));
    const approval=verifyApproval(activation,pem,'production',true);
    const token=readFileSync(privatePath(join(dir,'collector-token')),'utf8');
    check(approval.issuedAt===at&&digest(token)===approval.collectorDigest);
    return {activation,token,grant:{approval,signature:activation.signature}};
  };
  const current=issuedAt===null?null:load(issuedAt);
  if(op==='issue'){
    const file=privatePath(join(privatePath(resolve('.local/e045-owner'),true),'owner.pem'));
    const key=createPrivateKey(readFileSync(file));
    const {activation,grant,token}=issueBot({key,pem,testPem,previous:current?.activation});
    verifyBotGrant({grant,token,pem});
    const dir=join(home,String(grant.approval.issuedAt));
    mkdirSync(dir,{mode:0o700});
    for(const [name,data] of [['activation.json',JSON.stringify(activation)],
         ['grant.json',JSON.stringify(grant)+'\n'],['collector-token',token]]){
      writeFileSync(join(dir,name),data,{flag:'wx',mode:0o600,flush:true});
    }
    process.stdout.write(JSON.stringify(load(grant.approval.issuedAt).activation));
  }else{
    check(op==='read'&&current);
    process.stdout.write(JSON.stringify({grant:current.grant,token:current.token}));
  }
}catch{process.exitCode=1;}
