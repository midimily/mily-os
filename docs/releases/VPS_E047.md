# mily-os E047 · Alpha 合并候选发布手册

**当前状态为候选，生产授权暂缓。** 维护人按下面的现场结论决定切换时间。无需升级 vite-ai 主程序。mily-os 平台安装、生产签发、启用 vite-ai 发送各自独立。不要将以下操作拼成自动执行的脚本。

| 核对项 | 预期值 |
| --- | --- |
| 现有平台 | `e045-df40dd6ab274bb70ce35dc7b` |
| 目标平台 | `e047-08cae2ee82922ed28e1018b5` |
| 构建 | 2026-12-21 16:26:11 UTC+8，0.1.0-alpha.1-test.e047，Debian 12 amd64 |
| 平台压缩包 SHA-256 | `4d3cb73541d72830ce89f74388e400da068ebf2f1111d93431a45c0aac016281` |
| 保留 | 生产 v1 主机与应用、vite-ai/test 1.2.0、既有用量摘要与每月 10 美元上限 |
| 生产首项 | vite-ai/production，清单 1.0.0，wechat-execution，每 300 秒最多一轮，预计 288 点，每 UTC 日 320 点 |
| 边界 | 沿用 Alpha 测试签名链。没有随包分发生产私钥、读写凭据或账本。生产默认关闭。不请求模型。 |

## 先完成当前观察

在原 Mac 的 mily-os 仓库运行 `pnpm --silent platform:alpha` 可随时看本地进度。`.local/alpha/progress.html` 区分运行实例、清单版本与凭据轮次。切换或重启会重新计算本次进程时长。已有升级副本验证记录无需重做。取满一天后运行一次下行。

```bash
pnpm --silent platform:alpha refresh
```

一次登录读取当前签名版本的状态、双路入库、自然归档、定时器及备份目录。初次生产登记前用已有测试身份只读核对计划。工具读取同机 vite-ai 脱敏回执，不登录 vite-ai。退出 2 代表已生成报告且待人工验收，退出 1 代表失败，勿依赖旧报告。计划不可见、时钟不一致、过期或零样本均需核查。

全天记录需要同一进程至少 24 小时、最新样本有效、完整资源趋势、无超限采样间隙、无进程变化或压力淘汰、真实两路提交时间覆盖。日志中的历史归档只作补充证据。若有间隙，按报告定位，不为消除间隙而重发、重启或加压。现场性能与容量由维护人评审。

## 一次平台切换

1. 维护人确认原版本、测试计划、当前副本、登录、短暂停写窗口与回退负责人。使用原 Mac 的 `artifacts/e047-platform`，保留 E045 目录和原私有目录。先离线验证，再上传和预览。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e047-platform &&
bash field.sh verify &&
bash field.sh upload &&
bash field.sh preview
```

2. 核准版本、用量快照、主机余量、生产 v1 归档保护、test 1.2.0、`beforeProduction.production=absent`、`admitted=true`、`changed=false`。已是目标版本只查状态。登记状态异常、正在试运行、账号来源不明或任一检查异常即停。

3. 维护人决定切换后执行下行。脚本在管理锁下短暂停写，校验备份，切换应用挂载，核对身份、页面和测试登记。无需手动停服务。中断或错误先查 `bash field.sh status`，不要盲目重跑。

```bash
bash field.sh apply &&
bash field.sh status &&
bash field.sh usage-status
```

4. 预期 active、HTTPS 200、页面摘要一致、测试计划不变、生产未登记，费用快照可读。浏览器重新登录，确认页脚构建时间和 Release ID，检查生产 v1 两路时间推进，切换测试环境查看清单和趋势。网页「发布进度」显示当前授权范围内的计划生效、首报、有效回执和额度。发送程序版本缺失时明确提示。登录与公网可达需实测。

5. 回到仓库根目录。`pnpm --silent platform:alpha backup` 仅在需要复核新副本时使用。对照本次备份输出及时间，唯一匹配且获准才输入 `SEAL-VERIFY`，已有摘要输入 `VERIFY`。不明则回车。仅隔离核查，未执行在线还原或异地接管。新旧版本报告分开保留。

## 双方书面批准后才可试运行

- vite-ai 维护人在自然低负载下使用已核验的 v1.1 复查工具。必须核对 worker、索引、只读最小列权限、单连接、唯一写入者、业务 P95 / 5xx、连接池和停发能力。遇到压力先保护主服务，保留未知。禁止制造生产流量或调高阈值。双方写明负责人、开始时间、最迟停发时间和异常停用条件，核对 v1.8.1 交付物与审批公钥。限时试运行需独立批准，常驻另行决定。
- 在 E047 操作包里手动执行 `bash field.sh window-30`。按提示确认，仅允许首次 30 分钟，签发时开始计时，须在 15 分钟内提交。未完成、密码超时或连接中断时先查状态。私有编号留在原 Mac。
- `bash field.sh status` 应为 configured、generation 1、1.0.0。用 `bash field.sh probe-production` 隐藏输入编号，须确认生产、计划匹配、authenticatedPlan=true、reported=false。确认时间足够完成三轮和停发后才交接。仅经双方认可的保密渠道分别移交 `.local/e045-owner/<本机编号>/grant.json` 和 `collector-token`，核对 grantSha256。不要分享目录、编号、私钥、reader 或测试凭据。
- vite-ai 维护人按签名包说明独立检查、启用。mily-os 在「发布进度」和「产品总览」查看公众号执行队列，核对同一计划下三次不同序号的 ackSeq、observedMs、ackMs、queued、halt 与入库时间、样本值、UTC 用量。重复回执不算新轮，过期样本不计新鲜，未知不作成功。旧版 12 项基础检查独立计数。
- 性能下降、压力、授权不符或重启立即停发。即便正常，三轮完成或到期前由 vite-ai 维护人执行其发送包的 `bash field.sh stop` 和 `bash field.sh status`，核实 confirmed=no 且调度已停用。授权过期不会停远端定时器。正常收尾使用停发和到期。复查 expired，旧凭据探测应返回拒绝。不得重复首次签发。

## 常驻、撤权与回退

- 试运行到期后如已批准短暂停写，在 E047 目录执行 `bash field.sh backup`。核实操作记录后，回仓库用 `pnpm --silent platform:alpha backup` 复核到期后含生产库的副本。核对新进程全天质量、归档、性能、三轮证据、身份、登录及阶段退出项。新旧证据不可拼接。双方批准常驻后才在 E047 包执行 `bash field.sh rotate-production`，沿用计划，轮换两种身份。首轮未到期或未入库将被拒。每轮授权 30 天，无自动续签。复核新身份成功、旧身份被拒、用量未重置，再私下交接并独立启用。
- 紧急停用或经批准的真实撤权验收，先停 vite-ai 发送，再在 E047 包执行 `bash field.sh revoke-production`。必须看到 revoked，旧身份 `probe-production` 返回 401 或 403，原读权限不可见，按获准的拒收验证核对写入拒绝，v1 继续推进，test 1.2.0 保持。仅 GET 被拒不足以证明写入被拒。撤权为终态，禁止删除重建。若要保留常驻，撤权演练在隔离实例进行，不能对同一真实实例既撤权又声称常驻。
- 需回退时先停发和核对撤权，再执行 `bash field.sh rollback`。仅在服务无法启动且已确认原版本完整时使用 `bash field.sh recover`。目标固定 E045，保留数据与账本。生产状态不明时不能假定已安全撤权，看到 `productionRecovery=review_required` 应立即隔离核查。回退后在原 E045 目录复查 status、usage-status、身份、登录、测试和生产 v1。
