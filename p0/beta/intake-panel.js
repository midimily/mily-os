import {icon} from '../alpha/icons.js';

const states={prepared:'待发放',invited:'已邀请',not_invited:'待准备',withdrawn:'已撤回',expired:'已过期',
  direct_installation:'直接安装',unknown:'状态未知'};
const channels={all:'全部接收',host:'主机与应用',business:'业务指标'};
const reasons={maintenance:'计划维护',review:'复核接入',quota:'超出配额',security:'安全处置',cleared:'限制已解除'};
const actions={'prepare-renewal':'预签续期',renew:'确认续期','cancel-renewal':'取消续期',enroll:'登记查看权',grant:'授予管理权',revoke:'取消管理权',prepare:'预签邀请',invite:'发放邀请',withdraw:'撤回邀请',
  host:'登记主机','revoke-direct':'撤销业务凭据','revoke-host':'撤销主机凭据',pause:'暂停接收',resume:'解除暂停',approve:'批准生效',reject:'拒绝变更',
  'publisher-submit':'提交指标','publisher-pause':'产品方暂停','publisher-resume':'产品方恢复'};
const key=row=>row.businessId+'/'+row.environment;
const date=at=>at?new Date(at).toLocaleString('zh-CN',{hour12:false}):'暂无记录';
const role=row=>row.role==='manager'?'接入操作员':'独立审批人';
const phase=({invitation:i})=>i.pendingRevision?'待审批':i.activeRevision?'计划已生效':states[i.state];
function el(tag,cls,...children){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  node.append(...children);
  return node;
}
const line=(...items)=>el('div','mi-row',...items);
const hint=text=>el('p','mi-hint',text);
const strong=text=>el('strong','',text);
const tag=(text,tone='')=>el('span','mi-tag '+tone,text);
const box=(...items)=>el('section','card mi-box',...items);
const title=(symbol,text)=>el('h2','mi-row',icon(symbol),text);
function button(text,run,cls=''){
  const node=el('button',cls,text);
  node.type='button';
  node.onclick=run;
  return node;
}
function field(label,value){
  return el('div','mi-field',hint(label),strong(value));
}
function audit(records){
  const card=box(line(title('trends','操作审计'),hint('最近 50 条 · 新到旧')));
  const list=el('div','mi-log');
  const filter=el('select','',new Option('全部操作',''));
  filter.setAttribute('aria-label','筛选审计操作');
  for(const action of new Set(records.map(r=>r.action)))filter.add(new Option(actions[action],action));
  const render=()=>{
    list.replaceChildren();
    for(const r of records.filter(r=>!filter.value||filter.value===r.action)){
      const target=[r.subject,r.id,r.generation&&'第 '+r.generation+' 期',r.rotate&&'换钥',channels[r.kind],reasons[r.reason],r.epoch&&'v'+r.epoch].filter(Boolean);
      const item=el('div','mi-event',strong(actions[r.action]),el('span','',r.actor,...target.map(t=>' · '+t)),hint(date(r.at)));
      if(r.hash)item.append(el('details','',el('summary','','查看摘要'),el('code','',r.hash)));
      list.append(item);
    }
    if(!list.childElementCount)list.append(hint('暂无操作记录。'));
  };
  filter.onchange=render;
  render();
  card.firstChild.append(filter);
  card.append(list);
  return card;
}
export function watchIntake(panel,ref,api,denied,initial){
  const controller=new AbortController(),headers={'X-Mily-Session-Ref':ref};
  const request=(path,body)=>api(path,body?'POST':'GET',body,headers,controller.signal);
  let selected=initial,products=[],closed=false,saving=false,timer,dialog,query='',notice='';
  const status=hint('正在核对管理权限…');
  status.setAttribute('role','status');
  panel.replaceChildren(status);
  function confirm(row,action,description,fields={}){
    if(saving||dialog)return;
    const label=actions[action];
    const cancel=button('取消',()=>dialog.close());
    const reason=el('select');
    for(const [id,name] of Object.entries(reasons))if(id!=='cleared')reason.add(new Option(name,id));
    const details=el('div','mi-stack',el('h2','',label),strong(key(row)),el('p','',description));
    if(action==='pause')details.append(el('label','mi-row','暂停原因',reason));
    const submit=button(action==='renew'?label:'确认'+label,()=>{
      if(action==='pause')fields.reason=reason.value;
      dialog.close();
      void save(row,action,fields);
    },['withdraw','revoke-host','revoke-direct','reject'].includes(action)?'mi-danger':'mi-main');
    dialog=el('dialog','mi-dialog',details,line(cancel,submit));
    dialog.setAttribute('aria-label',label);
    const opened=dialog;
    dialog.onclose=()=>{opened.remove();if(dialog===opened)dialog=null;};
    panel.append(dialog);
    dialog.showModal();
    cancel.focus();
  }
  async function save(row,action,fields){
    if(closed||saving)return;
    saving=true;
    clearTimeout(timer);
    panel.inert=true;
    status.textContent='正在提交…';
    const decision=action==='approve'||action==='reject';
    try{
      const result=await request(decision?'businesses/'+key(row)+'/developer/'+action:'intake/'+key(row)+'/'+action,
        decision?{guard:row.review.guard,hash:row.review.pending.hash}:{guard:row.guard,...fields});
      if(!result.updated)throw Error('unconfirmed');
      notice=(action==='renew'?'续期已生效':'已完成'+actions[action])+' · '+key(row);
    }catch(error){
      if(closed)return;
      if(error.status===401)return denied();
      notice=error.status===409?'状态已变化，请重新核对。':'操作结果未确认，请核对权限、当前状态和审计记录。';
    }
    if(!closed){saving=false;panel.inert=false;await refresh();}
  }
  function invitation(row){
    const i=row.invitation;
    const card=box(line(title('developer','业务接入'),tag(states[i.state],i.state==='prepared'?'amber':'')));
    if(i.state==='direct_installation'){
      card.append(strong(i.installationId),hint('签名截止 · '+date(i.expiresAt)),
        line(tag(i.collector?'上报凭据已登记':'上报凭据已撤销'),tag(i.reader?'读取凭据已登记':'读取凭据已撤销')));
      if(i.collector||i.reader)card.append(line(button('撤销业务凭据',()=>confirm(row,'revoke-direct',
        '永久撤销 '+i.installationId+' 的上报和读取凭据。该操作不会撤销主机凭据。',{id:i.installationId}),'mi-danger')));
      return card;
    }
    if(!i.subject){
      card.append(hint(({not_invited:'请维护人在本地预签邀请。',expired:'签名已过期，业务访问已关闭。',
        withdrawn:'开发者入口和业务上报已关闭。主机授权单独管理。'})[i.state]??'无法验证邀请，请联系维护人。'));
      return card;
    }
    card.append(el('div','mi-fields',field('提交人',i.subject),field('审批人',i.reviewer),
      field('上限',i.maxSeries+' 条序列 · '+i.maxDailyPoints.toLocaleString('zh-CN')+' 点/日'),field('邀请截止',date(i.expiresAt))));
    const catalog=el('details','mi-catalog',el('summary','','获准指标 · '+i.metrics.length+' 项'));
    catalog.open=i.state==='prepared'||!!row.review?.pending;
    for(const metric of i.metrics)catalog.append(hint(metric.name+' · '+metric.id+' · '+metric.source+' · 每 '+metric.interval+' 秒'));
    catalog.append(hint('清单 SHA-256'),el('code','',i.manifestSha256));
    card.append(catalog);
    if(i.state==='prepared'){
      if(row.businessPaused)card.append(hint('业务接收暂停期间不可发放。'));
      else card.append(line(button('发放邀请',()=>confirm(row,'invite',
        '向 '+i.subject+' 开放开发者接入，交由 '+i.reviewer+' 审批。邀请于 '+date(i.expiresAt)+' 截止。仅开放站内入口。'),'mi-main'),
        hint('预签有效期 24 小时，不自动发送消息。')));
      card.append(line(button('取消预签',()=>confirm(row,'withdraw','作废这份待发放邀请。该操作不可恢复。'),'mi-danger')));
      return card;
    }
    card.append(line(tag(i.activeRevision?'当前 '+i.activeRevision:'尚无生效计划'),
      tag(i.publisherPaused?'产品方已暂停':'产品方未暂停',i.publisherPaused?'amber':''),hint('最近入库 · '+date(i.lastStoredAt))));
    const remaining=i.expiresAt-Date.now();
    card.append(line(tag('授权第 '+i.generation+' 期'),tag('凭据第 '+i.keyGeneration+' 版'),hint('expires_at '+i.expiresAt),
      ...(remaining<=6*3600000?[tag(remaining<=0?'已到期，请刷新':'不足 6 小时到期','amber')]:[])));
    if(i.renewal&&row.role==='manager'){
      const pending=i.renewal;
      const detail='第 '+pending.generation+' 期 · 至 '+date(pending.expiresAt);
      const warning=pending.rotate?'将立即停用旧业务凭据。请确认新凭据已安全交付。':'沿用现有业务凭据。';
      card.append(el('div','mi-change',strong('待续期 · '+detail),hint(warning+'暂停状态、指标计划和用量保持不变。'),
        line(button('确认续期',()=>confirm(row,'renew',detail+'。'+warning+'请同步更新发送器截止时间。'),'mi-main'),
          button('取消续期',()=>confirm(row,'cancel-renewal','丢弃这次预签，保持原有凭据和截止时间。')))));
    }else if(remaining>0&&remaining<=6*3600000&&row.role==='manager'){
      card.append(hint('请联系维护人在截止前预签续期，过期后不可恢复。'));
    }
    if(i.pendingRevision&&!row.review)card.append(hint('待审批 '+i.pendingRevision+' · 仅 '+i.reviewer+' 可决定'));
    if(row.review?.pending){
      const {report,changes,hash}=row.review.pending;
      const changeset=el('div','mi-change',strong('待审批 · '+report.revision),
        el('p','','生效后采集 '+row.review.pending.selected.join('、')),
        el('p','','新增 '+(changes.added.join('、')||'无')+'　移除 '+(changes.removed.join('、')||'无')),
        hint(report.series+' 条序列 · '+report.dailyPoints+' 点/日 · 每日变化 '+changes.dailyPointsDelta+' 点'),
        el('code','',hash));
      const options=line();
      if(row.businessPaused)options.append(hint('平台暂停期间不可批准。'));
      else options.append(button('批准生效',()=>confirm(row,'approve','切换到 '+report.revision+'，旧发送计划将失效。请核对变更及配额。'),'mi-main'));
      options.append(button('拒绝变更',()=>confirm(row,'reject','拒绝 '+report.revision+'，保持原计划。')));
      card.append(changeset,options);
    }
    if(row.role==='manager')card.append(line(button('撤回邀请',()=>confirm(row,'withdraw',
      '立即关闭这份邀请的开发者访问、下载和业务上报。不能恢复该邀请，主机凭据和产品查看权保持不变。'),'mi-danger')));
    return card;
  }
  function controls(row){
    const controls=box(line(title('diagnostics','接收控制'),hint('控制版本 '+row.epoch)));
    for(const [kind,name] of Object.entries(channels)){
      const held=row.holds.includes(kind);
      const covered=kind!=='all'&&row.holds.includes('all');
      const others=row.holds.filter(k=>k!==kind).map(k=>channels[k]);
      const message=held?'解除“'+name+'”的暂停。'+(others.length?'仍有暂停项 '+others.join('、')+'。':'')+'产品方开关与凭据保持原状。':
        '暂停“'+name+'”的新写入，保留历史数据。'+(kind!=='host'?'暂停期间不能通过业务审批。':'');
      controls.append(el('div','mi-control',strong(name),
        tag(held?'已暂停':covered?'受全部暂停限制':'未单独暂停',held||covered?'amber':''),
        button(held?'解除暂停':'暂停接收',()=>confirm(row,held?'resume':'pause',message,held?{kind,reason:'cleared'}:{kind}))));
    }
    controls.append(hint('暂停项可叠加。解除平台暂停不会打开产品方开关，也不会恢复撤销的凭据。'));
    return controls;
  }
  function hosts(row){
    const card=box(title('host','主机授权'));
    for(const h of row.hosts){
      const item=el('div','mi-control',el('div','',strong(h.id),hint('最近入库 · '+date(h.lastStoredAt))),
        tag(h.enabled?'已授权':'已撤销',h.enabled?'':'amber'));
      if(h.enabled)item.append(button('撤销凭据',()=>confirm(row,'revoke-host',
        '永久停用 '+h.id+' 的主机与应用上报凭据。其他主机及业务邀请保持原状。',{id:h.id}),'mi-danger'));
      card.append(item);
    }
    if(!row.hosts.length)card.append(hint('尚未登记主机。'));
    return card;
  }
  function draw(){
    dialog?.remove();dialog=null;
    const search=el('input');
    search.type='search';search.placeholder='查找产品或环境';search.value=query;
    search.setAttribute('aria-label',search.placeholder);
    const list=el('div','mi-list'),detail=el('div','mi-stack');
    const sidebar=box(line(strong('授权范围'),tag(String(products.length))),search,list);
    sidebar.classList.add('mi-side');
    const select=()=>{
      const matches=products.filter(r=>(r.name+' '+key(r)).toLowerCase().includes(query.trim().toLowerCase()));
      const row=matches.find(r=>key(r)===selected)??matches[0];
      list.replaceChildren();detail.replaceChildren();
      if(!row){list.append(hint('无匹配产品'));return;}
      selected=key(row);
      for(const r of matches){
        const link=button('',()=>{selected=key(r);select();},'mi-item');
        link.setAttribute('aria-pressed',String(r===row));
        link.append(strong(r.name),hint(key(r)),line(tag(phase(r),r.invitation.pendingRevision?'amber':''),
          ...(r.holds.length?[tag('有暂停','amber')]:[])));
        list.append(link);
      }
      const head=line(el('h2','mi-name',row.name),tag(row.environment,'amber'),hint(row.businessId),tag(role(row),'teal'));
      detail.append(head);
      const blocks=el('div',row.role==='manager'?'mi-columns':'mi-stack');
      if(row.role==='manager')blocks.append(el('div','mi-stack',invitation(row),hosts(row)),controls(row));
      else{
        if(row.businessPaused)blocks.append(tag('平台已暂停业务接收','amber'));
        blocks.append(invitation(row));
      }
      detail.append(blocks,audit(row.audit));
    };
    search.oninput=()=>{query=search.value;select();};
    select();
    status.textContent=notice||'仅限本地试接 · 接收权限与监控健康分开显示';
    const bar=line(status,button('刷新状态',()=>{notice='';void refresh(true);}));
    bar.classList.add('mi-bar');
    panel.replaceChildren(bar,el('div','mi-layout',sidebar,detail));
  }
  let requestId=0;
  async function refresh(force=false){
    if(closed||saving)return;
    const id=++requestId;
    clearTimeout(timer);
    try{
      const data=await request('intake');
      if(closed||saving||id!==requestId)return;
      if(!data.products.length)return denied();
      if(dialog){
        const before=products.find(r=>key(r)===selected);
        const now=data.products.find(r=>key(r)===selected);
        if(now&&now.role===before?.role&&JSON.stringify(now.guard??now.review.guard)===
          JSON.stringify(before.guard??before.review.guard))return;
        notice='权限或状态已变化，请重新核对。';
      }
      if(force||!panel.querySelector('.mi-layout')||notice||JSON.stringify(data.products)!==JSON.stringify(products)){
        products=data.products;
        draw();
        notice='';
      }
    }catch(error){
      if(closed||saving||id!==requestId)return;
      if([401,403,404].includes(error.status))return denied();
      products=[];dialog=null;
      status.textContent='无法确认当前权限或状态，请重新读取。';
      panel.replaceChildren(status,button('重新读取',()=>refresh(true)));
    }finally{
      if(!closed&&!saving&&id===requestId)timer=setTimeout(refresh,10000);
    }
  }
  void refresh();
  return ()=>{closed=true;clearTimeout(timer);controller.abort();panel.inert=false;panel.replaceChildren();};
}
