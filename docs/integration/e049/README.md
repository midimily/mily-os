# vite-ai · 企业微信聊天机器人自动通知上报

适配 mily-os E049。此包交给 vite-ai 开发者或接入智能体，在独立进程内监控现有自动通知。包中没有真实凭据、消息发送能力或可直接运行的生产服务。不要变更公众号采集、测试授权或主服务。

## 先验证离线样例

解压后在包根目录使用 Node.js 22.22 或兼容版本运行。无需安装依赖。

```bash
shasum -a 256 -c SHA256SUMS
node docs/integration/e049/smoke.mjs
```

仓库内可直接运行第二行。预期只读一次业务窗口，模拟第一次丢失回执，重新打开队列后以原批次得到 duplicate，最终 externalRequests 为 0、confirmed 为 1。样例与临时身份仅用于离线验证。

## 唯一业务定义

- 范围固定为 `vite-ai/production`，安装身份 `vite-ai-production-e049`，资源 `wecom-bot-notify`，指标 `bot_delivery`，模板 `ratio.v1`，数据来源 `bot_delivery_windows`。清单 1.0.0 见 [manifest.json](manifest.json)，SHA-256 为 `88633ab1126a4d270aea89f27374b2e5f6d10901a1b3c1316f6fc674de996eb7`。
- 每五分钟在 UTC 整五分后错峰执行一次。以创建时间选取已结束的五分钟窗口，含起点、不含终点。每个群的一次实际自动投递记一次，按采集时已知状态统计，未确认结果不会事后重写。预计每天 288 点，独立日限 320 点。
- 只读 BotMonitorDelivery，通过 BotMonitorRun.tenantId 限制已授权租户。用同租户 dispatchId 核对 WecomBotDispatch.id。剔除业务模拟记录。业务与网关都明确真实 sent 才记成功。业务明确 failed 且网关缺失或真实 failed 记失败。其余包括等待中、结果冲突或派发未确认均计 unknown。去重记录 BotReminderReceipt 不能证明投递。此指标不表示群成员已读，也不覆盖人工聊天。
- 投递率为 sent 除以 sent、failed 与 unknown 之和。空窗仅在确认读取完整后报告三个 0，页面显示无样本。范围错误、重复编号、读取不完整、超量、超时及资源保护均跳过。禁止补零。样例见 [bot-delivery.sample.json](bot-delivery.sample.json)。
- 对外只发固定标识、窗口、时间、流序号与三个计数。严禁附加租户、群名、接收者、消息、密文、业务编号、令牌或原始错误。OpenAI 仅在 mily-os 使用。

## vite-ai 需要完成的接线

1. 用独立的低优先级定时进程，单实例互斥，使用专用最小权限只读连接，串行读取，设置数据库侧查询时限。现有仓库的 BotMonitorDelivery 模型未声明 createdAt 索引。先在隔离环境核对执行计划、扫描行数和连接池影响，再确认生产具备等价的有界索引或改用项目侧预聚合窗口。禁止无索引扫描。查询上限 2001 行，超过 2000 行拒绝整个窗口。不得将采集放进业务请求或通知发送流程。
2. 服务端配置允许的租户和启用范围，校验时钟、执行开关、当前唯一写入者、连接池余量和主机压力。下例的 ready 是本机同步准入检查，任一项未知或超限均返回 false。business 和 gateway 是受限的 Prisma 客户端。若改用预聚合，复用 bot-source 的窗口、范围和判定语义。压力高时不重试。
3. 使用 vite-ai 已核验的 `monitoring/e039/sender/operator.pem`，文件 SHA-256 为 `172c2adc4cbbf732bb8661c06f9ea0e9331dd581bf436ee4e570e1cf82f05d77`。使用本指标单独签发的 grant 和 token，从本机受限文件读取，不用测试或公众号令牌，不传入命令行。下例从解压根目录导入。queueDir 须为当前运行账号所有的 0700 真实绝对路径，进程 umask 为 0077。首次安装时单独调用一次 openBotQueue(queueDir, grant.plan, {initialize:true}).close()。定时进程禁止自动重建丢失的队列。

```js
import {verifyBotGrant} from './tools/monitoring-kit/bot-grant.mjs';
import {openBotQueue} from './tools/monitoring-kit/bot-queue.mjs';
import {botReader} from './tools/monitoring-kit/bot-reader.mjs';
import {reportBot} from './tools/monitoring-kit/bot-sender.mjs';

export async function tick({signedReceipt,token,pem,queueDir,business,gateway,tenants,ready}) {
  if (ready() !== true) return {status:'deferred'};
  const grant = verifyBotGrant({grant:signedReceipt,token,pem});
  const queue = openBotQueue(queueDir,grant.plan);
  try {
    const collect = botReader({business,gateway,tenants,ready});
    return await reportBot({grant,queue,collect,admitted:ready});
  } finally {
    queue.close();
  }
}
```

4. 客户端先经固定 HTTPS 地址读取 GET `/v2/plans/active`，计划匹配才采集。POST `/collector/v2/batches` 前持久化一份汇总。只接受匹配流、计划、序号的 stored 或 duplicate。网络失败时保留原批次，下次定时执行重试。重试占用当轮，不追赶漏窗。上层只记录脱敏状态、序号和窗口，不输出数据库异常。授权拒绝、时钟异常、队列损坏或持续冲突时单独停发并保留现场。
5. 由 vite-ai 交付发送端签名包摘要、确定的租户授权范围、脱敏的执行计划与隔离性能结果、唯一写入者和停用步骤。由 mily-os 独立登记并交接采集身份，读取身份留在平台。首个自然窗口核对回执和「智能诊断」中的时间、样本数与未知数。无业务样本不制造测试消息。轮换沿用同一计划与队列，撤销前先独立停发，验证旧凭据失效及公众号继续入库。
