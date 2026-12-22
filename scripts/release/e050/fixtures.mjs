// Demonstration inputs for the local UI only. Not included in the platform bundle.
import {groups,evaluateProduct} from '../../../p0/alpha/product.mjs';

export function fixture(path,now=Date.now()){
  const at=now-24000,end=Math.floor(now/300000)*300000;
  const business=environment=>({id:'vite-ai',name:'微搭 AI',environment,resourceMetrics:true,platformUsage:environment==='production'});
  if(path==='session')return {subject:'operator'};
  if(path==='businesses')return {businesses:[business('production'),business('test')]};
  if(path==='platform/ai-usage'){
    const month=new Date(now).toISOString().slice(0,7);
    const row={input:33234,output:2100,calls:98,held:0,settled:12051000,reserved:0};
    return {state:'available',scope:'platform',expiresInMs:120000,asOf:now,limit:1e10,warning:6e9,
      periods:[{month,...row,remaining:1e10-row.settled,models:[{...row,model:'gpt-5.4-nano'}],days:[{...row,day:new Date(now).toISOString().slice(0,10)}]},
        {month:new Date(Date.parse(month+'-01')-1).toISOString().slice(0,7),held:0,calls:0,settled:0,input:0,output:0,reserved:0,remaining:1e10,models:[],days:[]}]};
  }
  const [prefix,id,environment,kind,range]=path.split('/');
  if(prefix!=='businesses'||id!=='vite-ai'||!['test','production'].includes(environment))throw Error('scope');
  const prod=environment==='production',scope={businessId:id,environment};
  const base={scope,evaluatedAt:now,authorizationExpiresAt:now+3600000,health:'unknown'};
  const source={state:prod?'enabled':'not_connected',applicationState:prod?'enabled':'not_connected',
    taskKey:prod?'approval-notice':null,serviceUnit:prod?'viteai-product.service':null,restarts:0};
  const values=[.075,.448,.877,.384,14387000,'running','pass'];
  const checks=Object.values(groups).flat().map((checkId,i)=>{
    const ok=prod&&i<7;
    return {checkId,reason:ok?'fresh':'missing',sourceReason:ok?'ok':prod?'not_configured':null,
      observedAt:prod?at:null,receivedAt:prod?at+1000:null,expiresAt:prod?at+180000:null,ttlMs:180000,
      evidenceId:prod?'demo-'+i:null,value:ok?values[i]:null,status:ok?'pass':'unknown'};
  });
  const overview=evaluateProduct({...base,business:business(environment),dataMode:'installed_product',source,checks},now);
  if(kind==='overview')return overview;
  if(kind==='trends'){
    const [width,length]={'1h':[60000,60],'24h':[900000,96],'7d':[3600000,168]}[range];
    const start=Math.floor(now/width)*width-width*(length-1);
    const series=id=>({id,points:Array.from({length},(_,i)=>{
      if([12,18,19,45].includes(i)||id==='ready')return null;
      const noise=(Math.sin(i*3.1473+3.7)*.15+Math.sin(i*2.38)*.38+Math.sin(i*1.9)*.13+Math.sin(i*.7)*.29);
      const value={cpu:.13+.09*noise+(i%13===0?.28:0),memory:.43+noise*.04,disk:.87+noise*.01,
        inode:.39+noise*.01,uptime:14387000+i*60,service:1,live:i===27?0:1}[id];
      return {min:value,max:value,count:1,value};
    })});
    return {...base,width,length,window:range,start,groups:prod?[
      {label:'主机资源',series:groups.host.map(series)},{label:'主服务',series:groups.service.map(series)}]:[]};
  }
  const point=(name,definitionId,ratio,backlog=0)=>({name,definitionId,resourceKey:definitionId==='bot_delivery'?'wecom-bot-notify':definitionId,
    template:ratio?'ratio.v1':'task.v1',definitionVersion:'1.0.0',dimensions:{},quality:'partial',observedAt:end,
    receivedAt:end+1000,expiresAt:end+900000,evidenceId:'demo-'+definitionId,
    value:ratio?{ratio:.85,total:20,failed:2,unknown:1,windowStart:end-300000,windowEnd:end}:
      {lastHeartbeatAt:at,lastSuccessAt:null,backlog,oldestPendingAgeSeconds:backlog*47}});
  const queue=point('公众号执行队列','wechat_execution',false,2);
  const businessChecks=prod?[queue]:[queue,point('审批提醒','approval_delivery',false),point('审批通知实际投递率','notice_send',true),
    point('企微朋友圈执行队列','moment_execution',false,1)];
  const planRevision='c'.repeat(64);
  if(kind==='resources')return {...base,checks:businessChecks,coverage:{expected:businessChecks.length},planRevision};
  if(kind==='diagnostics'){
    const extension={registration:'enabled',authorizationExpiresAt:base.authorizationExpiresAt,planRevision,
      utcPoints:{used:27,limit:prod?320:2000,remaining:prod?293:1973},lastStoredAt:end+1000,
      plan:{activatedAt:now-86400000,revision:prod?'1.0.0':'1.2.0',dailyPoints:prod?288:1968,series:businessChecks.length,
        seriesLimit:6,manifestSha256:'d'.repeat(64),added:[],changed:[]},
      series:businessChecks.map(c=>({...c,state:c.quality,firstDueAt:now-86300000}))};
    const platform={pulse:{status:'ready',committedAt:at,expiresAt:at+90000},archive:{files:12}};
    if(prod)Object.assign(platform,{robot:point('企微机器人自动通知','bot_delivery',true),
      analysis:{state:'ranked',at:end,expiresAt:end+900000,priority:['bot_failed','backlog','task_off']}});
    return {...base,coverage:overview.coverage,extension,platform,
      streams:['host','application'].map((kind,i)=>({kind,state:source.state,checks:i?checks.slice(5):checks.slice(0,5),
        rows:prod?3018:0,lastStoredAt:prod?at+1000:null,observedAt:prod?at:null,receivedAt:prod?at+1000:null})),
      diagnosis:{mode:'local',findings:prod?[{priority:2,code:'probe_off',refs:['ready']},{priority:3,code:'task_off',refs:['task-heartbeat']}]:
        [{priority:3,code:'source',refs:['host']}]}};
  }
  const host=kind==='host',app=kind==='application';
  const subset=host?checks.slice(0,5):app?checks.slice(5):checks;
  return {...base,source,dataMode:host?'installed_host':app?'installed_application':'synthetic',
    summaryScope:host?'host-only':'configured-application-only',checks:subset,
    coverage:{fresh:subset.filter(c=>c.reason==='fresh').length,applicable:subset.length}};
}
