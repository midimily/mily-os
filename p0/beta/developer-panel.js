const prompt='只读核对获准的项目源码和测试，先说明业务终态、来源、去重和统计缺口。使用已验签的 mily-monitoring-onboard 在获准的新目录生成接入草稿、合成样本与测试。运行 node --test 和 node verify.mjs，列出版本差异、每日点数、所需权限和回退步骤。保留未知、缺报和零样本。不要读取凭据、业务明细或生产日志，不连接平台、不申请授权、不审批或发送数据。';
const time=stamp=>stamp?new Date(stamp).toLocaleString('zh-CN',{hour12:false}):'尚无记录';
const label=state=>({pending:'待复核',active:'生效中',rejected:'已拒绝',superseded:'已替换'}[state]??'未知');
function el(tag,cls,...children){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  node.append(...children);
  return node;
}
const row=(...items)=>el('div','line',...items);
const hint=text=>el('p','caption',text);
const title=text=>el('h2','',text);
const card=(...items)=>el('div','card dev-box',...items);
function button(text,run,cls=''){
  const node=el('button',cls,text);
  node.type='button';
  node.onclick=run;
  return node;
}
function save(file,data){
  const url=URL.createObjectURL(new Blob([data],{type:'application/octet-stream'}));
  const a=el('a');a.href=url;a.download=file;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function describe(item){
  const {report,changes,hash}=item;
  return el('div','dev-change',
    el('strong','',report.revision+' · '+report.series+' 条序列 · '+report.dailyPoints.toLocaleString('zh-CN')+' 点 / 日'),
    el('p','','新增 '+(changes.added.join('、')||'无')+'　移除 '+(changes.removed.join('、')||'无')),
    hint('每日变化 '+(changes.dailyPointsDelta>0?'+':'')+changes.dailyPointsDelta+' 点'),
    el('code','',hash));
}

export function watchDeveloper(panel,b,ref,api,denied){
  const base='businesses/'+encodeURIComponent(b.id)+'/'+encodeURIComponent(b.environment)+'/developer';
  const controller=new AbortController(),signal=controller.signal;
  let busy=false,timer,data,poll;
  const message=el('p','dev-message');
  message.setAttribute('role','status');
  const say=text=>{message.textContent=text;};
  function stop(){
    clearInterval(poll);clearTimeout(timer);controller.abort();panel.replaceChildren();data=null;
  }
  function fresh(){
    if(signal.aborted)return false;
    if(data&&Date.now()>=data.validUntil){stop();denied();return false;}
    return true;
  }
  async function perform(fn){
    if(!fresh()||busy)return;
    busy=true;
    panel.inert=true;
    say('');
    try{await fn();}
    catch(e){
      if(!fresh())return;
      if([401,403,404].includes(e.status)){stop();denied();return;}
      if(e.status===409)say('版本或状态已变化，请刷新后重新核对。');
      else say('操作未确认，请检查权限与文件完整性，刷新后核对结果。');
    }finally{busy=false;panel.inert=false;}
  }
  async function reload(note=''){
    const next=await api(base,'GET',undefined,{},signal);
    if(signal.aborted)return;
    if(next.businessId!==b.id||next.environment!==b.environment)throw Error('scope_changed');
    data=next;
    b.intake=data.intake;
    b.resourceMetrics=Boolean(next.active);
    document.getElementById('resources').hidden=!b.resourceMetrics;
    if(!fresh())return;
    clearTimeout(timer);
    timer=setTimeout(()=>{stop();denied();},Math.max(0,next.validUntil-Date.now()));
    render();
    say(note);
  }
  const post=(action,values={})=>api(base+'/'+action,'POST',{guard:data.guard,...values},{'X-Mily-Session-Ref':ref},signal);
  const change=(action,body,note)=>perform(async()=>{
    await post(action,body);
    if(fresh())await reload(note);
  });
  function editor(){
    const {active,pending,previous,catalog,role}=data;
    const box=card(title(role==='publisher'?'选择业务指标':'复核业务指标'));
    const inputs=[];
    const preview=el('div','dev-box');
    const permitted=role==='publisher'&&!pending&&!data.intake.businessPaused;
    for(const d of catalog){
      const checked=(pending??active)?.selected.includes(d.id)??false;
      const detail=el('span','dev-detail',el('strong','',d.name),el('code','',d.id+' · '+d.template+' · '+d.version),
        hint(d.source+' · '+d.unit+' · 每 '+d.interval+' 秒'));
      const tag=active?.selected.includes(d.id);
      const line=el('label','dev-metric');
      if(permitted){
        const input=el('input');input.type='checkbox';input.value=d.id;input.checked=checked;
        input.onchange=()=>{preview.replaceChildren();markSelection();};
        inputs.push(input);line.append(input);
      }
      line.append(detail,el('span',tag?'dev-on':'caption',pending&&tag!==checked?(checked?'待新增':'待移除'):tag?'已启用':'未启用'));
      box.append(line);
    }
    function markSelection(){
      for(const input of inputs){
        const tag=input.parentElement.lastElementChild;
        const enabled=Boolean(active?.selected.includes(input.value));
        tag.textContent=input.checked===enabled?(enabled?'已启用':'未启用'):input.checked?'拟新增':'拟移除';
        tag.className=input.checked===enabled&&enabled?'dev-on':'caption';
      }
    }
    if(pending){
      box.append(describe(pending));
      if(role==='reviewer'){
        box.append(hint('批准后立即切换计划，旧计划的未确认批次将无法提交。请先与发送方确认已停调度并排空队列。'),
          row(data.intake.businessPaused?hint('平台暂停期间无法批准。'):button('批准生效',()=>change('approve',{hash:pending.hash},'新计划已生效，请核对清单并切换发送器。'),'dev-primary'),
              button('拒绝变更',()=>change('reject',{hash:pending.hash},'已拒绝，原计划保持不变。'))));
      }else box.append(hint('已提交，等待另一位获权人员复核。复核前保持原计划。'));
    }else if(permitted){
      const review=selected=>perform(async()=>{
        if(!selected.length){say('请选择至少一项，暂停全部业务写入请使用停采。');return;}
        if(JSON.stringify(selected)===JSON.stringify(active?.selected)){say('选择与生效清单一致。');return;}
        const result=await post('preview',{selected});
        if(!fresh())return;
        const {hash}=result.preview;
        preview.replaceChildren(describe(result.preview),button('提交复核',
          ()=>change('submit',{selected,hash},'已提交复核。'),'dev-primary'));
      });
      const tools=row(button('预览变更',()=>review(inputs.filter(i=>i.checked).map(i=>i.value)),'dev-primary'));
      if(previous)tools.append(button('回退到上一版',()=>{
        for(const input of inputs)input.checked=previous.includes(input.value);
        preview.replaceChildren();markSelection();
        void review(previous);
      }));
      box.append(tools,preview,hint('回退会生成新修订号，仍需提交复核。清单切换前请排空旧队列。'));
    }else box.append(hint(data.intake.businessPaused?'平台恢复接收后才能提交变更。':'暂无待复核变更。请由提交人选择获准指标。'));
    return box;
  }
  function state(){
    const {active,role,paused,utcPoints,lastStoredAt}=data;
    const box=card(title('生效计划'));
    if(!active){
      box.append(hint('尚未启用业务指标。选择已获准的指标，预览成本并提交复核。主机可以独立接入。'));
      return box;
    }
    box.append(el('strong','dev-version',active.report.revision),hint('当日已用 '+(utcPoints?.used??'未知')+' / '+data.maxDailyPoints+' 点'),
      hint('本版最近入库　'+time(lastStoredAt)),hint('清单 SHA-256'),el('code','',active.hash),
      hint('计划修订号'),el('code','',active.plan));
    if(active.base)box.append(hint('上一版清单摘要 · base_sha256'),el('code','',active.base));
    const actions=row(button('保存生效清单',()=>perform(async()=>{
      const latest=await api(base,'GET',undefined,{},signal);
      if(!fresh())return;
      if(latest.active?.hash!==active.hash){await reload('计划已变化，请重新核对。');return;}
      save('manifest.json',JSON.stringify(latest.active.manifest,null,2)+'\n');
    })));
    if(role==='publisher'&&!(paused&&data.intake.businessPaused)){
      actions.append(button(paused?'恢复业务写入':'暂停业务写入',()=>{
        const action=paused?'resume':'pause';
        change(action,{},paused?'已恢复接收。请核对发送器状态。':'已拒绝新业务写入。主机和已入库数据不受影响。');
      }));
    }
    box.append(actions,hint('先停本地调度，再暂停接收。恢复后核对发送器和页面回执。'));
    return box;
  }
  function receipts(){
    const box=card(title('接入对账'),hint('主机最近入库'));
    if(!data.hosts.length)box.append(hint('尚未登记主机，可单独上报业务。'));
    for(const h of data.hosts)box.append(row(el('strong','',h.id),hint(h.enabled?time(h.lastStoredAt):'已撤权')));
    box.append(hint('业务指标 · 最近证据入库'));
    const quality={fresh:'有效',missing:'缺报',awaiting_first:'等待首报',overdue:'首报逾期',partial:'部分有效',
      no_samples:'零样本',expired:'已过期',empty_sample:'空样本',clock_skew:'时钟偏差',revoked:'已撤权'};
    if(!data.active)box.append(hint('等待首份业务计划。'));
    for(const s of data.series)box.append(row(el('strong','',s.definitionId),el('span','',quality[s.state]??'未知'),hint(time(s.receivedAt))));
    box.append(hint('入库仅证明接收成功。刷新状态可重新核对，健康状况请查看监控总览。'));
    return box;
  }
  function materials(){
    const box=card(title('接入工具与 AI 智能体'));
    const kit=data.kit;
    if(!kit){box.append(hint('工具包已过期或完整性校验未通过，已停止下载。'));return box;}
    const [bundle,...files]=kit.files;
    async function download(f){
      const r=await fetch('/monitor/api/'+base+'/files/'+f.name,{headers:{'X-Mily-Request':'monitor'},
        credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])});
      if(!r.ok)throw Object.assign(Error(),{status:r.status});
      const bytes=await r.arrayBuffer();
      const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
      if(bytes.byteLength!==f.bytes||sha!==f.sha256)throw Error('digest_mismatch');
      if(fresh()){save(f.name,bytes);say('下载内容摘要已核对，使用前请独立验签。');}
    }
    const get=f=>()=>perform(()=>download(f));
    const list=el('details','',el('summary','','查看版本与单独下载'));
    for(const f of files)list.append(el('div','dev-file',button(f.name+' · '+f.bytes+' B',get(f),'link'),el('code','',f.sha256)));
    const instructions=el('details','',el('summary','','查看离线自测步骤'),
      hint('使用 Node.js 22.22 或 24.19 和 Python 3。展开套件后，先按独立渠道核对验签器和公钥。仅将验签后的离线 Skill 交给智能体。'),
      el('code','','node verify.mjs release trust/verify.pem skill beta-multi-v1 mily-monitoring-onboard'),
      el('code','','node mily-monitoring-onboard/scripts/starter.mjs init both PROJECT ENV monitoring'),
      hint('将 PROJECT 和 ENV 替换为获准范围。进入新目录执行 node --test 和 node verify.mjs，结果应为 reported:false。'),
      hint(prompt));
    box.append(hint(kit.version+' · '+kit.receiver+' · 主机 v1 / 业务 v2 · 本机候选'),
      row(button('下载完整套件 · '+Math.ceil(bundle.bytes/1024)+' KB',get(bundle),'dev-primary'),
        button('复制智能体任务',()=>perform(async()=>{await navigator.clipboard.writeText(prompt);say('已复制离线任务说明。');}))),
      hint('签发于 '+time(kit.issuedAt)+'　有效至 '+time(kit.expiresAt)),el('code','',bundle.sha256),instructions,list);
    return box;
  }
  function render(){
    const {role,paused,active,pending,history}=data;
    const left=el('div','dev-stack',editor(),materials());
    const log=card(title('变更记录'));
    if(!history.length)log.append(hint('暂无清单变更。'));
    for(const h of history)log.append(row(el('strong','',h.revision),label(h.state),hint(time(h.decided??h.requested))));
    const badge=paused?'产品方已暂停业务写入':pending?'待复核':active?'计划已生效':'等待首份计划';
    const head=el('div','dev-head',el('div','',row(el('strong','',b.id+' / '+b.environment),
      el('span','dev-tag',badge)),hint((role==='publisher'?'提交人':'复核人')+' · '+data.installationId+' · 授权第 '+data.guard.generation+' 期 · 凭据第 '+data.keyGeneration+' 版 · 邀请到期 '+time(data.expiresAt)+' · expires_at '+data.expiresAt)),
      button('刷新状态',()=>perform(()=>reload('已更新。'))));
    const {hostPaused,businessPaused}=data.intake;
    const affected=hostPaused&&businessPaused?'主机和业务':hostPaused?'主机':'业务';
    const notice=hostPaused||businessPaused?el('div','dev-hold',
      el('strong','','平台已暂停'+affected+'接收'),
      el('p','','仅平台操作员可解除。已入库数据仍按原时限过期。请先停对应发送器，恢复后核对队首和新回执。')):null;
    panel.replaceChildren(head,...(notice?[notice]:[]),message,el('div','dev-grid',left,el('div','dev-stack',state(),receipts(),log)));
  }
  panel.replaceChildren(message,button('重新读取',()=>perform(()=>reload())));
  // Refresh only on a changed platform decision. Access loss clears the form.
  poll=setInterval(async()=>{
    if(!fresh()||busy||!data)return;
    try{
      const state=await api(base+'/access','GET',undefined,{'X-Mily-Session-Ref':ref},signal);
      if(!signal.aborted&&(state.intakeEpoch!==data?.guard.intakeEpoch||state.generation!==data?.guard.generation))
        await perform(()=>reload('平台接收权限已变更，请重新核对。'));
    }
    catch{if(!signal.aborted){stop();denied();}}
  },10000);
  void perform(()=>reload());
  return stop;
}
