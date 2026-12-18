"""Static, private trend sheet generated from the allowlisted container samples."""
from datetime import datetime, timezone
from html import escape
import math


def page(rows, report):
    samples=[r for r in rows if r['event']=='sample']
    if not samples:
        return None
    start,end=samples[0]['at'],samples[-1]['at']
    span=max(end-start,1)
    fmt=lambda t:datetime.fromtimestamp(t,timezone.utc).strftime('%m-%d %H:%M:%S')
    colors=['#00786a','#3967ac','#ad6325']
    def chart(label,field,scale,unit,limit=None):
        values=[s[field]/scale for s in samples]
        cap=limit or max(1,math.ceil(max(values)*1.15))
        drawing=[]
        for i,v in enumerate(values):
            x=8+960*(samples[i]['at']-start)/span
            y=138-130*v/cap
            if i and 30<=samples[i]['at']-samples[i-1]['at']<90:
                drawing.append(f'<path d="M{px:.2f} {py:.2f} L{x:.2f} {y:.2f}"/>')
            drawing.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="2"><title>{fmt(samples[i]["at"])} UTC · {v:.2f} {unit}</title></circle>')
            px,py=x,y
        return f'''<section><header><b>{label}</b><span>最新 {values[-1]:.2f} {unit}　采样最大 {max(values):.2f} {unit}</span></header>
          <div>{cap:.0f} {unit}</div><svg role="img" aria-label="{label}" viewBox="0 0 976 140">
          <path d="M8 8H968 M8 73H968 M8 138H968" stroke="#d8e7e5" fill="none"/>
          <g stroke="{colors.pop(0)}" fill="none" stroke-width="2">{''.join(drawing)}</g></svg>
          <header><div>0 · {fmt(start)}</div><div>{fmt(end)}</div></header></section>'''
    status='已核验完整区间' if report['complete'] else '采样中' if report['state']=='running' and report['fresh'] else '区间未验证'
    trend=report['trend'] or {}
    return f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>米立 AI · 持续运行趋势</title>
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <style>body{{max-width:980px;margin:40px auto;padding:0 4%;background:#f4f8f8;color:#18343f;font:16px/1.6 system-ui}}
      section{{margin:16px 0;border-radius:14px;background:white;border:1px solid #dde8e8;padding:20px 26px}}
      header{{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap}}
      div,small{{font-size:13px;color:#526b79}}span{{font-variant-numeric:tabular-nums}}b{{color:#006c60}}</style>
      <body><header><b>米立 AI　/　E033-C</b><span>本机隔离仿真 · {status}</span></header>
      <h1>完整平台运行趋势</h1><p>已记录 {len(samples)} / {report['expected']} 轮　·　单核平均使用 {escape(str(trend.get('cpuOneCoreMeanPct','—')))}%　·　OOM {samples[-1]['oom']} 次</p>
      <small>静态快照 · 所有时间为 UTC · 1 核，900 MiB，含仿真与测试进程 · 不代表 VPS 原生容量。断线处不插值。</small>
      {chart('容器内存','current',1024**2,'MiB',900)}
      {chart('双路写入与读回耗时','roundMs',1,'ms')}
      {chart('实例文件体积','storage',1024**2,'MiB')}
      <small>运行数据来自真实计时的签名平台与合成上报。业务健康未知。</small></body></html>'''
