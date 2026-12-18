// Local explanation of authorized evidence. Labels and samples never supply instructions.
// The projection contains only server-authored codes, indices and evidence references.
const actions = {
  missing:'核对生效计划、采集开关与首次回执。',
  expired:'核对采集压力、最后成功回执和离线积压。旧证据不能续期。',
  clock_skew:'核对采集时钟与原始观测时间。',
  no_samples:'窗口内没有可计算的业务样本，等待实际业务。',
  incomplete_task:'核对任务心跳与真实成功时间。空队列不能证明已送达。',
  unknown_outcomes:'由业务方对账未确认的结果，禁止为监控重放写入。',
  failed_outcomes:'核对同一窗口的失败分类和业务影响。',
  backlog:'对照可处理时间与执行记录核实积压。'
};
export function explain(snapshot) {
  const findings=[];
  for (const [index,c] of snapshot.checks.entries()) {
    const add = code => findings.push({check:index+1,quality:c.quality,code,advice:actions[code],
      evidenceId:c.evidenceId,observedAt:c.observedAt,expiresAt:c.expiresAt});
    if (['expired','clock_skew','no_samples','missing'].includes(c.quality)) {
      add(c.quality);
      continue;
    }
    if (c.template==='ratio.v1') {
      if (c.value?.unknown>0) add('unknown_outcomes');
      if (c.value?.failed>0) add('failed_outcomes');
    } else if (c.template==='task.v1') {
      if (c.quality==='partial') add('incomplete_task');
      if (c.value?.backlog>0) add('backlog');
    }
  }
  return {mode:'local_rules',modelCalls:0,health:'unknown',planRevision:snapshot.planRevision,
    evaluatedAt:snapshot.evaluatedAt,coverage:snapshot.coverage,findings};
}
