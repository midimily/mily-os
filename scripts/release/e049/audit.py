"""Attended E049 readback. No setup, receipt issuance, forced samples or model calls."""
from pathlib import Path
import inspect  # Load stdlib before adding the directory containing the maintenance inspect.py.
import json
import os
import re
import runpy
import subprocess as sp
import sys
import time

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from local import terminal,save,fixed_program
from ticks import STATES,summarize
from review import require,ROOT
import activate
from activate import active,verified,remote,sender_status,PRIVATE


def sender(raw):
    report=json.loads(next(line for line in raw.splitlines() if line.startswith(b'{"status":')))
    require(set(report)=={'status','halt','slot','sequence','windowEnd','failures'})
    require(all(type(report[k]) is int and report[k]>=0 for k in ('slot','sequence','windowEnd','failures')))
    require(type(report['halt']) is bool and re.fullmatch('[a-z_]{2,24}',report['status']))
    reason=re.search(rb'^lastDeferred=(pressure|pool|switch|clock|unknown)$',raw,re.M)
    return dict(report,enabled=active(raw),deferred=reason[1].decode() if reason else None)


def compare(src,bot):
    w=bot.get('window')
    if bot['state']!='configured' or not w:return 'missing'
    if not src['enabled'] or src['halt']:return 'stopped'
    if not src['sequence'] or src['windowEnd']!=w['end'] or not (w['end']<=src['slot'] and
            bot['issuedAt']<=w['end']-300000 and w['end']<=w['received']<bot['expiresAt']):
        return 'unmatched'
    if not w['current']:return 'expired'
    if src['deferred'] or src['status'] not in ('stored','duplicate'):return 'previous_only'
    return 'matched'


def same_window(result,page):
    # Never combine adjacent windows when an upload happens during a login.
    if (result.get('comparison')!='matched' or result['scope']!=page.get('scope') or
            result['release']!=page.get('release')):
        return False
    bot=result['bot']
    w=bot['window']
    at=page['evaluatedAt']
    if (w['received']!=page['receivedAt'] or not page.get('expiresAt') or
            not w['received']<=at<min(bot['expiresAt'],page['expiresAt'])):
        return False
    total=w['sent']+w['failed']+w['unknown']
    if not total:
        return page['quality']=='no_samples' and page.get('value') is None
    return (page['quality']==('partial' if w['unknown'] else 'fresh') and
            page.get('value')==dict(total=total,sent=w['sent'],failed=w['failed'],
                                    unknown=w['unknown'],windowEnd=w['end']))


def recent_ticks(source):
    raw=source(fixed_program((HERE/'ticks.py').read_text()),timeout=16)
    data=json.loads(raw)
    require(set(data)=={'at','ticks'} and abs(data['at']-time.time()*1000)<90000)
    require(type(data['ticks']) is list and len(data['ticks'])<=750)
    for at,event,seq,end in data['ticks']:
        require(type(at) is int and data['at']-21600000<=at<=data['at']+10000 and
                event in STATES and all(x is None or type(x) is int and x>=0 for x in (seq,end)))
    summary=summarize(data['ticks'])
    save(PRIVATE,'ticks',dict(scope='vite-ai/production',metric='bot_delivery',**data))
    if summary:
        print('vite-ai · 近六小时本次开机可见的机器人调度记录（可能不完整）',summary['counts'],
              '· 最长连续压力退让',summary['longestPressure'],'轮 · 末尾连续同窗入库回执',
              summary['lastStoredRun'],'轮',flush=True)
    else:
        print('未见机器人调度事件，覆盖情况未知。')


def platform_read(call):
    field=runpy.run_path(str(HERE.parent/'alpha/field.py'))
    joint=field['joint']
    raw=call(joint.command(*field['select'](activate.RELEASE)),timeout=110)
    raw,edition=field['normalize'](raw)
    require(edition==activate.RELEASE)
    now=time.time_ns()//1000000
    b,archive,_,timer,dates=joint.collect(raw,now)
    require(b['release']==activate.RELEASE and b['scope']=='vite-ai/production')
    folder=ROOT/'.local'/edition[:4]
    field['save_pair'](b,archive,folder)
    summary=joint.summary(b,archive,timer,dates,'not_checked')
    joint.save(summary,folder/'joint')
    return dict(minutes=b['serviceMinutes'],gaps=b['gaps'],timer=timer,backups=len(dates))


def main():
    require(sys.argv[1:] in ([],['--ticks'],['--e050']) and sys.stdin.isatty() and sys.stdout.isatty())
    if sys.argv[1:]==['--e050']:
        activate.use_dashboard()
    os.umask(0o077)
    os.chdir(ROOT)
    kit=verified()
    if sys.argv[1:]==['--ticks']:
        print('仅汇总 vite-ai 机器人定时器近六小时的事件类型和序号。无需 MySQL 密码，无需网页登录。')
        with terminal('vite-ai') as source:
            recent_ticks(source)
        return
    result=dict(scope='vite-ai/production',release=activate.RELEASE,checkedAt=int(time.time()*1000))
    print('企微机器人 · 只读核对定时器、最近发送、平台入库和运行证据。无需 MySQL 密码。')
    try:
        with terminal('vite-ai') as source:
            result['sender']=sender(sender_status(source))
            print('vite-ai',json.dumps(result['sender']),flush=True)
            try:recent_ticks(source)
            except Exception:print('定时事件未完成统计，历史调度情况未知。')
    except Exception as exc:
        result['sourceError']=type(exc).__name__
    try:
        with terminal('mily-os') as platform:
            try:
                result['bot']=remote(platform,kit)
            except Exception as exc:
                result['botError']=type(exc).__name__
            try:
                result['platform']=platform_read(platform)
            except Exception as exc:
                result['platformError']=type(exc).__name__
    except Exception as exc:
        result['connectionError']=type(exc).__name__
    if 'sender' in result and 'bot' in result:
        result['comparison']=compare(result['sender'],result['bot'])
    save(PRIVATE,'audit',result)
    print('现场只读核对',json.dumps(result,ensure_ascii=False),flush=True)
    print('请在新打开的 Chrome 窗口登录 mily-os，工具仅观察生产智能诊断显示，完成后自动关闭。',flush=True)
    page=json.loads(sp.check_output(['node',HERE/'audit-page.mjs'],timeout=260))
    matched=same_window(result,page)
    save(PRIVATE,'readback',dict(**result,page=page,matched=matched))
    print('mily-os · 已核对生产页面',json.dumps(page,ensure_ascii=False))
    if not matched:
        print('未能核实同一有效窗口。请核对退让、入库时间和网页读取时间，不要重复签发。')
        sys.exit(2)
    print('vite-ai 发送、mily-os 入库和智能诊断显示一致。', '零样本，暂无投递率。'
          if page['quality']=='no_samples' else '已核对投递率及三项计数。')
    if 'platform' not in result:
        print('平台运行证据仍待核对。')
        sys.exit(2)


if __name__=='__main__':
    try:main()
    except (Exception,KeyboardInterrupt) as exc:
        sys.exit('只读核对未全部完成。已保存的回执仍有效。'+type(exc).__name__)
