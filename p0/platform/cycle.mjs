// The model only sees the codes, never the binding, raw values or identities.
export const cycleScope='vite-ai/production';
export const cycleModel='gpt-5.4-nano-2026-03-17';
export const cycleMs=300000;
export const advice=Object.freeze({
  pulse:'平台自检缺少新证据，先检查自检时间与存储压力。',
  source:'基础采集未接通，检查登记和最近心跳。',
  service_failure:'主服务检查失败，优先核对进程和存活探测。',
  host_failure:'主机资源检查失败，核对容量趋势和限流情况。',
  task_failure:'关键任务检查失败，核对执行记录和积压。',
  clock:'观测时钟有偏差，先核对系统时间。',
  expired:'基础证据过期，检查定时器和压力退让记录。',
  probe_off:'就绪探测缺少证据，业务依赖状态未知。',
  task_off:'关键任务摘要未启用，任务执行结果未知。',
  absent:'未收到基础观测，检查授权和发送队列。',
  unknown:'存在无法判断的基础检查，核对最近一次有效观测。',
  quota:'生产日额度已耗尽，检查频率与重复发送。',
  queue_missing:'公众号队列缺少本代有效样本，核对上报时间和采集保护。',
  heartbeat_missing:'公众号执行心跳缺失或过期，请检查执行开关与调度。',
  success_missing:'公众号队列缺少最终成功证据，不能据此判断发布是否成功。',
  backlog:'公众号队列存在积压，对照最久等待和实际执行记录。',
  backlog_long:'公众号队列最久等待已达两个采集周期，优先检查执行调度。',
  renew:'公众号队列授权即将到期，请在到期前轮换凭据。',
  bot_failed:'机器人自动通知有明确失败，核对失败分类和网关回执。',
  bot_unknown:'机器人自动通知结果不确定，先对账，避免重复发送。',
  bot_empty:'机器人通知窗口没有样本，无法判断投递率。',
  bot_stale:'机器人通知缺少及时上报，核对窗口与数据源。',
  observe:'本轮未发现新的异常线索，继续观察，业务结果仍需独立确认。'
});
export const knownCode=k=>typeof k==='string'&&Object.hasOwn(advice,k);
export function validSelection(list,codes){
  return Array.isArray(list)&&list.length>=1&&list.length<=3&&new Set(list).size===list.length&&
    list.every(k=>knownCode(k)&&codes.includes(k));
}
export function evidenceCodes(findings,q,now,bot){
  const codes=new Set(findings.map(f=>f.code).filter(knownCode));
  if(q.expiresAt-now<=7*86400000)codes.add('renew');
  if(q.remaining===0)codes.add('quota');
  const point=q.point;
  if(!['partial','fresh'].includes(point?.quality)||!(point?.expiresAt>now)||
      !(point.observedAt>=q.issuedAt&&point.receivedAt>=q.issuedAt)||!point.value)codes.add('queue_missing');
  else{
    const v=point.value;
    if(!v.lastHeartbeatAt)codes.add('heartbeat_missing');
    if(!v.lastSuccessAt)codes.add('success_missing');
    if(v.backlog>0)codes.add(v.oldestPendingAgeSeconds>=600?'backlog_long':'backlog');
  }
  if(bot){
    if(bot.quality==='no_samples')codes.add('bot_empty');
    else if(!bot.value||!(bot.expiresAt>now))codes.add('bot_stale');
    else{
      if(bot.value.failed>0)codes.add('bot_failed');
      if(bot.value.unknown>0)codes.add('bot_unknown');
    }
  }
  return codes.size?[...codes]:['observe'];
}
