import {randomBytes,X509Certificate} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {exact} from '../../p0/collector/application-protocol.mjs';
import {readJson} from '../monitoring-kit/input.mjs';
import {businessPacket,hostPacket,createProposal,scope,sha,id,version,receiver,requireThat as check} from './sdk.mjs';

const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function privatePath(path,directory=false){
  check(typeof path==='string'&&realpathSync(path)===path,'unsafe_path');
  const info=lstatSync(path);
  check(info.uid===process.getuid()&&!(info.mode&0o077)&&
    (directory?info.isDirectory():info.isFile()&&info.nlink===1),'private_file_required');
}
function protectedFile(path,limit){
  privatePath(dirname(path),true);
  privatePath(path);
  check(lstatSync(path).size<=limit,'file_too_large');
  return readFileSync(path);
}

export function binding(config){
  check(exact(config,['receiver','kind','project_key','environment','installation_id','origin','caFile','credentialFile',
    'collector_sha256','expires_at','sourceFile','manifestFile','manifest_sha256','plan_revision',...(Object.hasOwn(config??{},'base_sha256')?['base_sha256']:[])]),'invalid_config');
  const c=config;
  check(!Object.hasOwn(c,'base_sha256')||c.kind==='business'&&digest(c.base_sha256),'invalid_baseline');
  scope(c.project_key,c.environment);
  check(c.receiver===receiver&&id(c.installation_id)&&['host','business'].includes(c.kind),'invalid_binding');
  check(typeof c.origin==='string'&&/^https:\/\/localhost:[1-9]\d{3,4}$/.test(c.origin)&&
    Number(new URL(c.origin).port)>=1024,'test_origin_required');
  check(Number.isSafeInteger(c.expires_at)&&c.expires_at>0,'invalid_expiration');
  const token=protectedFile(c.credentialFile,128).toString('utf8');
  check((c.kind==='host'?/^mi_[A-Za-z0-9_-]{43}$/.test(token):digest(token))&&
    sha(token)===c.collector_sha256,'wrong_credential');
  const ca=protectedFile(c.caFile,16384);
  check(ca.toString().startsWith('-----BEGIN CERTIFICATE-----'),'invalid_ca');
  try{new X509Certificate(ca);}catch{throw Error('invalid_ca');}
  if(c.sourceFile!==null){
    check(typeof c.sourceFile==='string'&&resolve(c.sourceFile)===c.sourceFile,'invalid_source_path');
    privatePath(dirname(c.sourceFile),true);
  }else check(c.kind==='host'&&process.platform==='linux','linux_required');
  let proposal,manifest;
  if(c.kind==='business'){
    privatePath(c.manifestFile);
    proposal=createProposal(c.environment,'-',c.manifestFile);
    if(c.base_sha256)proposal.base_sha256=c.base_sha256;
    manifest=JSON.parse(proposal.manifest_json);
    check(digest(c.plan_revision)&&proposal.manifest_sha256===c.manifest_sha256&&
      manifest.project_key===c.project_key,'wrong_manifest');
  }else check(c.manifestFile===null&&c.plan_revision===null&&c.manifest_sha256===null,'invalid_host_binding');
  return {token,ca,proposal,manifest};
}

export function source(path){
  privatePath(path);
  return readJson(path,8192).value;
}

export function encode(c,manifest,stream,sequence,snapshot){
  if(c.kind==='business')return businessPacket(manifest,c.plan_revision,stream,sequence,snapshot);
  check(exact(snapshot,['observed_at','values']),'invalid_host_source');
  return hostPacket(stream,sequence,snapshot);
}

function candidate(path){
  privatePath(path);
  privatePath(dirname(path),true);
  const config=readJson(path,8192).value;
  check(config.expires_at>Date.now(),'plan_expired');
  const {ca}=binding(config);
  return {config,caDigest:sha(ca)};
}

export function publicState(state,result){
  const {config:c}=state.current;
  return {version,receiver,kind:c.kind,project_key:c.project_key,environment:c.environment,
    installation_id:c.installation_id,plan_revision:c.plan_revision,expires_at:c.expires_at,
    result,hint:state.removed?'请核对撤权和本地残留项。':state.pause?'暂停中，请核对原因和队首。':
      state.head?'待确认，保留原包。':state.enabled?'请按产品和环境核对页面读回。':'已停用，不会发报。',
    enabled:state.enabled,pending:!!state.head,stream:state.stream,nextSequence:state.next,
    retryAt:state.retryAt,attempts:state.attempts,lastReceipt:state.ack,paused:state.pause,
    ...(state.removed?{cleanup:['revoke_installation','remove_private_files_after_review','retained_local_state']}:{}),
    health:'unknown',production:false};
}

// A separate SQLite write lock spans network waits. Queue commits stay durable before
// the first request and survive loss of the process (which also releases the lock).
export async function locked(folder,create,action){
  const dir=resolve(folder);
  if(create&&!lstatSync(dir,{throwIfNoEntry:false})){
    privatePath(dirname(dir),true);
    mkdirSync(dir,{mode:0o700});
  }
  privatePath(dir,true);
  const paths=['writer.db','queue.db'].map(name=>join(dir,name));
  for(const path of paths){
    if(create&&!lstatSync(path,{throwIfNoEntry:false}))writeFileSync(path,'',{mode:0o600,flag:'wx'});
    privatePath(path);
  }
  const mutex=new DatabaseSync(paths[0]);
  let db;
  try{
    try{mutex.exec('BEGIN IMMEDIATE');}catch{throw Error('writer_busy');}
    db=new DatabaseSync(paths[1]);
    db.exec('PRAGMA synchronous=FULL; PRAGMA max_page_count=128;');
    if(create)db.exec('CREATE TABLE IF NOT EXISTS spool (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL) STRICT');
    const row=db.prepare('SELECT value FROM spool WHERE id=1').get();
    check(create||row,'not_installed');
    const state=row?JSON.parse(row.value):null;
    if(state)check(state.format===1&&state.version===version,'incompatible_state');
    const save=value=>db.prepare('INSERT OR REPLACE INTO spool VALUES(1,?)').run(JSON.stringify(value));
    return await action(state,save);
  }finally{db?.close();mutex.close();}
}

