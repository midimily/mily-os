// Display integer nano-USD without rounding small but real charges down to zero.
export function usd(n) {
  const fraction=String(n%1e9).padStart(9,'0').replace(/0+$/,'').padEnd(2,'0');
  return '$'+Math.floor(n/1e9)+'.'+fraction;
}
const number=n=>n.toLocaleString('zh-CN');
function el(tag,cls,text){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
}
function metric(label,value,note){
  const block=el('div','usage-metric');
  block.append(el('span','muted',label),el('strong','',value),el('small','muted',note));
  return block;
}
function table(title,items,field){
  const box=el('section','usage-list card');
  box.append(el('h2','',title));
  if(!items.length){
    box.append(el('p','muted','当月尚无调用记录。'));
    return box;
  }
  const table=el('table'),head=el('thead'),line=el('tr'),body=el('tbody');
  const labels=[field==='day'?'日期 · UTC':'模型版本','请求','输入 token','输出 token','预估费用','待核预留'];
  for(const label of labels)line.append(el('th','',label));
  head.append(line);
  for(const entry of items){
    const row=el('tr');
    const empty=entry.calls===entry.held;
    const values=[entry[field],number(entry.calls),empty?'—':number(entry.input),empty?'—':number(entry.output),
      empty?'—':usd(entry.settled),entry.held?usd(entry.reserved):'—'];
    values.forEach((value,i)=>{
      const cell=el(i?'td':'th','',value);
      if(!i)cell.scope='row';
      else cell.dataset.label=labels[i];
      row.append(cell);
    });
    body.append(row);
  }
  table.append(head,body);
  box.append(table);
  return box;
}

function display(root,data,index,select){
  const period=data.periods[index],header=el('div','usage-heading');
  const toggle=el('div','usage-toggle');
  data.periods.forEach(({month},i)=>{
    const button=el('button','',i?'上月':'本月');
    button.title=month+' UTC';
    button.setAttribute('aria-pressed',String(i===index));
    button.onclick=()=>select(i);
    toggle.append(button);
  });
  header.append(el('h2','','OpenAI 用量与费用'),el('span','muted','平台汇总 · '+period.month+' UTC'),toggle);
  const summary=el('section','card usage-summary'),stats=el('div','usage-stats');
  const count=period.calls-period.held,tokenCount=period.input+period.output;
  const today=period.days.find(row=>row.day===new Date(data.asOf).toISOString().slice(0,10));
  const money=metric(index?'上月预估费用 · USD':'本月预估费用 · USD',usd(period.settled),index?'上月已结算':'今日已结算 '+usd(today?.settled??0));
  stats.append(money,metric(index?'按现行上限折算余额':'本月剩余额度',usd(period.remaining),'已扣除预留 '+usd(period.reserved)),
    metric('请求次数',number(period.calls),count+' 次已结算 · '+period.held+' 次待核'),
    metric('已结算 token',count?number(tokenCount):'—',count?'输入 '+number(period.input)+' · 输出 '+number(period.output):'暂无已结算用量'));
  const budget=el('div','usage-budget');
  budget.append(el('span','','按现行月限额计算 · 已占用 '+usd(period.settled+period.reserved)),
    el('span',period.warning?'usage-alert':'','预警 '+usd(data.warning)),el('span','','上限 '+usd(data.limit)));
  const meter=el('progress');
  meter.setAttribute('aria-label','已结算与预留占月预算的比例');
  meter.max=data.limit;meter.value=period.settled+period.reserved;
  summary.append(stats,budget,meter);
  if(data.pending)summary.append(el('p','usage-alert','平台有待核费用，已暂停新请求。请先核对 OpenAI 项目用量，待核记录可能来自更早月份。'));
  if(period.warning)summary.append(el('p','usage-alert','所选月份的已结算估算已达预警线。'));
  if(!index&&!period.remaining)summary.append(el('p','usage-alert','本月额度已用尽，平台已停止新的 OpenAI 调用。'));
  const note=el('details','billing-note');
  note.append(el('summary','','计费与限额规则'),
    el('p','muted','每月 1 日 00:00 UTC 重新计额。预留超过余额时拒绝调用，跨月待核仍暂停。'),
    el('p','muted','仅统计平台账本内的请求，含合成试验。费用按调用时费率估算，以 OpenAI 账单为准。'));
  note.open=root.querySelector('.billing-note')?.open??false;
  summary.append(note);
  const updated=new Date(data.asOf).toISOString().slice(0,19).replace('T',' ');
  root.replaceChildren(header,summary,table('按模型汇总',period.models,'model'),table('每日用量',period.days,'day'),
    el('p','fineprint','更新于 '+updated+' UTC · 平台估算，含预留。'));
}
export function watchUsage(root,fetchReport,denied){
  const controller=new AbortController();
  let timer,expiry,index=0;
  function message(text){
    root.replaceChildren(el('p','card muted',text));
  }
  async function refresh(){
    const start=performance.now();
    try{
      const report=await fetchReport(controller.signal);
      if(controller.signal.aborted)return;
      clearTimeout(expiry);
      const ttl=report.expiresInMs-(performance.now()-start);
      if(report.state==='stale'||ttl<=0)message('费用汇总已过期，等待下一次同步。');
      else if(report.state!=='available'||report.scope!=='platform'||!Number.isFinite(ttl))message('平台费用账本暂不可用，请检查 mily-os 汇总服务。');
      else{
        const draw=i=>{index=i;display(root,report,index,draw);};
        draw(index);
        expiry=setTimeout(()=>message('费用汇总已过期，等待下一次同步。'),ttl);
      }
    }catch(error){
      if(controller.signal.aborted)return;
      if([401,403,404,409].includes(error.status))return denied();
      message('暂时无法读取费用汇总，请稍后刷新。');
    }
    timer=setTimeout(refresh,60000);
  }
  message('正在读取平台用量…');
  void refresh();
  return ()=>{controller.abort();clearTimeout(timer);clearTimeout(expiry);root.replaceChildren();};
}
