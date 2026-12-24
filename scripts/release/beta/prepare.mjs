// Maintenance Mac only. No signing, server access or tokens in the product-facing package.
import {execFileSync} from 'node:child_process';
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {root} from '../../lib/foundation.mjs';
import {reviewRequest} from '../../beta/request.mjs';
import {loadOwner} from '../../../p0/beta/operator.mjs';
import {checkPackages} from '../../../p0/beta/packages.mjs';
import {requireThat as check} from '../../../tools/beta-kit/sdk.mjs';

const home=join(root,'.local/beta-invite'),session=join(root,'.local/e025-ssh/beta-session');
const read=name=>readFileSync(join(home,name),'utf8');
async function prepare([file,approved,...extra]){
  check(process.stdin.isTTY&&process.stdout.isTTY&&file&&approved&&!extra.length,'human_review_required');
  const packet=reviewRequest(resolve(file));
  const {summary:{businessId,environment,sha256,mode}}=packet;
  check(sha256===approved,'request_changed');
  const release=JSON.parse(read('release.json'));
  const app=JSON.parse(read('stage/app/release.json'));
  check(app.buildId===release.buildId,'build_changed');
  if(packet.policy){
    check(checkPackages(join(home,'stage/maintenance/candidate'),release.kitKeySha256)>Date.now()+86400000,'kit_expires_first');
    packet.policy.kitKeySha256=release.kitKeySha256;
  }
  const socket=lstatSync(session);
  check(realpathSync(session)===session&&socket.isSocket()&&socket.uid===process.getuid()&&!(socket.mode&0o077),'session_required');
  const address=execFileSync('python3',['-I','-B',join(root,'scripts/release/e025/target.py'),join(root,'.local/e025-ssh/target')],{encoding:'utf8'}).split(' ')[0];
  console.log(JSON.stringify(packet.summary,null,2));
  console.log('仅供第一套授权团队。登记后 developer 可读该范围，manager 管理该范围。');
  if(packet.policy)console.log('reviewer 也将获读权。将通过维护连接把试接签名材料临时置入服务器内存盘，预签后立即清理，24 小时开始计时。还须网页发放与审批。');
  if(packet.host)console.log('将签发主机凭据，留在维护目录，交付后可立即写入。');
  const phrase=businessId+'/'+environment+'/'+mode;
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{
    check(await rl.question('确认已复核人员、样本及额度后输入 '+phrase+' ，否则直接回车退出\n')===phrase,'cancelled');
  }finally{rl.close();}
  const program=readFileSync(join(root,'scripts/release/beta/receive.py'),'utf8');
  const command="runuser -u mily-beta -- python3 -I -B -c '"+program.replaceAll("'","'\\''")+"'";
  const key=packet.policy?loadOwner(join(home,'keys/owner.pem'),app.betaTest.publicKey).export({format:'pem',type:'pkcs8'}):null;
  const input=Buffer.from(JSON.stringify({...packet,buildId:release.buildId,key}));
  try{
    execFileSync('ssh',['-F','/dev/null','-S',session,'-o','BatchMode=yes','-o','ProxyCommand=false',
      '-o','ClearAllForwardings=yes','-T','root@'+address,command],{input,stdio:['pipe','inherit','inherit'],timeout:90000});
  }finally{input.fill(0);}
}
prepare(process.argv.slice(2)).catch(e=>{
  console.error(/^[a-z_]+$/.test(e.message)?e.message:'未确认完成，请核对连接与登记状态，勿重复签发。');
  process.exitCode=1;
});
