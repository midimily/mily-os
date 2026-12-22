const names={cpu:'CPU 使用率',memory:'内存使用率',disk:'根分区使用率',inode:'Inode 使用率',uptime:'运行时长',
  service:'服务进程',live:'存活探测',ready:'就绪探测',heartbeat:'最近心跳',success:'最近成功',backlog:'积压数量',oldest:'最久等待',ratio:'成功比例'};
const periods={'1h':'1 小时','24h':'24 小时','7d':'7 天'};
const units={ '1h':60000,'24h':900000,'7d':3600000 };
const clock=t=>new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const binary=id=>['service','live','ready'].includes(id);
const instant=id=>['success','heartbeat'].includes(id);
const fraction=id=>['cpu','memory','disk','inode','ratio'].includes(id);
function show(id,n) {
  if(n==null)return '无观测';
  if(instant(id))return clock(n);
  if(binary(id))return n?'通过':'失败';
  if(fraction(id))return (100*n).toFixed(1)+'%';
  if(id==='uptime')return (n/86400).toFixed(1)+' 天';
  return n.toLocaleString('zh-CN')+(id==='oldest'?' 秒':'');
}
function el(tag,cls,text) {
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!=null)node.textContent=text;
  return node;
}
function svg(tag,attrs) {
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
  return node;
}
function chart(data,{id,points}) {
  const card=el('section','card trend-card');
  const valid=points.filter(p=>p?.value!=null);
  const meta=el('div','trend-meta');
  const title=el('div');
  title.append(el('h2',null,names[id]),el('span','caption',valid.length+' / '+points.length+' 个时段有值'));
  meta.append(title);
  const count=valid.reduce((n,p)=>n+p.count,0);
  if(!valid.length) {
    card.append(meta,el('p','trend-blank',points.some(p=>p?.total==='0')?'当前窗口为零样本，比例未知':'当前窗口暂无有效观测'));
    return card;
  }
  const last=valid.at(-1);
  const value=el('strong',null,show(id,last.value));
  if(binary(id)&&last.value===0)value.className='trend-failure';
  const head=el('div','trend-recent');
  head.append(value,el('span','caption','末个有值时段 · '+clock(data.start+points.lastIndexOf(last)*data.width)));
  meta.append(head);
  const detail=el('p','trend-point');
  const stats=el('div','trend-stats');
  const min=Math.min(...valid.map(p=>p.min??p.value)),max=Math.max(...valid.map(p=>p.max??p.value));
  if(id==='ratio') {
    const sum=key=>valid.reduce((n,p)=>n+BigInt(p[key]),0n);
    stats.append(el('span',null,'累计 '+show(id,Number(sum('success'))/Number(sum('total')))),
      el('span',null,'总数 '+sum('total')),el('span',null,'未知 '+sum('unknown')));
  } else if(instant(id))stats.append(el('span',null,'窗口内最晚事件 '+clock(max)));
  else if(binary(id)) {
    const failed=valid.filter(p=>p.min===0).length;
    stats.append(el('span',null,count+' 次有效检查'),el('span',failed?'trend-failure':null,failed+' 个时段出现失败'));
  } else stats.append(el('span',null,'最低 '+show(id,min)),el('span',null,'最高 '+show(id,max)),el('span',null,count+' 次观测'));
  const graph=el('div','trend-plot');
  const drawing=svg('svg',{viewBox:'0 0 600 120',preserveAspectRatio:'none','aria-hidden':true});
  const w=600/points.length;
  const bottom=instant(id)?Math.min(min,data.start):0;
  const ceiling=instant(id)?Math.max(max,data.evaluatedAt):fraction(id)||binary(id)?1:Math.max(1,max);
  const y=n=>110-(n-bottom)*100/Math.max(1,ceiling-bottom);
  for(const line of [10,60,110])drawing.append(svg('line',{x1:0,x2:600,y1:line,y2:line,stroke:'#dce7e8'}));
  points.forEach((p,i)=>{
    const x=i*w;
    if(p?.value==null) {
      drawing.append(svg('rect',{x,y:106,width:w*.75,height:4,fill:'#c6d3d9'}));
      return;
    }
    const bad=binary(id)&&p.min===0;
    const top=y(p.value);
    drawing.append(svg('rect',{x,y:top,width:w*.83,height:Math.max(3,113-top),fill:bad?'#ad3627':'#00887b',rx:1}));
    if(p.max>p.min&&!binary(id))drawing.append(svg('line',{x1:x+w*.42,x2:x+w*.42,y1:y(p.min),y2:y(p.max),stroke:'#153f4c','stroke-width':1.6}));
  });
  const cursor=svg('rect',{x:0,y:0,width:w,height:118,fill:'#0b3444','fill-opacity':.13});
  drawing.append(cursor);
  graph.append(drawing);
  graph.tabIndex=0;
  graph.setAttribute('role','slider');
  graph.setAttribute('aria-label',names[id]+'，使用左右键查看历史');
  graph.setAttribute('aria-valuemin','1');
  graph.setAttribute('aria-valuemax',String(points.length));
  let index;
  function inspect(i) {
    index=Math.max(0,Math.min(points.length-1,i));
    const point=points[index];
    const at=data.start+index*data.width;
    const parts=[clock(at),point?.total==='0'?'零样本':show(id,point?.value)];
    if(point?.total!=null)parts.push(point.success+' / '+point.total,'未知 '+point.unknown);
    else if(point) {
      if(binary(id)&&point.min===0)parts.push('含失败');
      else if(!instant(id)&&point.min!==point.max)parts.push(show(id,point.min)+' 至 '+show(id,point.max));
      parts.push(point.count+' 次');
    }
    detail.textContent=parts.join(' · ');
    graph.setAttribute('aria-valuenow',String(index+1));
    graph.setAttribute('aria-valuetext',detail.textContent);
    cursor.setAttribute('x',String(index*w));
  }
  graph.onpointermove=graph.onpointerdown=e=>{
    const box=graph.getBoundingClientRect();
    inspect(Math.floor((e.clientX-box.left)*points.length/box.width));
  };
  graph.onkeydown=e=>{
    if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();inspect(index+(e.key==='ArrowRight'?1:-1));}
  };
  inspect(points.lastIndexOf(last));
  const axis=el('div','trend-axis');
  axis.append(el('span',null,clock(data.start)),el('span',null,clock(data.evaluatedAt)));
  card.append(meta,stats,graph,axis,detail);
  return card;
}
export function watchTrends(root,b,request,denied,initialSeries) {
  let stopped=false,serial=0,poll,expiry,controller,range='1h',selected=0;
  const toolbar=el('div','trend-toolbar'),tabs=el('div','trend-periods'),picker=el('select'),content=el('div');
  picker.setAttribute('aria-label','趋势指标组');
  toolbar.append(picker,tabs);
  root.replaceChildren(toolbar,content);
  for(const [id,name] of Object.entries(periods)) {
    const button=el('button',null,name);
    button.type='button';
    button.onclick=()=>{range=id;void load();};
    tabs.append(button);
  }
  function clear(text) {
    picker.onchange=null;
    picker.replaceChildren();
    picker.hidden=true;
    content.textContent=text;
  }
  function display(data) {
    if(!data.groups.length){clear('当前业务尚无已授权的趋势来源。');return;}
    if(initialSeries){
      selected=data.groups.findIndex(g=>g.series.some(row=>row.id===initialSeries));
      initialSeries=undefined;
      if(selected<0)selected=0;
    }
    if(selected>=data.groups.length)selected=0;
    picker.hidden=false;
    picker.replaceChildren(...data.groups.map((g,i)=>new Option(g.label,String(i))));
    picker.selectedIndex=selected;
    picker.onchange=()=>{selected=picker.selectedIndex;draw();};
    function draw() {
      const group=data.groups[selected];
      const grid=el('div','trend-grid');
      for(const series of group.series)grid.append(chart(data,series));
      content.replaceChildren(el('p','trend-note','每格 '+(data.width/60000)+' 分钟 · 灰色缺样 · 红色含失败'),
        grid,el('p','fineprint','浏览器本地时间 · 首尾时段可能不完整 · 历史数据仅供回溯'));
    }
    draw();
  }
  async function load() {
    const current=++serial,start=Date.now(),tick=performance.now();
    clearTimeout(expiry);clearTimeout(poll);controller?.abort();
    controller=new AbortController();
    [...tabs.children].forEach((button,i)=>button.setAttribute('aria-pressed',String(range===Object.keys(periods)[i])));
    clear('正在读取趋势…');
    try {
      const data=await request(range,controller.signal);
      if(stopped||serial!==current)return;
      const left=data.authorizationExpiresAt-data.evaluatedAt-Math.ceil(Math.max(Date.now()-start,performance.now()-tick));
      if(data.scope?.businessId!==b.id||data.scope.environment!==b.environment||data.window!==range||
        data.width!==units[range]||!Number.isSafeInteger(left)||left<=0)throw Error('invalid_trend');
      display(data);
      expiry=setTimeout(()=>{if(serial===current)clear('授权已到期，请刷新。');},Math.min(left,2147483647));
      poll=setTimeout(load,Math.min(left,60000));
    } catch(e) {
      if(stopped||serial!==current)return;
      if([401,403,404,409].includes(e.status)){denied();return;}
      clear('趋势暂不可用，请稍后重试。');
      poll=setTimeout(load,60000);
    }
  }
  void load();
  return ()=>{stopped=true;controller.abort();clearTimeout(poll);clearTimeout(expiry);picker.onchange=null;root.replaceChildren();};
}
