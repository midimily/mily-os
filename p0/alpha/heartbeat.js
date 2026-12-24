// Only the existing, authorized one-hour v1 series can fill the overview.
const ids=[['cpu','memory','disk','inode','uptime'],['service','live','ready']];
const minute=60000;
const time=t=>new Date(t).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});

export function minuteHistory(data,b,elapsed){
  const {scope,window,width,start,evaluatedAt,authorizationExpiresAt,groups}=data;
  if(scope?.businessId!==b.id||scope.environment!==b.environment||window!=='1h'||width!==minute||
    ![start,evaluatedAt,authorizationExpiresAt,elapsed].every(Number.isSafeInteger)||elapsed<0||
    start!==(Math.floor(evaluatedAt/minute)-59)*minute||!Array.isArray(groups))throw Error('invalid_history');
  const left=Math.min(minute,authorizationExpiresAt-evaluatedAt)-elapsed;
  if(left<=0)throw Error('expired_history');
  const series={};
  (b.baseProfile==='host'?ids.slice(0,1):ids).forEach((keys,i)=>{
    const group=groups[i];
    if(group?.series?.length!==keys.length)throw Error('missing_history');
    for(const [n,id] of keys.entries()){
      const row=group.series[n];
      if(row.id!==id||!Array.isArray(row.points)||row.points.length!==60)throw Error('invalid_series');
      series[id]=row.points.map(p=>{
        if(p===null)return null;
        if(!Number.isSafeInteger(p.count)||p.count<1||![p.value,p.min,p.max].every(Number.isFinite)||
          p.min<0||p.min>p.value||p.value>p.max||(id!=='uptime'&&p.max>1)||
          (i===1&&![p.min,p.max,p.value].every(Number.isInteger)))throw Error('invalid_minute');
        return i===1?p.min:p.value;
      });
    }
  });
  return {start,series,left};
}

function heartbeat(root,points,start){
  let index=59;
  const label=root.dataset.title;
  const info=document.createElement('span');
  info.className='beat-tip';
  root.setAttribute('role','slider');
  root.setAttribute('aria-label',label+'，最近一小时，使用方向键查看');
  root.setAttribute('aria-valuemin','1');
  root.setAttribute('aria-valuemax','60');
  root.tabIndex=0;
  for(const value of points){
    const bar=document.createElement('i');
    bar.className=value===1?'up':value===0?'down':'gap';
    root.append(bar);
  }
  root.append(info);
  function select(i){
    root.children[index].classList.remove('inspected');
    index=Math.min(59,Math.max(0,i));
    const text=time(start+index*minute)+' · '+(points[index]===1?'通过':points[index]===0?'含失败':'无观测');
    info.textContent=text;
    root.children[index].classList.add('inspected');
    root.setAttribute('aria-valuenow',String(index+1));
    root.setAttribute('aria-valuetext',text);
    info.classList.toggle('right',index>29);
  }
  select(index);
  root.onpointermove=root.onpointerdown=e=>{
    const rect=root.getBoundingClientRect();
    select(Math.floor((e.clientX-rect.left)*60/rect.width));
  };
  root.onkeydown=e=>{
    if(['ArrowRight','ArrowLeft','Home','End'].includes(e.key)){
      e.preventDefault();
      select(({ArrowRight:index+1,ArrowLeft:index-1,Home:0,End:59})[e.key]);
    }
  };
}

function svg(tag,attrs){
  const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [name,value] of Object.entries(attrs))el.setAttribute(name,String(value));
  return el;
}
function sparkline(root,points){
  const chart=svg('svg',{viewBox:'0 0 240 32',preserveAspectRatio:'none','aria-hidden':true});
  let path=[];
  const flush=()=>{
    if(path.length===1)chart.append(svg('circle',{cx:path[0][0],cy:path[0][1],r:1.8,fill:'currentColor'}));
    if(path.length>1){
      const d='M'+path.map(pair=>pair.join(' ')).join(' L');
      chart.append(svg('path',{d:d+' V32 H'+path[0][0]+' Z',fill:'currentColor',opacity:0.09}),
        svg('path',{d,stroke:'currentColor',fill:'none','stroke-width':1.7,'vector-effect':'non-scaling-stroke'}));
    }
    path=[];
  };
  // Percentages share one 0–100% axis. Never bridge a gap.
  points.forEach((n,i)=>{if(n===null)flush();else path.push([2+i*4,30-n*28]);});
  flush();
  root.append(chart);
  root.title='近 1 小时 · '+points.filter(v=>v!==null).length+' / 60 分钟有观测';
}

export function showHistory(root,history,message='历史暂不可用'){
  for(const target of root.querySelectorAll('[data-history]')){
    const id=target.dataset.history,points=history?.series[id];
    const fresh=document.createElement('div');
    fresh.className=target.className;
    fresh.dataset.history=id;
    fresh.dataset.title=target.dataset.title;
    if(!points||(!fresh.classList.contains('beats')&&!points.some(n=>n!==null))){
      fresh.textContent=points?'暂无观测':message;
    }else if(fresh.classList.contains('beats'))heartbeat(fresh,points,history.start);
    else sparkline(fresh,points);
    const focused=target===document.activeElement;
    target.replaceWith(fresh);
    if(focused&&fresh.tabIndex===0)fresh.focus({preventScroll:true});
  }
  const range=root.querySelector('.beat-range');
  if(range)range.textContent=history?time(history.start)+' – '+time(history.start+59*minute):'近 1 小时';
}
