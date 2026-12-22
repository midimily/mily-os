"""Summarize only the installed vite-ai robot unit on the current boot."""
import json
import re
import subprocess as sp
import time
from collections import Counter

STATES={'stored','duplicate','not_due','already_confirmed','new_scope','denied','protocol','queue',
        'clock','credentials','index','quota','session','network','pressure','pool','mysql_unavailable',
        'overflow','incomplete','identity','error','switch','unknown'}


def project(lines):
    ticks=[]
    for line in lines:
        row=json.loads(line)
        msg=row.get('MESSAGE')
        if not isinstance(msg,str):
            continue
        at=int(row['__REALTIME_TIMESTAMP'])//1000
        reason=re.fullmatch(r'E049 deferred (pressure|pool|switch|clock|unknown)',msg)
        if reason:
            ticks.append([at,reason[1],None,None])
        elif msg.startswith('E049 check failed.'):
            ticks.append([at,'error',None,None])
        elif msg.startswith('{"status":'):
            state=json.loads(msg)
            if set(state)!={'status','halt','slot','sequence','windowEnd','failures'}:
                continue
            if state['status'] not in STATES or any(type(state[k]) is not int or state[k]<0
                    for k in ('sequence','windowEnd')):
                continue
            ticks.append([at,state['status'],state['sequence'],state['windowEnd']])
    return ticks


def summarize(ticks):
    """Keep missing and ambiguous slots separate from confirmed pressure deferrals."""
    slots={}
    for at,status,seq,end in ticks:
        slots.setdefault(at//300000,[]).append((status,seq,end))
    if not slots:
        return None
    counts=Counter()
    pressure=longest=consecutive=previous=0
    for slot in range(min(slots),max(slots)+1):
        records=slots.get(slot,[])
        state=records[0][0] if len(records)==1 else ('ambiguous' if records else 'missing')
        counts[state]+=1
        pressure=pressure+1 if state=='pressure' else 0
        longest=max(pressure,longest)
        if state=='stored' and records[0][1] and records[0][2]==slot*300000:
            consecutive=consecutive+1 if consecutive and records[0][1]==previous+1 else 1
            previous=records[0][1]
        else:
            consecutive=0
    return dict(counts=dict(counts),longestPressure=longest,lastStoredRun=consecutive)


if __name__=='__main__':
    now=int(time.time())
    data=sp.check_output(['/usr/bin/journalctl','--boot','--quiet','--unit=viteai-e049.service',
                          '--since=@'+str(now-21600),'--lines=750','--no-pager',
                          '--output=json','--output-fields=MESSAGE'],timeout=8)
    print(json.dumps(dict(at=now*1000,ticks=project(data.splitlines()))))
