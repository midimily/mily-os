// Derived exclusively from the caller's already fenced diagnostic projection.
// Return stable codes and references, never values, cross-scope counts or free text.
export function prioritize(streams,platform,extension) {
  const findings=[];
  const add=(priority,code,refs=[])=>findings.push({priority,code,refs});
  if(platform.pulse.status!=='ready')add(1,'pulse');
  for(const stream of streams){
    const kind=stream.kind;
    if(stream.state!=='enabled'){
      add(2,'source',[kind]);
      continue;
    }
    const groups=new Map();
    for(const check of stream.checks){
      const id=check.checkId;
      let code;
      if(check.reason==='fresh'){
        if(check.status==='pass')continue;
        code=['service','live','ready'].includes(id)?'service_failure':
          kind==='host'?'host_failure':'task_failure';
      }else if(check.reason==='clock_skew')code='clock';
      else if(check.reason==='expired')code='expired';
      else if(check.sourceReason==='not_configured')code=id.startsWith('task-')?'task_off':'probe_off';
      else code=check.receivedAt===null?'absent':'unknown';
      if(!groups.has(code))groups.set(code,[]);
      groups.get(code).push(id);
    }
    for(const [code,ids] of groups)add(code.endsWith('_failure')?1:code.endsWith('_off')?3:2,code,ids);
  }
  if(extension){
    if(extension.utcPoints?.remaining===0)add(2,'quota');
    const gaps=extension.series.filter(s=>!['fresh','awaiting_first'].includes(s.state));
    if(gaps.length)add(2,'extension',gaps.map(s=>extension.series.indexOf(s)));
  }
  return {mode:'local',findings:findings.sort((a,b)=>a.priority-b.priority)};
}
