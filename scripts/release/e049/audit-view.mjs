// Shared assertions for the attended readback and the isolated signed UI exercise.
import assert from 'node:assert/strict';

const labels={fresh:'证据完整',partial:'部分有效',missing:'无观测',no_samples:'零样本',
  expired:'已过期',clock_skew:'时间异常'};

export async function verifyRobot(card,p,ranked){
  if(p){
    assert(Object.hasOwn(labels,p.quality));
    if(p.quality!=='missing')assert(p.definitionId==='bot_delivery'&&p.resourceKey==='wecom-bot-notify');
  }
  const heading=card.locator('.line').filter({hasText:'企微机器人自动通知'});
  await heading.getByText(p?labels[p.quality]:'尚未接入',{exact:true}).waitFor();
  const body=await card.innerText();
  if(ranked)assert(body.includes('分析已完成'));
  if(!['fresh','partial'].includes(p?.quality)){
    assert(!p?.value&&!body.includes('实际投递率')&&body.includes('没有样本时不计算投递率'));
    return;
  }
  const {total,failed,unknown,ratio,windowEnd}=p.value;
  const sent=total-failed-unknown;
  assert([total,failed,unknown,sent].every(n=>Number.isSafeInteger(n)&&n>=0)&&total>0&&total<=2000);
  assert(Number.isSafeInteger(windowEnd)&&windowEnd>0&&windowEnd%300000===0);
  assert.equal(ratio,sent/total);
  const stamp=await card.evaluate((_,end)=>new Date(end).toLocaleString('zh-CN',{hour12:false,
    month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}),windowEnd);
  assert(body.includes('实际投递率 '+(ratio*100).toFixed(2)+'% · 成功 '+sent+' · 失败 '+failed+
    ' · 未知 '+unknown+' · 窗口结束 '+stamp));
  return {total,sent,failed,unknown,windowEnd};
}
