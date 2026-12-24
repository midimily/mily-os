import {issueInvitation,previewInvitation,withdraw} from '../../p0/beta/invite.mjs';
import {changeIntake,managerAccess,auditedOperation} from '../../p0/beta/intake.mjs';
import {inspectProduct} from '../../p0/beta/inspection.mjs';
import {installCollector} from '../../p0/alpha/installation.mjs';
import {generateKeyPairSync} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {createProposal} from '../../tools/monitoring-kit/exchange.mjs';
import {readJson} from '../../tools/monitoring-kit/input.mjs';
import {privateDirectory} from '../../p0/beta/catalog.mjs';
import {operate,registerProduct,prepareRenewal,activateMetrics,revokeMetrics,loadOwner} from '../../p0/beta/operator.mjs';

process.umask(0o077);
function run([cmd,folder,...args]) {
  const usage='keys NEW_DIRECTORY | register INSTANCE PRODUCT_JSON | host INSTANCE SPEC NEW_TOKEN | '+
    'console-grant|console-revoke INSTANCE PRODUCT ENVIRONMENT ACCOUNT | '+
    'preview INSTANCE POLICY MANIFEST KIT_DIRECTORY | prepare|invite INSTANCE POLICY MANIFEST OWNER_KEY NEW_TOKEN KIT_DIRECTORY | '+
    'prepare-renewal INSTANCE PRODUCT ENVIRONMENT GENERATION OWNER_KEY [NEW_TOKEN] | '+
    'status INSTANCE PRODUCT ENVIRONMENT | pause INSTANCE PRODUCT ENVIRONMENT CHANNEL EPOCH REASON | '+
    'resume INSTANCE PRODUCT ENVIRONMENT CHANNEL EPOCH | withdraw INSTANCE PRODUCT ENVIRONMENT | '+
    'approve INSTANCE POLICY_JSON MANIFEST OWNER_KEY NEW_TOKEN | renew INSTANCE POLICY_JSON MANIFEST OWNER_KEY NEW_TOKEN GENERATION | revoke INSTANCE PRODUCT_KEY INSTALLATION_ID [ENVIRONMENT]';
  if(!folder)throw Error(usage);
  const instance=resolve(folder);
  if(cmd==='keys'&&!args.length) {
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    mkdirSync(instance,{mode:0o700});
    for(const [name,key,type] of [['owner',privateKey,'pkcs8'],['verify',publicKey,'spki']])
      writeFileSync(join(instance,name+'.pem'),key.export({type,format:'pem'}),{mode:0o600,flag:'wx'});
    return {testKeysCreated:true};
  }
  return operate(instance,(pem,build)=>{
    // Keep old releases operable without upgrading their identity schema.
    const audited=(scope,fn)=>build.console===1?auditedOperation(instance,scope,cmd,fn):fn();
    // Older releases pin a different kit verifier and cannot serve this kit.
    if(['preview','prepare','invite','prepare-renewal'].includes(cmd)&&build.renewal!==1)
      throw Error('renewal_build_required');
    if(cmd==='preview'&&args.length===3){
      const [policy,manifest,kit]=args.map(p=>resolve(p)),spec=readJson(policy).value;
      return previewInvitation(instance,spec,createProposal(spec.environment,'-',manifest),kit);
    }
    if(['console-grant','console-revoke'].includes(cmd)&&args.length===3)
      return managerAccess(instance,{businessId:args[0],environment:args[1]},args[2],cmd==='console-grant');
    if(cmd==='prepare-renewal'&&[4,5].includes(args.length)){
      const [businessId,environment,generation,owner,output]=args;
      if(!/^[1-9][0-9]?$/.test(generation))throw Error('invalid_generation');
      const credential=output&&resolve(output);
      if(credential)privateDirectory(dirname(credential));
      if(!owner||output===''||[resolve(owner),credential].some(path=>path?.startsWith(instance+'/')))
        throw Error('external_private_directory_required');
      return prepareRenewal(instance,{businessId,environment},Number(generation),loadOwner(resolve(owner),pem),credential);
    }
    if(cmd==='status'&&args.length===2)
      return inspectProduct(instance,{businessId:args[0],environment:args[1]},pem);
    if((cmd==='pause'&&args.length===5)||(cmd==='resume'&&args.length===4)){
      const [businessId,environment,kind,epoch,reason='cleared']=args;
      if(!/^(0|[1-9]\d*)$/.test(epoch))throw Error('invalid_intake_epoch');
      return changeIntake(instance,{businessId,environment},cmd,kind,Number(epoch),reason);
    }
    if(cmd==='withdraw'&&args.length===2)return audited(
      {businessId:args[0],environment:args[1]},()=>withdraw(instance,...args,pem));
    if(cmd==='host'&&args.length===2){
      const spec=readJson(args[0]).value;
      return audited(spec,()=>installCollector(instance,spec,resolve(args[1]),true));
    }
    if(['invite','prepare'].includes(cmd)&&args.length===5){
      const [policy,manifest,owner,credential,kit]=args.map(p=>resolve(p));
      privateDirectory(dirname(credential));
      if([credential,owner].some(path=>path.startsWith(instance+'/')))throw Error('external_private_directory_required');
      const spec=readJson(policy).value;
      return audited(spec,()=>issueInvitation(instance,spec,
        createProposal(spec.environment,'-',manifest),loadOwner(owner,pem),credential,kit,cmd==='prepare'));
    }
    if(cmd==='register'&&args.length===1)return registerProduct(instance,readJson(args[0]).value);
    if((cmd==='approve'&&args.length===4)||(cmd==='renew'&&args.length===5)) {
      if(cmd==='renew'&&!/^[1-9][0-9]*$/.test(args[4]))throw Error('invalid_generation');
      const [policy,manifest,owner,credential]=args.map(p=>resolve(p));
      privateDirectory(dirname(credential));
      if([credential,owner].some(path=>path.startsWith(instance+'/')))throw Error('external_private_directory_required');
      const spec=readJson(policy).value;
      return activateMetrics(instance,spec,createProposal(spec.environment,'-',manifest),loadOwner(owner,pem),credential,cmd==='renew'?Number(args[4]):0);
    }
    if(cmd==='revoke'&&[2,3].includes(args.length))return revokeMetrics(instance,args[0],args[1],pem,args[2]);
    throw Error(usage);
  },{
    requireConsole:['prepare','console-grant','console-revoke'].includes(cmd),
    online:['prepare-renewal','prepare','console-grant','console-revoke','register','invite','host','withdraw','status','preview','pause','resume'].includes(cmd),
    inspect:['preview','status'].includes(cmd),
    requireIntake:['status','pause','resume'].includes(cmd)
  });
}
try {console.log(JSON.stringify(run(process.argv.slice(2))));}
catch(error) {
  console.error(/^[a-z_]+$/.test(error.message)||error.message.startsWith('keys ')?error.message:
    error.code==='EEXIST'?'destination_exists':'test_operation_refused');
  process.exitCode=1;
}