export async function manage([cmd,...args]){
  const withConfig=['install','upgrade','renew','rebind'].includes(cmd);
  if(cmd==='preview'&&args.length===1){
    const {config:c}=candidate(resolve(args[0]));
    const available=c.sourceFile&&lstatSync(c.sourceFile,{throwIfNoEntry:false});
    if(available)encode(c,binding(c).manifest,'0'.repeat(32),1,source(c.sourceFile));
    return {version,result:'preflight',kind:c.kind,project_key:c.project_key,environment:c.environment,
      receiver,installation_id:c.installation_id,capacity:1,source:c.sourceFile?(available?'validated_summary':'awaiting_summary'):'linux',
      hint:'仅完成本地检查，维护人仍需核对安装身份和平台授权。',
      enabled:false,authorization:'not_checked',production:false};
  }
  check(args.length===(withConfig?2:1)&&['install','upgrade','renew','rebind','rollback','enable','disable','status','uninstall'].includes(cmd),'usage');
  const proposed=withConfig?candidate(resolve(args[0])):null;
  return locked(args.at(-1),cmd==='install',(state,save)=>{
    if(!state){
      state={format:1,version,current:proposed,previous:null,enabled:false,removed:false,pause:null,
        stream:randomBytes(16).toString('hex'),next:1,head:null,ack:null,lastSource:null,retryAt:0,attempts:0};
      save(state);
      return publicState(state,'installed');
    }
    if(cmd==='status'||(cmd==='uninstall'&&state.removed))return publicState(state,state.removed?'removed':'status');
    check(!state.removed,'uninstalled');
    if(cmd==='install'){
      check(JSON.stringify(proposed)===JSON.stringify(state.current),'already_installed');
      return publicState(state,'unchanged');
    }
    if(cmd==='renew'){
      // A lifetime/key change is allowed under the writer lock even with a
      // durable unacknowledged packet. Never rewrite it or resume a pause.
      const a=state.current.config,b=proposed.config;
      const fixed=Object.keys(a).filter(k=>!['credentialFile','collector_sha256','expires_at'].includes(k));
      check(a.base_sha256===b.base_sha256&&fixed.every(k=>b[k]===a[k])&&
        proposed.caDigest===state.current.caDigest&&b.expires_at===a.expires_at+86400000&&
        (a.kind==='business'||a.collector_sha256===b.collector_sha256),'invalid_renewal');
      state.current=proposed;
      state.previous=null;
      save(state);
      return publicState(state,'renewed');
    }
    if(cmd==='enable'){
      const {config,caDigest}=state.current;
      check(sha(binding(config).ca)===caDigest,'ca_changed');
      check(config.expires_at>Date.now(),'plan_expired');
      state.enabled=true;
      state.pause=null;
    }else if(cmd==='disable')state.enabled=false;
    else{
      check(!state.enabled,'disable_first');
      if(cmd==='uninstall'){
        check(!state.head,'pending_batch');
        state.removed=true;
        state.previous=null;
      }else{
        const target=withConfig?proposed:state.previous;
        check(target,'rollback_unavailable');
        const a=state.current.config,b=target.config;
        for(const k of ['receiver','kind','project_key','environment','installation_id','origin'])
          check(a[k]===b[k],'scope_change_refused');
        if(cmd==='rebind'){
          check(a.kind==='business'&&a.manifest_sha256===b.base_sha256&&b.manifest_sha256!==a.manifest_sha256&&
            a.plan_revision!==b.plan_revision&&a.collector_sha256===b.collector_sha256&&a.expires_at===b.expires_at&&
            target.caDigest===state.current.caDigest,'wrong_predecessor');
          state.lastSource=null;
        }else check(a.plan_revision===b.plan_revision&&a.manifest_sha256===b.manifest_sha256&&
          a.base_sha256===b.base_sha256,'scope_change_refused');
        check(!state.head,'pending_batch');
        check(b.expires_at>Date.now()&&sha(binding(b).ca)===target.caDigest,'invalid_replacement');
        // Never reactivate an earlier credential after rotation.
        state.previous=cmd==='upgrade'&&a.collector_sha256===b.collector_sha256?state.current:null;
        state.current=target;
      }
    }
    save(state);
    return publicState(state,state.removed?'removed':cmd);
  });
}

export async function output(run){
  process.umask(0o077);
  try{
    const report=await run();
    console.log(JSON.stringify(report));
    if(['paused','retry','backoff'].includes(report.result))process.exitCode=2;
  }catch(error){
    const reason=/^[a-z][a-z0-9_]{1,63}$/.test(error.message)?error.message:'operation_refused';
    console.error(JSON.stringify({result:'refused',reason,production:false}));
    process.exitCode=1;
  }
}
